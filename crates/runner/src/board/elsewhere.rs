//! The files of the tiles whose script runs elsewhere: at a connector of the account, and never in the workspace.
//!
//! The hub keeps them for the connector, and shows them to the person, whose yes is to these very files. So a tile whose
//! files cannot go whole does not go at all: a part of it would not run as they saw it.

use std::collections::BTreeMap;

use base64::Engine as _;
use base64::prelude::BASE64_STANDARD;
use futures_util::FutureExt as _;
use futures_util::future::BoxFuture;
use serde::{Deserialize, Serialize};
use tilee_rules::manifest::Manifest;
use tilee_rules::names::TileName;
use tilee_rules::problems::{Problem, Problems};
use tilee_rules::snapshot::FILE_MAX_BYTES;
use tilee_rules::tile_files::{self, CONNECTOR_MAX_BYTES, Files};
use tilee_workspace::find::Found;
use tilee_workspace::refusal::Result;

use super::Board;
use super::unsent::error;
use crate::hub::Hub;
use crate::repo::Place;
use crate::reports::{Kind, NotSent, Pieces, Report};

const PATH: &str = "/api/workspace/tile-runs";
/// The page never runs there.
const PAGE: &str = "index.html";

pub struct Elsewhere {
    board: Board,
    has: Option<Pieces>,
}

/// The files of a tile, by their paths in its folder.
type Contents = BTreeMap<String, (bool, Vec<u8>)>;

impl Elsewhere {
    pub fn new(board: Board) -> Self {
        Self { board, has: None }
    }

    /// The tiles of a commit that name a connector.
    async fn tiles(&self, commit: &str) -> Result<Vec<TileName>> {
        let Board { repository, .. } = &self.board;
        let found = repository.find(Place::Commit(commit), &["widgets/*/widget.json"]).await?;
        let manifests = repository.read(Place::Commit(commit), &found, FILE_MAX_BYTES as u64).await?;
        let tiles = manifests.iter().filter_map(|(path, manifest)| {
            let manifest = Manifest::read(&String::from_utf8_lossy(manifest), path, &mut Problems::default())?;
            manifest.runs_at.and(path.split('/').nth(1)?.try_into().ok())
        });
        Ok(tiles.collect())
    }

    /// All files of a tile but its page, or what keeps it back.
    async fn files(&self, commit: &str, tile: &TileName) -> Result<Result<Contents, Vec<Problem>>> {
        let Board { repository, secrets, .. } = &self.board;
        let folder = format!("widgets/{tile}/");
        let inside = |found: &Found| found.path.strip_prefix(&folder).unwrap_or_default().to_owned();
        let refuse = |path: &str, why: String| error(format!("{folder}{path}"), format!("Not sent to the connector, so the tile runs nowhere: {why}"));
        let mut found = repository.find(Place::Commit(commit), &[&format!("{folder}**")]).await?;
        found.retain(|file| inside(file) != PAGE);
        let mut files = Files::for_connector(tile);
        let refused: Vec<_> = found
            .iter()
            .filter_map(|file| {
                let path = inside(file);
                let taken = if file.is_file() { files.add(&path, file.size).map_err(|fault| fault.to_string()) } else { Err("a link or a folder of another repository".into()) };
                taken.err().map(|why| refuse(&path, why))
            })
            .collect();
        if !refused.is_empty() {
            return Ok(Err(refused));
        }
        let mut contents = repository.read(Place::Commit(commit), &found, CONNECTOR_MAX_BYTES).await?;
        let values = secrets.values();
        let holding = contents.iter().filter_map(|(path, content)| Some((path, values.first_in(&String::from_utf8_lossy(content))?.clone())));
        let refused: Vec<_> = holding.map(|(path, secret)| refuse(path.strip_prefix(&folder).unwrap_or_default(), format!("it holds the value of the secret {secret}"))).collect();
        if !refused.is_empty() {
            return Ok(Err(refused));
        }
        Ok(Ok(found.iter().filter_map(|file| Some((inside(file), (file.executable, contents.remove(&file.path)?)))).collect()))
    }

    /// What the hub has; `None` for one without connectors.
    async fn known(hub: &Hub) -> Result<Option<Pieces>, NotSent> {
        #[derive(Deserialize)]
        struct Answer {
            tiles: BTreeMap<String, String>,
        }
        match hub.get::<Answer>(PATH).await {
            Ok(Answer { tiles }) => Ok(Some(Pieces::at(PATH, tiles))),
            Err(failure) if failure.is_missing() => Ok(None),
            Err(failure) => Err(failure.into()),
        }
    }
}

impl Report for Elsewhere {
    fn send<'a>(&'a mut self, hub: &'a Hub, anew: bool) -> BoxFuture<'a, Result<bool, NotSent>> {
        #[derive(Serialize)]
        struct Body<'a> {
            commit: &'a str,
            files: Vec<File<'a>>,
        }
        #[derive(Serialize)]
        struct File<'a> {
            path: &'a str,
            exec: bool,
            content: String,
        }
        async move {
            // The hub takes the files of a tile only when the board that it shows has the tile as one that runs elsewhere. A
            // later commit goes up first, and then this again.
            let Some(commit) = self.board.public.commit() else { return Ok(false) };
            let known = self.has.take().filter(|_| !anew);
            let Some(mut has) = (if known.is_some() { known } else { Self::known(hub).await? }) else { return Ok(false) };
            let (mut problems, mut there, mut is_sent) = (Vec::new(), Vec::new(), false);
            for tile in self.tiles(&commit).await? {
                let contents = match self.files(&commit, &tile).await? {
                    Ok(contents) => contents,
                    Err(refused) => {
                        problems.extend(refused);
                        continue;
                    }
                };
                let files: Vec<_> = contents.iter().map(|(path, (executable, bytes))| tile_files::File { path, executable: *executable, bytes }).collect();
                let digest = tile_files::digest(&files);
                if !has.knows(&tile, &digest) {
                    let files = files.iter().map(|file| File { path: file.path, exec: file.executable, content: BASE64_STANDARD.encode(file.bytes) }).collect();
                    let sent = hub.put(&has.path(&tile), &Body { commit: &commit, files }).await;
                    match has.note(&tile, &digest, sent)? {
                        Some(refused) => self.board.log.warn("tile-runs.rejected", &[("widget", &tile), ("error", &refused)]),
                        None => is_sent = true,
                    }
                }
                there.push(tile);
            }
            self.board.unsent.say(Kind::TileRuns, problems);
            is_sent |= has.keep(hub, |name| there.iter().any(|tile| **tile == *name)).await?;
            self.has = Some(has);
            Ok(is_sent)
        }
        .boxed()
    }
}

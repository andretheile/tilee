//! The board that the hub held, taken into the workspace.
//!
//! A person's board may have lived on the hub before there was a workspace, and changed there. The hub marks that, and
//! takes no board of the workspace's until it has one that says which hand-over it took. So nothing that the person did
//! on the hub is replaced without a word.
//!
//! It is taken once, as one commit on top, with each file byte for byte as the hub gave it. A tile's other files, and the
//! tiles that the hub does not have, stay where they are. A file that the latest commit has already is not written, so
//! that a change to it stays that is not committed yet.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use tilee_log::Log;
use tilee_rules::names::TileName;
use tilee_rules::snapshot::{self, HandOver};
use tilee_workspace::refusal::Result;

use super::files::{Files, Write};
use super::git::Git;
use crate::hub::{Hub, HubFailure, Patience};

const RECORD: &str = ".board/handover.json";

/// The hand-over that was taken, and the commit that holds it.
#[derive(Serialize, Deserialize)]
struct Taken {
    id: String,
    commit: String,
}

/// A board that the hub holds for the workspace.
pub struct Held {
    id: String,
    board: HandOver,
}

impl Held {
    /// Asks the hub until it answers, however long that takes: when a moment's failure counted as "there is none", a new
    /// workspace would start from the template and replace the person's board with it.
    pub async fn on(hub: &Hub, log: &Log) -> Option<Self> {
        #[derive(Deserialize)]
        struct Answer {
            /// `null` for none; it is never left out.
            #[serde(deserialize_with = "Option::deserialize")]
            handover: Option<Given>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Given {
            id: String,
            files: BTreeMap<String, String>,
            /// The tiles that came from somebody else.
            #[serde(default)]
            from_others: Vec<TileName>,
        }
        let again = |failure: &HubFailure, pause: std::time::Duration| {
            log.warn("handover.fetch-failed", &[("error", failure), ("retryInMs", &pause.as_millis()), ("effect", &"nothing is committed or uploaded until the hub answers")]);
        };
        let answer: Answer = Patience::ENDLESS.until_done(|| hub.get("/api/workspace/handover"), again).await;
        answer.handover.map(|Given { id, files, from_others }| {
            let files = files.into_iter().filter_map(|(path, text)| Some((snapshot::Path::read(&path)?, text)));
            let board = HandOver::of(files, |tile| from_others.contains(tile));
            for (tile, reason) in &board.left {
                log.warn("handover.tile-left", &[("widget", tile), ("reason", reason)]);
            }
            Self { id, board }
        })
    }

    pub(super) fn has_board(&self) -> bool {
        self.board.files.contains_key(&snapshot::Path::Board)
    }

    pub(super) fn files(&self) -> impl Iterator<Item = Write> {
        self.board.files.iter().map(|(path, text)| Write::shared(path.to_string(), text.as_str()))
    }

    /// Takes it into the repository, unless that has happened.
    pub(super) async fn take(&self, files: &Files, git: &Git, log: &Log) -> Result<()> {
        let taken = files.read(RECORD).await.ok().flatten().and_then(|record| serde_json::from_slice(&record).ok());
        if let Some(Taken { id, commit }) = taken
            && id == self.id
            && git.commit(&commit).await?.is_some()
        {
            return Ok(());
        }
        let lacking = git.lacking(self.files().collect()).await?;
        let commit = if lacking.is_empty() {
            git.commit("HEAD").await?
        } else {
            files.write(&lacking).await?;
            Some(git.commit_files(&lacking, "The board as it was on the hub").await?)
        };
        let Some(commit) = commit else { return Ok(()) };
        log.info("handover.taken", &[("commit", &commit), ("files", &lacking.len())]);
        let record = serde_json::to_string(&Taken { id: self.id.clone(), commit }).unwrap_or_default();
        files.write(&[Write::shared(RECORD, format!("{record}\n"))]).await
    }
}

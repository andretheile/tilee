//! What the hub shows of the past: the latest commits, and the versions of each tile.

use std::collections::{BTreeMap, BTreeSet};

use futures_util::FutureExt as _;
use futures_util::future::BoxFuture;
use serde::Serialize;
use serde_json::value::{RawValue, to_raw_value};
use tilee_clock::Time;
use tilee_rules::names::TileName;
use tilee_rules::snapshot::TILES_MAX;
use tilee_workspace::refusal::{Refusal, Result};

use super::Board;
use crate::hub::Hub;
use crate::repo::{self, Past, Place, Version};
use crate::reports::{NotSent, Report};

const COMMITS_MAX: usize = 200;
const VERSIONS_MAX: usize = 50;
/// The hub takes a little more.
const BYTES_MAX: usize = 7 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Body<'a> {
    head: &'a str,
    commits: Vec<Commit<'a>>,
    /// The versions of the tiles that there are, and of those that one of the commits removed.
    widgets: BTreeMap<&'a TileName, Vec<Change<'a>>>,
    removed_widgets: BTreeMap<&'a TileName, Removed<'a>>,
}

#[derive(Serialize)]
struct Commit<'a> {
    #[serde(flatten)]
    is: Is<'a>,
    /// The tiles that it changed.
    widgets: &'a [&'a TileName],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Change<'a> {
    #[serde(flatten)]
    is: Is<'a>,
    data_version: Option<i64>,
}

#[derive(Serialize)]
struct Is<'a> {
    sha: &'a str,
    message: &'a str,
    at: Time,
    author: &'a str,
}

#[derive(Serialize)]
struct Removed<'a> {
    /// The commit that did.
    removed: &'a str,
    title: &'a str,
}

impl<'a> Is<'a> {
    fn of(repo::Commit { sha, message, at, author }: &'a repo::Commit) -> Self {
        Self { sha, message, at: *at, author }
    }
}

impl<'a> Change<'a> {
    fn of(version: &Version<'a>) -> Self {
        Self { is: Is::of(version.commit), data_version: version.told.data_version.filter(|_| !version.is_gone) }
    }
}

/// All of it, with fewer versions of each tile where it would be too large.
fn body(head: &str, commits: &[repo::Commit], tiles: &BTreeSet<TileName>, past: &Past) -> Result<Box<RawValue>> {
    let listed: BTreeSet<_> = commits.iter().map(|commit| commit.sha.as_str()).collect();
    let removed: Vec<_> = past.removed().filter(|(tile, version)| !tiles.contains(*tile) && listed.contains(version.commit.sha.as_str())).take(TILES_MAX).collect();
    let changed = past.changed();
    let mut most = VERSIONS_MAX;
    loop {
        let versions = |tile| (tile, past.versions(tile).take(most).map(|version| Change::of(&version)).collect());
        let commits =
            commits.iter().map(|commit| Commit { is: Is::of(commit), widgets: changed.get(commit.sha.as_str()).map_or(&[], |tiles| &tiles[..tiles.len().min(TILES_MAX)]) });
        let body = Body {
            head,
            commits: commits.collect(),
            widgets: tiles.iter().take(TILES_MAX).chain(removed.iter().map(|(tile, _)| *tile)).map(versions).collect(),
            removed_widgets: removed
                .iter()
                .map(|(tile, version)| (*tile, Removed { removed: &version.commit.sha, title: version.told.title.as_deref().unwrap_or(tile) }))
                .collect(),
        };
        let body = to_raw_value(&body).map_err(|error| Refusal::new("EIO", error.to_string()))?;
        if most == 1 || body.get().len() <= BYTES_MAX {
            return Ok(body);
        }
        most /= 2;
    }
}

pub struct History {
    board: Board,
    /// The commit whose past the hub has.
    has: Option<String>,
}

impl History {
    pub fn new(board: Board) -> Self {
        Self { board, has: None }
    }
}

impl Report for History {
    fn send<'a>(&'a mut self, hub: &'a Hub, anew: bool) -> BoxFuture<'a, Result<bool, NotSent>> {
        async move {
            let repository = &self.board.repository;
            let latest = repository.latest().await?;
            let Some(head) = latest.filter(|head| anew || self.has.as_ref() != Some(head)) else { return Ok(false) };
            let commits = repository.commits(&head, COMMITS_MAX).await?;
            let folders = repository.find(Place::Commit(&head), &["widgets/*"]).await?;
            let tiles = folders.iter().filter(|found| found.is_folder()).filter_map(|found| found.name().try_into().ok()).collect();
            let body = body(&head, &commits, &tiles, &*repository.past(&head).await?)?;
            hub.put("/api/workspace/history", &body).await?;
            self.has = Some(head);
            Ok(true)
        }
        .boxed()
    }
}

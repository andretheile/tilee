//! What a workspace says of its commits: those of the whole board, and those of each tile. The page shows them, and goes
//! back to one of them by its name.

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use indexmap::IndexMap;
use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize};
use tilee_disk::{NewFile, account_folder, make_real_dirs, regular_file};
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Caller, Refusal};
use tilee_rules::json;
use tilee_rules::names::TileName;
use tilee_rules::text::first_units;

use crate::upload::is_commit;
use crate::{Boards, aside};

/// What is sent of them may be so many bytes.
pub(crate) const MOST: usize = 8 * 1024 * 1024;
const FILE: &str = "history.json";

/// The newest first, wherever there are several.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Commits {
    pub head: Sha,
    pub commits: Few<200, Commit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub widgets: Option<ByTile<400, Few<50, TileCommit>>>,
    /// The tiles that a commit removed. One of them can be brought back when its own commits are known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removed_widgets: Option<ByTile<200, Removed>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Commit {
    sha: Sha,
    message: Cut<4000>,
    at: When,
    author: Cut<200>,
    /// The tiles whose folder it changed, as far as the workspace could say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    widgets: Option<Few<200, TileName>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TileCommit {
    sha: Sha,
    message: Cut<500>,
    at: When,
    author: Cut<200>,
    /// The form of the contents that the tile read then.
    #[serde(default, deserialize_with = "version")]
    data_version: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Removed {
    /// The commit that removed it.
    removed: Sha,
    /// What it was called last.
    title: Cut<200>,
}

/// The name of a commit.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Sha(String);

impl<'de> Deserialize<'de> for Sha {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let sha = String::deserialize(deserializer)?;
        if is_commit(&sha) { Ok(Self(sha)) } else { Err(D::Error::custom("must be a commit sha")) }
    }
}

/// A date and time as git gives it, with its time zone.
#[derive(Clone, Debug, PartialEq, Serialize)]
struct When(String);

impl<'de> Deserialize<'de> for When {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let at = String::deserialize(deserializer)?;
        match at.parse::<jiff::Timestamp>() {
            Ok(_) => Ok(Self(at)),
            Err(_) => Err(D::Error::custom("must be an ISO 8601 date and time with a time zone")),
        }
    }
}

/// A text of which no more than its beginning is kept.
#[derive(Clone, Debug, PartialEq, Serialize)]
struct Cut<const MOST: usize>(String);

impl<'de, const MOST: usize> Deserialize<'de> for Cut<MOST> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(Self(first_units(&String::deserialize(deserializer)?, MOST).to_owned()))
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Few<const MOST: usize, T>(Vec<T>);

impl<'de, const MOST: usize, T: Deserialize<'de>> Deserialize<'de> for Few<MOST, T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let few = Vec::deserialize(deserializer)?;
        if few.len() <= MOST { Ok(Self(few)) } else { Err(D::Error::custom(format!("at most {MOST} of them, the newest first"))) }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct ByTile<const MOST: usize, T>(IndexMap<TileName, T>);

impl<'de, const MOST: usize, T: Deserialize<'de>> Deserialize<'de> for ByTile<MOST, T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let tiles = IndexMap::deserialize(deserializer)?;
        if tiles.len() <= MOST { Ok(Self(tiles)) } else { Err(D::Error::custom(format!("at most {MOST} widgets"))) }
    }
}

fn version<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<u32>, D::Error> {
    let version = Option::<u32>::deserialize(deserializer)?;
    if version.is_none_or(|version| (1..=1_000_000).contains(&version)) { Ok(version) } else { Err(D::Error::custom("must be a version from 1 to 1000000")) }
}

impl Commits {
    pub fn read(body: &[u8]) -> Answer<Self> {
        let body = String::from_utf8_lossy(body);
        let body = json::parse(body.trim_start_matches('\u{feff}')).map_err(|_| Refusal::invalid("invalid_json", "the body must be JSON"))?;
        let mut commits: Self = serde_path_to_error::deserialize(body).map_err(|error| Refusal::invalid("invalid_body", error.to_string()))?;
        commits.removed_widgets = commits.widgets.as_ref().map(|ByTile(tiles)| {
            let mut removed = commits.removed_widgets.take().map(|ByTile(removed)| removed).unwrap_or_default();
            removed.retain(|tile, _| tiles.get(tile).is_some_and(|Few(commits)| !commits.is_empty()));
            ByTile(removed)
        });
        Ok(commits)
    }
}

/// What the page is shown of them.
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Shown {
    head: Option<Sha>,
    commits: Vec<Commit>,
    removed_widgets: IndexMap<TileName, Removed>,
}

impl Boards {
    /// Keeps what a workspace says of its commits in the place of what it said before.
    pub(crate) async fn keep_commits(&self, caller: &Caller, commits: Commits) -> Answer<()> {
        let kit = &self.0.kit;
        let folder = self.folder(&caller.account)?;
        let text = serde_json::to_vec(&commits)?;
        let replaced = regular_file(&folder, FILE).map_or(0, |(_, meta)| meta.len());
        self.0.space.fits(&caller.account, replaced, text.len() as u64).await?;
        let (data, home) = (kit.settings.data_dir.clone(), folder.clone());
        let new = aside(move || {
            let file = folder.join(FILE);
            if fs::read(&file).is_ok_and(|before| before == text) {
                return Ok(None);
            }
            make_real_dirs(&data, &folder).map_err(|error| Refusal::broken(NotKept(error)))?;
            Ok(Some(NewFile::beside(&file, &text).map_err(Refusal::broken)?))
        });
        let Some(new) = new.await? else { return Ok(()) };
        let (caller, live) = (caller.clone(), kit.live.clone());
        let kept = kit.change_all(move |everyone| {
            caller.still(everyone)?;
            new.put_in_place().map_err(Refusal::broken)?;
            everyone.after(move || live.tell(&Topic::Account(caller.account), &Event::changed("history")));
            Ok(())
        });
        let kept = kept.await;
        if kept.is_err() {
            // Of an account that was deleted meanwhile nothing stays. A folder with something in it does.
            aside(move || Ok(_ = fs::remove_dir(home))).await?;
        }
        kept
    }

    pub(crate) async fn commits(&self, account: &Arc<str>) -> Answer<Shown> {
        let folder = self.folder(account)?;
        aside(move || {
            let Some((file, _)) = regular_file(&folder, FILE) else { return Ok(Shown::default()) };
            let kept: Option<Commits> = serde_json::from_slice(&fs::read(file).map_err(Refusal::broken)?).ok();
            let shown = |Commits { head, commits, removed_widgets, .. }| Shown {
                head: Some(head),
                commits: commits.0,
                removed_widgets: removed_widgets.map(|tiles| tiles.0).unwrap_or_default(),
            };
            Ok(kept.map(shown).unwrap_or_default())
        })
        .await
    }

    fn folder(&self, account: &str) -> Answer<PathBuf> {
        account_folder(&self.0.kit.settings.data_dir, account).map_err(|_| Refusal::impossible("the id of an account names a folder"))
    }
}

#[derive(Debug, thiserror::Error)]
#[error("the folder of an account cannot be made: {0:#}")]
struct NotKept(anyhow::Error);

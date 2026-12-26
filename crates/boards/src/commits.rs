//! What a workspace says of its commits: those of the whole board, and those of each tile. The page shows them, and goes
//! back to one of them by its name.

use indexmap::IndexMap;
use schemars::JsonSchema;
use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize};
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Caller, Refusal, Time};
use tilee_rules::json;
use tilee_rules::names::TileName;
use tilee_rules::text::first_units;

use crate::files::File;
use crate::upload::is_commit;
use crate::{Boards, TileId};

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

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "HistoryCommit")]
pub(crate) struct Commit {
    pub sha: Sha,
    pub message: Cut<4000>,
    pub at: When,
    pub author: Cut<200>,
    /// The tiles whose folder it changed, as far as the workspace could say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub widgets: Option<Few<200, TileName>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "WidgetHistoryCommit")]
pub(crate) struct TileCommit {
    pub sha: Sha,
    pub message: Cut<500>,
    pub at: When,
    pub author: Cut<200>,
    /// The form of the contents that the tile read then.
    #[serde(default, deserialize_with = "version")]
    pub data_version: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "RemovedWidget")]
pub(crate) struct Removed {
    /// The commit that removed it.
    pub removed: Sha,
    /// What it was called last.
    pub title: Cut<200>,
}

/// The name of a commit.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(inline)]
pub(crate) struct Sha(pub String);

impl<'de> Deserialize<'de> for Sha {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let sha = String::deserialize(deserializer)?;
        if is_commit(&sha) { Ok(Self(sha)) } else { Err(D::Error::custom("must be a commit sha")) }
    }
}

/// A date and time as git gives it, with its time zone.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(inline)]
pub(crate) struct When(pub String);

impl When {
    pub fn time(&self) -> Option<Time> {
        Some(Time(self.0.parse::<jiff::Timestamp>().ok()?.as_millisecond()))
    }
}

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
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(inline)]
pub(crate) struct Cut<const MOST: usize>(pub String);

impl<'de, const MOST: usize> Deserialize<'de> for Cut<MOST> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(Self(first_units(&String::deserialize(deserializer)?, MOST).to_owned()))
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(inline)]
pub(crate) struct Few<const MOST: usize, T>(pub Vec<T>);

impl<'de, const MOST: usize, T: Deserialize<'de>> Deserialize<'de> for Few<MOST, T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let few = Vec::deserialize(deserializer)?;
        if few.len() <= MOST { Ok(Self(few)) } else { Err(D::Error::custom(format!("at most {MOST} of them, the newest first"))) }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct ByTile<const MOST: usize, T>(pub IndexMap<TileName, T>);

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

impl Commits {
    /// What a workspace said last of the commits of an account's board.
    pub async fn of(boards: &Boards, account: &str) -> Answer<Option<Self>> {
        File::of(&boards.0.kit, account, FILE)?.read().await
    }

    /// Those of one tile, and what is known of it when it was removed.
    pub fn of_tile(self, tile: &TileName) -> (Vec<TileCommit>, Option<Removed>) {
        let commits = self.widgets.and_then(|ByTile(mut tiles)| tiles.swap_remove(tile));
        let removed = self.removed_widgets.and_then(|ByTile(mut tiles)| tiles.swap_remove(tile));
        (commits.map(|Few(commits)| commits).unwrap_or_default(), removed)
    }
}

impl Boards {
    /// When something in a tile's folder changed last, as its workspace says it. None when that is not known.
    pub async fn changed_at(&self, tile: &TileId) -> Answer<Option<String>> {
        let commits = Commits::of(self, &tile.owner).await?;
        Ok(commits.and_then(|commits| commits.of_tile(&tile.name).0.into_iter().next()).map(|commit| commit.at.0))
    }

    /// Keeps what a workspace says of its commits in the place of what it said before.
    pub(crate) async fn keep_commits(&self, caller: &Caller, commits: Commits) -> Answer<()> {
        let kit = &self.0.kit;
        let file = File::of(kit, &caller.account, FILE)?;
        self.0.space.fits(&caller.account, file.size(), serde_json::to_vec(&commits)?.len() as u64).await?;
        let (caller, live) = (caller.clone(), kit.live.clone());
        let keep = file.keep(kit, commits, move |everyone| {
            caller.still(everyone)?;
            everyone.after(move || live.tell(&Topic::Account(caller.account), &Event::changed("history")));
            Ok(())
        });
        keep.await.map(drop)
    }
}

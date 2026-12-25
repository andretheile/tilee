//! Where each tile stands whose `widget.json` names a connector: whether its script runs there, and if not, why.

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::Serialize;
use tilee_boards::Board;
use tilee_rules::manifest::RunsAt;
use tilee_rules::names::TileName;
use tilee_rules::problems::Problems;
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_storage::{Everyone, Kind, Result, WorkspaceMode};

use super::runs::{self, Files, Yes};
use super::store;

/// How many tiles run at one connector. Of more, the first by name do.
pub(super) const TILES: usize = 4;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "TileRunState")]
pub(crate) enum State {
    /// The account has no connector of the name.
    NoConnector,
    /// It cannot run at one, whatever its person says.
    Refused,
    /// The workspace has not sent its files yet.
    NoFiles,
    /// The person has not said yes to it.
    Waits,
    /// They have, to other files than the ones there are now.
    Changed,
    /// It runs there.
    Approved,
}

#[derive(Clone, Debug)]
pub(crate) struct Stand {
    pub state: State,
    /// The connector's name, as the tile has it.
    pub connector: String,
    /// The connector of that name, where the account has it.
    pub id: Option<String>,
    /// Why it is refused.
    pub why: Option<Sentence>,
    pub(super) files: Option<Files>,
    pub(super) yes: Option<Yes>,
}

impl Stand {
    /// What the connector is to run, if anything.
    pub(super) fn runs(&self, connector: &str) -> Option<&Yes> {
        self.yes.as_ref().filter(|_| self.state == State::Approved && self.id.as_deref() == Some(connector))
    }
}

impl Stand {
    /// Says what is wrong with the tile, where nothing of it runs. What its `widget.json` declares that no connector runs is
    /// said of the file already.
    pub(super) fn says(&self, tile: &TileName, declared: Option<&RunsAt>, is_online: bool, problems: &mut Problems) {
        let (file, connector) = (format!("widgets/{tile}/widget.json"), &*self.connector);
        match self.state {
            State::NoConnector => problems.error(&file, say!("problem.connector_missing", connector = connector), ""),
            State::Refused => {
                if let Some(why) = self.why.clone().filter(|why| declared.and_then(RunsAt::refused).as_ref() != Some(why)) {
                    problems.error(&file, why, "");
                }
            }
            State::NoFiles => problems.warning(&file, say!("problem.connector_no_files", connector = connector), ""),
            State::Waits => problems.warning(&file, say!("problem.connector_waits", connector = connector), ""),
            State::Changed => problems.warning(&file, say!("problem.connector_changed", connector = connector), ""),
            State::Approved if !is_online => problems.warning(&file, say!("problem.connector_offline", connector = connector), ""),
            State::Approved => {}
        }
    }
}

/// `published` is the account's board as others see it: what is only in the draft runs nowhere yet.
pub(crate) fn all(everyone: &Everyone<'_>, account: &str, published: &Board) -> Result<BTreeMap<TileName, Stand>> {
    let named: BTreeMap<&TileName, &RunsAt> = published.tiles.iter().filter_map(|(name, tile)| Some((name, tile.manifest.runs_at.as_ref()?))).collect();
    let Some(profile) = everyone.account(account)?.filter(|profile| !named.is_empty() && profile.workspace_mode != WorkspaceMode::Hub) else {
        // Without a workspace nobody sends a tile's files.
        return Ok(BTreeMap::new());
    };
    let connectors = store::all(everyone, account)?;
    let mut files = runs::files(everyone, account)?;
    let mut yeses = BTreeMap::new();
    for connector in &connectors {
        yeses.insert(connector.name.as_str(), runs::yeses(everyone, &connector.id)?);
    }
    let mut taken: BTreeMap<&str, usize> = BTreeMap::new();
    let mut stands = BTreeMap::new();
    for (tile, runs_at) in named {
        let connector = &*runs_at.connector;
        let refused = runs_at.refused();
        let has_room = refused.is_none() && {
            let taken = taken.entry(connector).or_default();
            *taken += 1;
            *taken <= TILES
        };
        let id = connectors.iter().find(|own| own.name == connector).map(|own| own.id.clone());
        let files = files.remove(&**tile).filter(|files| files.connector == connector);
        let yes = yeses.get_mut(connector).and_then(|yeses| yeses.remove(&**tile));
        let (state, why) = if profile.kind == Kind::Page {
            (State::Refused, Some(say!("problem.connector_page_account")))
        } else if id.is_none() {
            (State::NoConnector, None)
        } else if let Some(why) = refused {
            (State::Refused, Some(why))
        } else if !has_room {
            (State::Refused, Some(say!("problem.connector_too_many", connector = connector, n = TILES)))
        } else {
            let state = match (&files, &yes) {
                (None, _) => State::NoFiles,
                (Some(_), None) => State::Waits,
                (Some(files), Some(yes)) if files.digest == yes.digest => State::Approved,
                (Some(_), Some(_)) => State::Changed,
            };
            (state, None)
        };
        stands.insert(tile.clone(), Stand { state, connector: connector.to_owned(), id, why, files, yes });
    }
    Ok(stands)
}

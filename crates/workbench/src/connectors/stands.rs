//! Where each tile stands whose `widget.json` names a connector: whether its script runs there, and if not, why.

use std::collections::BTreeMap;

use serde::Serialize;
use tilee_rules::names::TileName;
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_storage::{Everyone, Kind, Result, WorkspaceMode};

use super::runs::{self, Files, Yes};
use super::store;
use crate::tile::{RunsAt, Tiles};

/// How many tiles run at one connector. Of more, the first by name do.
pub(super) const TILES: usize = 4;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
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

/// `tiles` are the account's published ones: what is only in the draft runs nowhere yet.
pub(crate) fn all(everyone: &Everyone<'_>, account: &str, tiles: &Tiles) -> Result<BTreeMap<TileName, Stand>> {
    let named: BTreeMap<&TileName, &RunsAt> = tiles.iter().filter_map(|(name, tile)| Some((name, tile.runs_at.as_ref()?))).collect();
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
        let has_room = runs_at.refused.is_none() && {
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
        } else if let Some(why) = &runs_at.refused {
            (State::Refused, Some(why.clone()))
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

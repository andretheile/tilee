//! What this area reads of a tile's `widget.json`.

use std::collections::BTreeMap;

use tilee_rules::Language;
use tilee_rules::names::{ConnectorName, TileName};
use tilee_rules::said::Sentence;

/// The tiles of a board, by name.
pub type Tiles = BTreeMap<TileName, Tile>;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Tile {
    pub title: String,
    /// Its title in the languages that it has one in.
    pub titles: BTreeMap<Language, String>,
    pub refresh: Option<Refresh>,
    /// The secrets that its connect script gets, where it has one.
    pub connect: Option<Vec<String>>,
    /// Its refresh script runs at a connector, and never in the workspace.
    pub runs_at: Option<RunsAt>,
}

/// The script that brings the tile's contents up to date.
#[derive(Clone, Debug, PartialEq)]
pub struct Refresh {
    pub command: String,
    pub every: String,
    pub secrets: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RunsAt {
    pub connector: ConnectorName,
    /// The places in the home network that its script goes to.
    pub reaches: Vec<Place>,
    /// Why it can run at no connector: it declares something that only a workspace has.
    pub refused: Option<Sentence>,
}

/// A place that a script goes to. The person says which address it has.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct Place {
    pub name: String,
    pub label: String,
}

impl Tile {
    pub(crate) fn title(&self, language: Language) -> &str {
        self.titles.get(&language).unwrap_or(&self.title)
    }

    /// The names of the secrets that its scripts get.
    pub(crate) fn secrets(&self) -> impl Iterator<Item = &String> {
        self.refresh.iter().flat_map(|refresh| &refresh.secrets).chain(self.connect.iter().flatten())
    }
}

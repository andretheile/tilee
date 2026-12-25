//! What sharing needs of areas that are built at the same time. Each function goes from here once the crate that has the
//! answer is there.

use std::pin::Pin;

use serde::Serialize;
use tilee_boards::TileId;
use tilee_kit::live::Stream;
use tilee_kit::{Answer, Everyone};
use tilee_rules::manifest::Manifest;
use tilee_rules::names::TileName;

/// An answer that comes later.
pub type Later<T> = Pin<Box<dyn Future<Output = Answer<T>> + Send>>;

/// The answers of other areas.
pub trait Needs: Send + Sync {
    /// Whether the record of where the page of a tile came from, which says that it is somebody's, is still on its way.
    fn is_arriving(&self, owner: &str, name: &str, says: &Manifest) -> bool;

    /// The tiles of an account that another system writes, by a push address.
    fn pushed(&self, everyone: &Everyone<'_>, owner: &str) -> Answer<Vec<String>>;

    /// Adds to what others are shown of these tiles what is not in their files: a revision in which the pictures count that
    /// were given to a tile, and where its site is. The answer has the same tiles in the same order.
    fn complete(&self, looks: Vec<Look>) -> Later<Vec<Look>>;

    /// The picture that an account put behind its board.
    fn picture(&self, account: &str) -> Later<Option<Picture>>;

    /// Has a live connection of the page say what every one of them says first.
    fn greets(&self, stream: Stream) -> Stream;

    /// The title of a person's routine.
    fn routine(&self, person: &str, routine: &str) -> Later<Option<String>>;
}

/// What others are shown of a tile.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Look {
    pub tile: TileId,
    /// Another one whenever the tile shows something else.
    pub revision: String,
    /// For a tile that shows a site.
    pub site: Option<Site>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Site {
    pub name: TileName,
    /// Where everybody finds it, once it is published.
    #[serde(rename = "public")]
    pub address: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Picture {
    /// Another one for each picture.
    pub version: String,
    /// Where a page finds it.
    pub address: String,
}

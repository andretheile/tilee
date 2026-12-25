//! Tiles that somebody on another server shares with people here. Boards does not know how they come: an area does, and all
//! that show such a tile ask here.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use tilee_kit::Answer;
use tilee_rules::addresses::{self, Server};
use tilee_rules::board::TileRef;
use tilee_rules::manifest::Manifest;
use tilee_storage::Named;

use crate::Boards;

/// Who brings the tiles from other servers ([`Boards::brings`]).
pub trait Elsewhere: Send + Sync + 'static {
    /// A tile as somebody here has it now; `None` whatever the reason that it cannot be shown to them.
    fn tile<'a>(&'a self, viewer: &'a Arc<str>, tile: &'a addresses::Tile) -> BoxFuture<'a, Answer<Option<Far>>>;

    /// The page of the same.
    fn page<'a>(&'a self, viewer: &'a Arc<str>, tile: &'a addresses::Tile) -> BoxFuture<'a, Answer<Option<FarPage>>>;
}

/// A tile of somebody on another server.
#[derive(Debug)]
pub struct Far {
    /// Whose it is, by their whole address: `anna@tilee.example`.
    pub owner: Named,
    /// Only what others may know of it.
    pub manifest: Manifest,
    /// The version of its page.
    pub revision: String,
}

/// The page of a tile from another server.
#[derive(Debug)]
pub struct FarPage {
    pub html: Arc<str>,
    /// It says which page this is, of all that ever came from there.
    pub version: String,
}

impl Boards {
    /// Has an area bring the tiles from other servers. Without one there are none.
    pub fn brings(&self, elsewhere: impl Elsewhere) {
        // One hub has one such area.
        _ = self.0.elsewhere.set(Box::new(elsewhere));
    }

    /// A tile that an account's board names so, when it is on another server and can be shown to them.
    pub async fn far(&self, viewer: &Arc<str>, tile: &TileRef) -> Answer<Option<Far>> {
        match (self.0.elsewhere.get(), self.read(tile).filter(|tile| tile.owner.server.is_some())) {
            (Some(elsewhere), Some(tile)) => elsewhere.tile(viewer, &tile).await,
            _ => Ok(None),
        }
    }

    /// The page of a tile on another server for somebody who has it now.
    pub async fn far_page(&self, viewer: &Arc<str>, tile: &addresses::Tile) -> Answer<Option<FarPage>> {
        match self.0.elsewhere.get() {
            Some(elsewhere) => elsewhere.page(viewer, tile).await,
            None => Ok(None),
        }
    }

    /// An address as it is read here: a server is named in it only when it is another one.
    pub(crate) fn read(&self, tile: &TileRef) -> Option<addresses::Tile> {
        addresses::Tile::read(tile, &self.here_is()?)
    }

    /// The name of this server.
    pub(crate) fn here_is(&self) -> Option<Server> {
        Server::at(self.0.kit.settings.origin.as_str()).ok()
    }
}

//! Chats about one tile, or about a folder and its tiles.

use serde::{Deserialize, Serialize};
use tilee_kit::Record;
use tilee_rules::names::TileName;

/// A chat that somebody opened. It stays when its tile leaves the board, which may come back.
#[derive(Serialize, Deserialize)]
pub(crate) struct TileChat {
    /// The tile's name, or the folder's.
    pub widget: TileName,
}

impl Record for TileChat {
    const KIND: &'static str = "tile-chat";

    fn id(&self) -> &str {
        &self.widget
    }
}

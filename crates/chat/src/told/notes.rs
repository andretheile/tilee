//! Whose notes a run reads and writes. The board's assistant has its own and reads all others; a chat about a tile has
//! that tile's, and one about a folder also reads those of the tiles in it.

use serde::Serialize;
use tilee_boards::Board;
use tilee_kit::{Account, Answer};
use tilee_rules::board::{Entry, TileRef};
use tilee_rules::names::TileName;

use crate::Standing;
use crate::conversation::Conversation;
use crate::tile_chats::TileChat;

/// As the workspace is told it.
#[derive(Debug, Serialize)]
pub(crate) struct Notes {
    /// The tile or the folder whose notes they are, or none for the board's assistant.
    pub own: Option<TileName>,
    read: Read,
    /// Those that the board's assistant can pass something on to: all that have a chat, or could get one.
    #[serde(skip_serializing_if = "Option::is_none")]
    make: Option<Vec<TileName>>,
    /// It looks at all of them, and changes none.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    look: bool,
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
enum Read {
    All(All),
    These(Vec<TileName>),
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "lowercase")]
enum All {
    All,
}

impl Notes {
    /// Those of an assistant's run in a conversation, or of a routine's. A tile's routine that answers in the board's chat,
    /// as its tile has none, has the tile's all the same.
    pub fn of(own: &Account<'_>, board: &Board, conversation: &Conversation, routine: Option<&Standing>) -> Answer<Self> {
        let set = match conversation {
            Conversation::Tile(tile) => Some(tile.clone()),
            _ => routine.and_then(|routine| set_of(board, routine)),
        };
        if routine.is_some_and(|routine| routine.tidies) && !matches!(conversation, Conversation::Tile(_)) {
            return Ok(Self { own: None, read: Read::All(All::All), make: None, look: true });
        }
        let Some(set) = set else {
            let mut chats: Vec<_> = own.all::<TileChat>()?.into_iter().map(|chat| chat.tile).collect();
            for entry in &board.layout.pinned {
                let name = match entry {
                    Entry::Tile(tile) => own_tile(&tile.name),
                    Entry::Folder(folder) => Some(folder.key.clone()),
                };
                chats.extend(name.filter(|name| !chats.contains(name)));
            }
            return Ok(Self { own: None, read: Read::All(All::All), make: Some(chats), look: false });
        };
        let folder = board.layout.folder(&set).into_iter().flat_map(|folder| &folder.tiles);
        let read = folder.filter_map(|tile| own_tile(&tile.name)).filter(|tile| *tile != set).collect();
        Ok(Self { own: Some(set), read: Read::These(read), make: None, look: false })
    }

    /// The tiles whose matters these are; `None` when it is all of them.
    pub fn tiles(&self) -> Option<Vec<TileName>> {
        let set = self.own.as_ref()?;
        let read = if let Read::These(read) = &self.read { &read[..] } else { &[] };
        Some([set].into_iter().chain(read).cloned().collect())
    }
}

/// The tile or folder whose notes a routine uses that answers in the board's chat.
pub(crate) fn set_of(board: &Board, routine: &Standing) -> Option<TileName> {
    let tile = routine.tile.as_ref().filter(|_| !routine.tidies)?;
    Some(board.layout.folder_of(tile).map_or(tile, |folder| &folder.key).clone())
}

/// One of the account's own.
fn own_tile(tile: &TileRef) -> Option<TileName> {
    tile.to_string().try_into().ok()
}

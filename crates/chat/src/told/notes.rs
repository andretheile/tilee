//! Whose notes a run reads and writes. The board's assistant has its own and reads all others; a chat about a tile has
//! that tile's, and one about a folder also reads those of the tiles in it.

use tilee_boards::Board;
use tilee_channels::TileChat;
use tilee_kit::{Account, Answer};
use tilee_rules::board::{Entry, TileRef};
use tilee_rules::names::TileName;
use tilee_rules::triggers::{Read, RunNotes};

use crate::Standing;
use crate::conversation::Conversation;

/// Those of an assistant's run in a conversation, or of a routine's. A tile's routine that answers in the board's chat, as
/// its tile has none, has the tile's all the same.
pub(crate) fn of(own: &Account<'_>, board: &Board, conversation: &Conversation, routine: Option<&Standing>) -> Answer<RunNotes> {
    let set = match conversation {
        Conversation::Tile(tile) => Some(tile.clone()),
        _ => routine.and_then(|routine| set_of(board, routine)),
    };
    if routine.is_some_and(|routine| routine.tidies) && !matches!(conversation, Conversation::Tile(_)) {
        return Ok(RunNotes { only_looks: true, ..RunNotes::BOARD });
    }
    let Some(set) = set else {
        // Those that have a chat, or could get one: the board's assistant can pass something on to them.
        let mut chats: Vec<_> = own.all::<TileChat>()?.into_iter().map(|chat| chat.tile).collect();
        for entry in &board.layout.pinned {
            let name = match entry {
                Entry::Tile(tile) => own_tile(&tile.name),
                Entry::Folder(folder) => Some(folder.key.clone()),
            };
            chats.extend(name.filter(|name| !chats.contains(name)));
        }
        return Ok(RunNotes { make: Some(chats), ..RunNotes::BOARD });
    };
    let folder = board.layout.folder(&set).into_iter().flat_map(|folder| &folder.tiles);
    let read = folder.filter_map(|tile| own_tile(&tile.name)).filter(|tile| *tile != set).collect();
    Ok(RunNotes { own: Some(set), read: Read::Of(read), make: None, only_looks: false })
}

/// The tiles whose matters these are; `None` when it is all of them.
pub(crate) fn tiles(notes: &RunNotes) -> Option<Vec<TileName>> {
    let set = notes.own.as_ref()?;
    let read = if let Read::Of(read) = &notes.read { &read[..] } else { &[] };
    Some([set].into_iter().chain(read).cloned().collect())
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

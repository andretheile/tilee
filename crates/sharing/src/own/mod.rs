//! What an account shares of its own: its lists of people, whom each tile is shared with, and its public links.

mod audiences;
mod lists;

use std::sync::Arc;

use tilee_kit::{Answer, Everyone, Refusal, Routes};
use tilee_rules::manifest::Reach;

use crate::Sharing;
use crate::tells::Tells;
use tilee_boards::Board;

pub(crate) fn routes(sharing: &Arc<Sharing>) -> Routes {
    lists::routes(sharing).and(audiences::routes(sharing))
}

/// A tile that left the published board, or became one for its owner alone, is shared with nobody any more, or a later one
/// of its name would be shown to those who had it.
pub(crate) fn follow(sharing: &Sharing, everyone: &Everyone<'_>, owner: &str, board: &Board, tells: &mut Tells) -> Answer<()> {
    let may_be_shared = |name: &str| board.tiles.get(name).is_some_and(|tile| tile.manifest.kind.reach() != Reach::Owner);
    let gone: Vec<String> = everyone.audiences(owner)?.into_keys().filter(|name| !may_be_shared(name)).collect();
    if gone.is_empty() {
        return Ok(());
    }
    tells.shared(sharing.viewers_of(everyone, owner, gone.iter().map(String::as_str))?);
    for tile in gone {
        let ended = everyone.end_audience(owner, &tile, "share.unpublished")?;
        if let Some(link) = ended.and_then(|audience| audience.link) {
            tells.link_ended(link.hash);
        }
    }
    tells.again("shares", [owner]);
    tells.page();
    Ok(())
}

fn no_list() -> Refusal {
    Refusal::missing("unknown_list", "there is no such list")
}

//! What an account shares of its own: its lists of people, whom each tile is shared with, and its public links.

mod audiences;
mod lists;

use std::sync::Arc;

use tilee_kit::{Answer, Everyone, Refusal, Routes};
use tilee_rules::manifest::Reach;

use crate::Sharing;
use crate::tells::{Again, Tells};
use tilee_boards::Board;

pub(crate) use lists::{ListName, done};

pub(crate) fn routes(sharing: &Arc<Sharing>) -> Routes {
    lists::routes(sharing).and(audiences::routes(sharing))
}

/// A tile that left the published board, or became one for its owner alone, is shared with nobody any more, or a later one
/// of its name would be shown to those who had it.
pub(crate) fn follow(sharing: &Sharing, everyone: &Everyone<'_>, owner: &str, board: &Board, tells: &mut Tells) -> Answer<()> {
    let may_be_shared = |name: &str| board.tiles.get(name).is_some_and(|tile| tile.manifest.kind.reach() != Reach::Owner);
    let gone: Vec<String> = everyone.audiences(owner)?.into_keys().filter(|name| !may_be_shared(name)).collect();
    if !gone.is_empty() {
        tells.shared(sharing.viewers_of(everyone, owner, gone.iter().map(String::as_str))?);
        tells.again(Again::Shares, [owner]);
        tells.page();
    }
    for tile in gone {
        let ended = everyone.end_audience(owner, &tile, "share.unpublished")?;
        if let Some(link) = ended.and_then(|audience| audience.link) {
            tells.link_ended(link.hash);
        }
    }
    // On a server without pages, what is on them is shared with nobody, and still kept.
    let stay: Vec<String> = board.tiles.keys().filter(|name| may_be_shared(name)).map(ToString::to_string).collect();
    Ok(everyone.keep_on_page(owner, &stay, "share.unpublished")?)
}

fn no_list() -> Refusal {
    Refusal::missing("unknown_list", "there is no such list")
}

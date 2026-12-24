//! The scripts that the tiles of a board load: whoever has the boards and whoever has the scripts do not know each other.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use tilee_boards::{Board, Boards, Part, Shown, View};
use tilee_kit::{Answer, Kit};
use tilee_rules::names::TileName;
use tilee_rules::snapshot::{Path, TileFile};
use tilee_scripts::{Problem, Scripts, Unread};
use tokio::sync::mpsc::unbounded_channel;

/// Says to the owner of a board what its pages are missing of their scripts, and has what they name fetched.
pub(crate) struct SaysMissing(pub Scripts);

impl Part for SaysMissing {
    fn adds<'a>(&'a self, shown: &'a mut Shown) -> BoxFuture<'a, Answer<()>> {
        Box::pin(async {
            for Problem { tile, is_error, said } in self.0.board(&shown.caller.account, shown.view, pages(&shown.board)).await? {
                let file = Path::Tile(tile, TileFile::Page).to_string();
                if is_error {
                    shown.problems.error(&file, said, "");
                } else {
                    shown.problems.warning(&file, said, "");
                }
            }
            Ok(())
        })
    }
}

/// Reads the boards of which nobody ever said what they name, one after the other.
pub(crate) fn read_the_unread(kit: &Arc<Kit>, boards: &Boards, scripts: &Scripts) {
    let (tells, mut hears) = unbounded_channel();
    let work = kit.work.clone();
    kit.on(move |Unread { account }| _ = tells.send((Arc::clone(account), work.going())));
    let (boards, scripts, log) = (boards.clone(), scripts.clone(), kit.log.clone());
    kit.work.stay(async move {
        while let Some((account, _going)) = hears.recv().await {
            for view in View::BOTH {
                let read = async { scripts.board(&account, view, pages(&*boards.board(&account, view).await?)).await };
                if let Err(error) = read.await {
                    log.warn("library.unread", &[("account", &format_args!("@{account}")), ("error", &error)]);
                }
            }
        }
    });
}

/// The pages that the frames of its tiles show.
fn pages(board: &Board) -> impl Iterator<Item = (&TileName, &str)> {
    board.tiles.iter().filter_map(|(name, tile)| Some((name, tile.page()?)))
}

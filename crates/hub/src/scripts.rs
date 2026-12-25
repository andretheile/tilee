//! The scripts that the tiles of a board load: whoever has the boards and whoever has the scripts do not know each other.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use tilee_boards::{Board, Boards, Part, Shown, Stored, View};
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

/// Reads what a board names as soon as it is stored, so that it is there when somebody looks, and what those name of which
/// nobody ever said it. One after the other: of two that are stored in one view, the later one counts.
pub(crate) fn read_boards(kit: &Arc<Kit>, boards: &Boards, scripts: &Scripts) {
    let (tells, mut hears) = unbounded_channel();
    let (tells_stored, work) = (tells.clone(), kit.work.clone());
    kit.on(move |stored: &Stored| _ = tells_stored.send((Arc::clone(&stored.account), vec![(stored.view, Some(Arc::clone(&stored.now)))], work.going())));
    let work = kit.work.clone();
    kit.on(move |Unread { account }| _ = tells.send((Arc::clone(account), View::BOTH.map(|view| (view, None)).into(), work.going())));

    let (boards, scripts, log) = (boards.clone(), scripts.clone(), kit.log.clone());
    kit.work.stay(async move {
        while let Some((account, views, _going)) = hears.recv().await {
            for (view, now) in views {
                let read = async {
                    let board = if let Some(now) = now { now } else { boards.board(&account, view).await? };
                    scripts.board(&account, view, pages(&board)).await
                };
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

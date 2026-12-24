//! What is on the boards, and what their tiles hold.
//!
//! A board comes from its workspace, in two views: the draft that is being worked on, and what is published
//! ([`Boards::board`]). What a tile holds is kept by the hub, for both views at once. It changes in one way alone,
//! [`Boards::write`], whoever writes: this is where it is decided whether they may, what was there before is kept, and
//! everybody hears of it.
//!
//! The areas further down take part in three ways:
//!
//! - [`Boards::adds`]: what they add to a board that is shown, and to the live connection of its pages.
//! - [`Boards::judges`]: what they know that forbids a request the contents of a tile.
//! - The news [`Written`].

mod board;
mod contents;
mod faults;
mod routes;
mod seen;
mod shelf;
mod shown;

use std::sync::{Arc, PoisonError, RwLock};
use std::time::Duration;

use tilee_kit::limits::Rate;
use tilee_kit::settings::{Env, HubKind, Wrong};
use tilee_kit::{Answer, Deleted, Everyone, Kit, Routes};
use tilee_rules::names::TileName;

pub use board::{Board, Tile};
pub use contents::{Attempt, Base, Data, Held, NotChanged, Rest, Writer, WritingRun, Written};
pub use seen::Seen;
pub use shown::{Fields, Part, Shown, To};
pub use tilee_views::View;

/// What is not a person at the board writes at most this often into the tiles of an account.
const WRITES_A_MINUTE: usize = 120;

/// Clones are the same boards.
#[derive(Clone)]
pub struct Boards(Arc<Inner>);

struct Inner {
    kit: Arc<Kit>,
    shelf: shelf::Shelf,
    faults: faults::Faults,
    writes: Rate<Arc<str>>,
    parts: RwLock<Vec<Arc<dyn Part>>>,
    judges: RwLock<Vec<contents::Judge>>,
}

/// A tile, wherever it is from.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct TileId {
    /// The account it belongs to.
    pub owner: Arc<str>,
    pub name: TileName,
}

impl Boards {
    pub fn new(kit: &Arc<Kit>, env: &Env) -> Result<Self, Wrong> {
        let shelf = match &kit.settings.kind {
            HubKind::Local { workspace } => shelf::Shelf::of_folder(workspace.clone()),
            HubKind::Server => shelf::Shelf::of_accounts(&kit.settings.data_dir, env.megabytes("SNAPSHOT_CACHE_MB", 128)? as usize),
        };
        let boards = Self(Arc::new(Inner {
            kit: Arc::clone(kit),
            shelf,
            faults: faults::Faults::default(),
            writes: Rate::new(WRITES_A_MINUTE, Duration::from_secs(60)).forgetting(),
            parts: RwLock::default(),
            judges: RwLock::default(),
        }));
        // The kit has what is told here, so this must not have the kit.
        let weak = Arc::downgrade(&boards.0);
        kit.on(move |Deleted { account }| {
            if let Some(boards) = weak.upgrade() {
                boards.shelf.forget(account);
                boards.faults.forget(account);
            }
        });
        Ok(boards)
    }

    pub fn routes(&self) -> Routes {
        routes::routes(self)
    }

    /// An account's board as it is now. One that was never sent has no tiles. That of a hub without accounts is the same in
    /// both views.
    pub async fn board(&self, account: &str, view: View) -> Answer<Arc<Board>> {
        self.0.shelf.board(account, view).await
    }

    /// Has a part add to every board that is shown from now on, after those that were added before.
    pub fn adds(&self, part: impl Part) {
        self.0.parts.write().unwrap_or_else(PoisonError::into_inner).push(Arc::new(part));
    }

    /// Has an area judge who reads and writes the tiles of their own account. It is asked where everybody's rights are, in
    /// the same step as they, and what it has to know of the account's own records it asks in the [`Rest`].
    pub fn judges(&self, judge: impl Fn(&Attempt, &Everyone<'_>) -> Answer<Rest> + Send + Sync + 'static) {
        self.0.judges.write().unwrap_or_else(PoisonError::into_inner).push(Arc::new(judge));
    }

    /// Something went wrong in a tile. Whoever builds it is told for ten minutes, or until its page is another one.
    pub async fn fails(&self, tile: &TileId, view: View, message: &str, stack: &str) -> Answer<()> {
        let board = self.board(&tile.owner, view).await?;
        let cut = |text: &str, most| text.chars().take(most).collect();
        self.0.faults.add(&tile.owner, view, &board, (tile.name.clone(), cut(message, 2000), cut(stack, 8000)), self.0.kit.clock.now());
        Ok(())
    }

    /// What went wrong with a message that begins so does no longer.
    pub fn works_again(&self, tile: &TileId, view: View, beginning: &str) {
        self.0.faults.drop(&tile.owner, view, &tile.name, beginning);
    }

    /// What went wrong lately in the draft, as it is now.
    fn faults(&self, account: &Arc<str>, draft: &Board) -> Vec<faults::Fault> {
        self.0.faults.of(account, View::Draft, draft, self.0.kit.clock.now())
    }

    fn parts(&self) -> Vec<Arc<dyn Part>> {
        self.0.parts.read().unwrap_or_else(PoisonError::into_inner).clone()
    }

    fn asked_judges(&self) -> Vec<contents::Judge> {
        self.0.judges.read().unwrap_or_else(PoisonError::into_inner).clone()
    }
}

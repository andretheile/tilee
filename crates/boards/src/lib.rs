//! What is on the boards, and what their tiles hold.
//!
//! A board comes from its workspace, in two views: the draft that is being worked on, and what is published
//! ([`Boards::board`]). The board of an account without a workspace is kept by the hub itself, and is the same in both. An
//! area that changes a board ([`Boards::change`]) does not need to know which it is.
//!
//! What a tile holds is kept by the hub, for both views at once. It changes in one way alone, [`Boards::write`], whoever
//! writes: this is where it is decided whether they may, what was there before is kept, and everybody hears of it.
//!
//! The areas further down take part in four ways:
//!
//! - [`Boards::adds`]: what they add to a board that is shown, and to the live connection of its pages.
//! - [`Boards::judges`]: what they know that forbids a request the contents of a tile.
//! - [`Boards::brings`]: the tiles that people on other servers share with somebody here.
//! - The news [`Written`], and [`Stored`] for a whole board.

mod addresses;
mod archive;
mod board;
mod commands;
mod commits;
mod contents;
mod earlier;
mod edit;
mod elsewhere;
mod faults;
mod files;
mod handover;
mod memory;
pub mod origins;
mod own;
mod past;
mod proposed;
mod read;
mod reading;
mod routes;
mod seen;
mod shelf;
mod shown;
mod space;
mod standard_look;
mod stored;
mod texts;
mod upload;
mod watched;
mod withheld;

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, OnceLock, PoisonError, RwLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tilee_history::History;
use tilee_kit::limits::Rate;
use tilee_kit::settings::{Env, HubKind, Wrong};
use tilee_kit::{Answer, Caller, Deleted, Everyone, Kit, Own, Refusal, Routes, aside};
use tilee_rules::names::TileName;
use tilee_rules::snapshot::Path;
use tilee_workspaces::{MovedToHub, Workspaces};

pub use addresses::Address;
pub use archive::archive;
pub use board::{Board, Playbook, Tile};
pub use commands::commands;
pub use contents::{Attempt, Base, Data, Held, NotChanged, Rest, Writer, WritingRun, Written};
pub use earlier::Standing;
pub use edit::{Edit, Take};
pub use elsewhere::{Elsewhere, Far, FarPage};
pub use own::{Answered, Applied, Changed};
pub use proposed::{Proposal, Proposed, Proposer, Read, Stands, Waiting};
pub use reading::{Made, Reading, Source};
pub use routes::{MadeFrom, UndoRun, Wrote};
pub use seen::Seen;
pub use shown::{Fields, Part, Shown, To, Types};
pub use space::{Notice, Space};
pub use stored::{Reshared, Stored};
pub use tilee_views::View;

use texts::Texts;

/// What is not a person at the board writes at most this often into the tiles of an account.
const WRITES_A_MINUTE: usize = 120;
/// A workspace sends its board at most this often.
const UPLOADS_A_MINUTE: usize = 30;
const COMMITS_A_MINUTE: usize = 10;
/// The hub changes a board that it keeps itself at most this often.
const CHANGES_A_MINUTE: usize = 60;
/// A workspace asks for the board that it is to take over at most this often.
const TAKINGS_OVER_A_MINUTE: usize = 60;

/// Clones are the same boards.
#[derive(Clone)]
pub struct Boards(Arc<Inner>);

struct Inner {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    shelf: shelf::Shelf,
    /// The earlier states of the boards that the hub keeps itself.
    history: Arc<History>,
    placed: own::Placed,
    changes: Rate<Arc<str>>,
    takings_over: Rate<Arc<str>>,
    space: Space,
    /// Boards that a workspace sent.
    uploads: Rate<Arc<str>>,
    /// What a workspace said of its commits.
    commits: Rate<Arc<str>>,
    faults: faults::Faults,
    readings: reading::Readings,
    writes: Rate<Arc<str>>,
    parts: RwLock<Vec<Arc<dyn Part>>>,
    judges: RwLock<Vec<contents::Judge>>,
    elsewhere: OnceLock<Box<dyn Elsewhere>>,
}

/// The files of a board, for whoever takes them along: those of the board itself, and of each tile its page and its
/// description. A workspace has more of a tile.
#[derive(Debug, Default)]
pub struct BoardFiles {
    pub files: BTreeMap<Path, Arc<str>>,
    /// Those that are damaged, and of which there is no other copy.
    pub damaged: BTreeSet<String>,
}

/// Something of each of the two views of a board.
#[derive(Clone, Default, PartialEq)]
pub(crate) struct Both<T> {
    pub draft: T,
    pub published: T,
}

impl<T> Both<T> {
    pub fn of(&self, view: View) -> &T {
        match view {
            View::Draft => &self.draft,
            View::Published => &self.published,
        }
    }

    pub(crate) fn of_mut(&mut self, view: View) -> &mut T {
        match view {
            View::Draft => &mut self.draft,
            View::Published => &mut self.published,
        }
    }
}

/// A tile, wherever it is from.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct TileId {
    /// The account it belongs to.
    pub owner: Arc<str>,
    pub name: TileName,
}

/// An account's board, whichever it is by now ([`Boards::current`]).
#[derive(Clone)]
pub struct Current {
    boards: Boards,
    account: Arc<str>,
    view: View,
    before: Arc<Board>,
}

impl Current {
    /// The board as it is at this moment.
    #[must_use]
    pub fn now(&self) -> Arc<Board> {
        self.boards.here(&self.account, self.view).unwrap_or_else(|| Arc::clone(&self.before))
    }
}

impl Boards {
    pub fn new(kit: &Arc<Kit>, env: &Env, workspaces: &Workspaces) -> Result<Self, Wrong> {
        let shelf = match &kit.settings.kind {
            HubKind::Local { workspace } => shelf::Shelf::of_folder(workspace.clone(), kit),
            HubKind::Server => shelf::Shelf::of_accounts(kit, env.megabytes("SNAPSHOT_CACHE_MB", 128)? as usize),
        };
        let boards = Self(Arc::new(Inner {
            kit: Arc::clone(kit),
            workspaces: workspaces.clone(),
            shelf,
            history: Arc::new(History::new(&*kit.settings.data_dir)),
            placed: own::Placed::default(),
            changes: Rate::new(CHANGES_A_MINUTE, Duration::from_secs(60)).forgetting(),
            takings_over: Rate::new(TAKINGS_OVER_A_MINUTE, Duration::from_secs(60)).forgetting(),
            space: Space::new(kit, env.megabytes("UPLOADS_LIMIT_MB", 100)?),
            uploads: Rate::new(UPLOADS_A_MINUTE, Duration::from_secs(60)).forgetting(),
            commits: Rate::new(COMMITS_A_MINUTE, Duration::from_secs(60)).forgetting(),
            faults: faults::Faults::default(),
            readings: reading::Readings::default(),
            writes: Rate::new(WRITES_A_MINUTE, Duration::from_secs(60)).forgetting(),
            parts: RwLock::default(),
            judges: RwLock::default(),
            elsewhere: OnceLock::new(),
        }));
        // The kit has what is told here, so this must not have the kit.
        let weak = Arc::downgrade(&boards.0);
        kit.on(move |Deleted { account }| {
            if let Some(boards) = weak.upgrade() {
                boards.shelf.forget(account);
                boards.faults.forget(account);
                boards.readings.forget(account);
                boards.space.forget(account);
                boards.placed.forget(account);
            }
        });
        if kit.settings.is_local() {
            boards.watch();
        } else {
            boards.keep_tidy();
            boards.take_back();
            boards.give_standard_look();
        }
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

    /// An account's board for whoever decides something by it a moment later, on the thread of all accounts: another one may
    /// be there by then, and nobody can wait for a disk there.
    ///
    /// ```
    /// # use tilee_boards::{Boards, View};
    /// # use tilee_kit::{Answer, Kit};
    /// async fn is_out(kit: &Kit, boards: Boards, owner: &str) -> Answer<bool> {
    ///     let board = boards.current(owner, View::Published).await?;
    ///     kit.look_at_all(move |_| Ok(board.now().has("todo"))).await
    /// }
    /// ```
    pub async fn current(&self, account: &str, view: View) -> Answer<Current> {
        let before = self.board(account, view).await?;
        Ok(Current { boards: self.clone(), account: account.into(), view, before })
    }

    /// The board as it is this moment, if it is in memory: for whoever can do without it.
    #[must_use]
    pub fn here(&self, account: &str, view: View) -> Option<Arc<Board>> {
        self.0.shelf.here(account, view)
    }

    /// The files that the hub has of an account's board, as it is published; those of the draft while nothing is. One that is
    /// damaged on the disk is taken from wherever the hub has it too.
    pub async fn files(&self, account: &Arc<str>) -> Answer<BoardFiles> {
        let Both { draft, published } = self.0.shelf.turn(account).await?.texts(&self.0.history).await?;
        Ok(published.filter(|texts| !texts.files().is_empty()).or(draft).map(Texts::into_files).unwrap_or_default())
    }

    /// The tile of this name that is an account's own, in either view of its board; refused when there is none.
    pub async fn own(&self, account: &Arc<str>, name: &str) -> Answer<TileId> {
        let name = routes::tile_name(name)?;
        for view in [View::Draft, View::Published] {
            if self.board(account, view).await?.has(&name) {
                return Ok(TileId { owner: Arc::clone(account), name });
            }
        }
        Err(contents::unknown_tile(&name))
    }

    /// Changes something of the caller's account that belongs to one of its tiles, such as the lines that the tile's script
    /// says, for whoever may write into the tile as the judges find.
    pub async fn change_for<T: Send + 'static>(&self, caller: &Caller, tile: &str, work: impl FnOnce(&Own<'_>, &TileId) -> Answer<T> + Send + 'static) -> Answer<T> {
        let (tile, attempt, _) = self.own_tile(caller.clone(), tile, true).await?;
        let boards = self.clone();
        let may = move |everyone: &Everyone<'_>| {
            attempt.caller.still(everyone)?;
            boards.judge(&attempt, everyone)
        };
        let change = self.0.kit.change_if(&caller.account, may, move |own, rest| {
            rest.into_iter().flatten().try_for_each(|rest| rest(own))?;
            work(own, &tile)
        });
        change.await
    }

    /// What workspaces send, and how much of it may stay.
    #[must_use]
    pub fn space(&self) -> &Space {
        &self.0.space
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

    /// Has every board that comes back from a workspace gone on with here.
    fn take_back(&self) {
        let (weak, kit) = (Arc::downgrade(&self.0), &self.0.kit);
        kit.on(move |MovedToHub { account, .. }| {
            if let Some(boards) = weak.upgrade().map(Self) {
                let account = Arc::clone(account);
                boards.0.kit.work.clone().begin(async move { boards.comes_back(account).await });
            }
        });
        let boards = self.clone();
        kit.work.begin(async move { boards.all_come_back().await });
    }

    fn keep_tidy(&self) {
        let weak = Arc::downgrade(&self.0);
        let work = &self.0.kit.work;
        let round = work.every("snapshots", Duration::from_secs(60 * 60), move || {
            let boards = weak.upgrade();
            async move { if let Some(boards) = boards { boards.shelf.tidy().await } else { Ok(()) } }
        });
        // What the hub left when it was stopped does not wait for so long.
        let first = self.0.kit.tuning.wait("snapshots-first", Duration::from_secs(60));
        work.stay(async move {
            tokio::time::sleep(first).await;
            round.soon();
        });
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

/// What went wrong with files.
#[derive(Debug, thiserror::Error)]
#[error("{0:#}")]
struct Fault(anyhow::Error);

fn fault(error: anyhow::Error) -> Refusal {
    Refusal::broken(Fault(error))
}

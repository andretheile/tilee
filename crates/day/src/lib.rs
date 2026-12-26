//! What a person's day brings: Today above their board, and what the tiles say for it.
//!
//! Today has three things. Entries bring a tile up there for a while, the assistant's note stands above them ([`placed`]),
//! and the tiles say lines of their own, which the person hides, puts off or finishes there ([`lines`], [`finish`]).
//!
//! All of it is on the board that a page gets, to which the day adds its part. Nobody asks this area for anything.

mod archived;
mod arranged;
mod finish;
mod fits;
mod lines;
mod phone;
mod placed;
mod readers;
mod routes;
mod routines;
mod said;
mod viewer;
mod who;

use std::sync::{Arc, Weak};
use std::time::Duration;

use futures_util::future::BoxFuture;
use schemars::JsonSchema;
use serde::Serialize;
use tilee_boards::{Board, Boards, Part, Shown, To, Types, View};
use tilee_channels::Channels;
use tilee_chat::Chat;
use tilee_kit::limits::Rate;
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, By, Kit, Own, Routes};
use tilee_rules::board::TileRef;
use tilee_storage::tiles::TodayText;
use tilee_workbench::{RefreshFailed, Workbench};
use tilee_workspaces::Workspaces;

pub use archived::archive;
use arranged::Arranged;
use finish::Finished;
use fits::Fits;
use phone::Phones;
use placed::Placed;
use routines::Routines;

/// The scripts of a workspace say their tiles' lines at most this often, all of them together. One that runs every few
/// minutes says them once a run; one that loops is held here.
const SAID_A_MINUTE: usize = 30;

/// Clones are the same day.
#[derive(Clone)]
pub struct Day(Arc<Inner>);

struct Inner {
    kit: Arc<Kit>,
    boards: Boards,
    chat: Chat,
    workbench: Arc<Workbench>,
    routines: Arc<Routines>,
    finished: Finished,
    fits: Fits,
    phones: Phones,
    /// Lines that scripts said, by account.
    said: Rate<Arc<str>>,
}

impl Day {
    /// From now on Today is on every board that is shown, routines run when they are due, rules are looked at, and lines
    /// go to phones.
    #[must_use]
    pub fn new(kit: &Arc<Kit>, channels: &Channels, boards: &Boards, workspaces: &Workspaces, workbench: &Arc<Workbench>, chat: &Chat) -> Self {
        let day = Self(Arc::new(Inner {
            kit: Arc::clone(kit),
            boards: boards.clone(),
            chat: chat.clone(),
            workbench: Arc::clone(workbench),
            routines: Routines::new(kit, channels, boards, workspaces, chat),
            finished: Finished::default(),
            fits: Fits::new(kit),
            phones: Phones::new(channels),
            said: Rate::new(SAID_A_MINUTE, Duration::from_secs(60)).forgetting(),
        }));
        // The boards have their parts, so this one must not have the boards.
        boards.adds(OnBoard(Arc::downgrade(&day.0)));
        let hears = Arc::downgrade(&day.0);
        kit.on(move |failed: &RefreshFailed| {
            if let Some(day) = hears.upgrade() {
                Day(day).silences_scripts(failed);
            }
        });
        fits::begin(&day, channels);
        phone::begin(&day);
        day
    }

    /// The person chose another time zone, which is kept already: what runs at a time of the day runs at that time there,
    /// and what must fit in the days to come does so by their days.
    pub async fn zone_changed(&self, account: &Arc<str>) -> Answer<()> {
        self.rules_move(account);
        self.0.routines.move_to_their_zone(account).await
    }

    /// What a routine of an account is called; `None` for one that is gone.
    pub async fn routine_title(&self, account: &str, id: &str) -> Answer<Option<String>> {
        let id = id.to_owned();
        self.0.kit.look(account, move |own| Routines::title(own, &id)).await
    }

    pub fn routes(&self) -> Routes {
        routes::routes(self).and(self.0.routines.routes()).and(arranged::routes(self)).and(fits::routes(self)).and(phone::routes(self))
    }

    async fn add_to(&self, shown: &mut Shown) -> Answer<()> {
        let account = Arc::clone(&shown.caller.account);
        let now = self.0.kit.clock.now();
        let look = self.0.kit.look(&account, move |own| {
            let today = own.today()?;
            let of_others: Vec<String> = today.pages().filter(|tile| tile.starts_with('@')).map(str::to_owned).collect();
            Ok((Placed::of(&today, now), of_others, Routines::on_tiles(own)?, today))
        });
        let (placed, mut gone, routines, today) = look.await?;
        // The tiles that an entry names count for what the page may show, whoever asks for the board.
        shown.now = placed.entries.iter().map(|entry| entry.widget.to_string()).collect();
        let To::Page { .. } = shown.to else { return Ok(()) };
        for (tile, routine) in routines {
            if let Some(tile) = shown.tiles.get_mut(&*tile) {
                tile.add(OnTile { routine });
            }
        }

        let board = &shown.board;
        let viewer = self.viewer(&account, tiles_on(board)).await?;
        let lines = self.lines(&viewer).await?;
        let in_order = Arranged::of(&today, viewer.today(now)).shown();
        let arranged = in_order.filter(|_| shown.view == View::Draft && matches!(shown.caller.by, By::Session { .. }));
        // Somebody shares it no longer, or it was taken off the board that the person works on.
        let is_theirs = shown.view == View::Draft && board.is_sent();
        let is_gone = |name: &str| is_theirs && viewer.tile(name).is_none();
        gone.retain(|name| is_gone(name));
        if !gone.is_empty() {
            let forget = move |own: &Own<'_>| Ok(gone.iter().try_for_each(|tile| own.set_today(TodayText::Page(tile), None))?);
            self.0.kit.change(&account, forget).await?;
        }
        let phone = self.on_phone(&viewer, |tile| is_gone(tile)).await?;
        shown.layout.add(OnLayout { now: placed.on_board() });
        shown.answer.add(OfToday { arranged, now_note: placed.note, now_lines: lines, phone });
        Ok(())
    }

    /// Has the pages of an account ask for Today again, once this change of it is kept.
    fn tell(&self, own: &Own<'_>) {
        self.tell_of(own, ["now"]);
    }

    /// Has them ask again for each of these.
    fn tell_of(&self, own: &Own<'_>, what: impl IntoIterator<Item = &'static str>) {
        let (kit, account) = (Arc::clone(&self.0.kit), Topic::Account(own.id().into()));
        let events: Vec<_> = what.into_iter().map(Event::changed).collect();
        own.after(move || events.iter().for_each(|event| kit.live.tell(&account, event)));
    }
}

/// The tiles on a board, without those of the person's own that cannot be shown.
fn tiles_on(board: &Board) -> impl Iterator<Item = TileRef> {
    board.layout.tiles().map(|tile| &tile.name).filter(|name| !name.is_own() || board.tiles.contains_key(&***name)).cloned()
}

/// Today's part of a board that is shown.
struct OnBoard(Weak<Inner>);

/// What it says of the board as a whole.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct OfToday {
    /// The day's order of the board, for its person alone.
    #[serde(skip_serializing_if = "Option::is_none")]
    arranged: Option<arranged::Shown>,
    /// The assistant's note above the lines, until its end.
    now_note: Option<placed::Note>,
    /// What the tiles on the board say to this person, with what they did with it.
    now_lines: Vec<lines::Shown>,
    /// While they have a phone that lines go to.
    #[serde(skip_serializing_if = "Option::is_none")]
    phone: Option<phone::Switched>,
}

/// What stands on the board besides what its person put there.
#[derive(Serialize, JsonSchema)]
struct OnLayout<'a> {
    /// The tiles that Today has at its top.
    now: Vec<placed::OnBoard<'a>>,
}

#[derive(Serialize, JsonSchema)]
struct OnTile {
    routine: routines::OnTile,
}

impl Part for OnBoard {
    fn adds<'a>(&'a self, shown: &'a mut Shown) -> BoxFuture<'a, Answer<()>> {
        Box::pin(async move { if let Some(day) = self.0.upgrade() { Day(day).add_to(shown).await } else { Ok(()) } })
    }

    fn says(&self, types: &mut Types<'_>) {
        types.answer_has::<OfToday>();
        types.layout_has::<OnLayout<'_>>();
        types.tiles_may_have::<OnTile>();
    }
}

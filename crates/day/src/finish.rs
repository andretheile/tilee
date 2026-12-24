//! Finishing a line of Today without opening its tile, taking that back, and putting a line off until tomorrow.
//!
//! The page names a line by its tile and its text, and nothing else. What is written is what the hub keeps of that line: it
//! was checked when the tile said it, and can change nothing but the tile that said it. The write is the person's own, with
//! the right that they have at that moment.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use axum::http::StatusCode;
use tilee_boards::{NotChanged, TileId, Writer};
use tilee_kit::{Answer, Caller, Refusal, Time, secrets};
use tilee_rules::board::TileRef;
use tilee_rules::item_change::{MadeChange, NotMade, Words};

use crate::Day;
use crate::lines::{Lines, Says, Shown, Tick};
use crate::said::Line;
use crate::viewer::{Tile, Viewer};

/// How long a line that was finished can be taken back: longer than the page offers it.
const KEPT: Duration = Duration::from_secs(10 * 60);
const KEPT_OF_ONE: usize = 50;
const KEPT_IN_ALL: usize = 10_000;

/// What people finished a moment ago, the oldest first. It is in memory alone: after a restart the tile's own history is
/// the way back, as it is when the time is over.
#[derive(Default)]
pub(crate) struct Finished(Mutex<VecDeque<One>>);

#[derive(Clone)]
struct One {
    /// Whoever knows it takes it back, if they are the person.
    id: String,
    person: Arc<str>,
    tile: Tile,
    made: MadeChange,
    /// What the tile's page said for them, and its place there. A script says its line again by itself.
    said: Option<(usize, Line)>,
    until: Time,
}

impl Finished {
    fn all(&self) -> MutexGuard<'_, VecDeque<One>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn keep(&self, one: One, now: Time) {
        let mut all = self.all();
        all.retain(|other| other.until > now);
        if all.iter().filter(|other| other.person == one.person).count() >= KEPT_OF_ONE
            && let Some(oldest) = all.iter().position(|other| other.person == one.person)
        {
            all.remove(oldest);
        }
        if all.len() >= KEPT_IN_ALL {
            all.pop_front();
        }
        all.push_back(one);
    }

    fn get(&self, person: &str, id: &str, now: Time) -> Option<One> {
        self.all().iter().find(|one| one.id == id && *one.person == *person && one.until > now).cloned()
    }

    fn forget(&self, id: &str) {
        self.all().retain(|one| one.id != id);
    }
}

impl Day {
    /// Finishes a line for whoever asks. The answer is what takes that back, or `None` when somebody else finished it at the
    /// same moment: it is done, and theirs to take back.
    pub(crate) async fn finish(&self, caller: &Caller, tile: &str, text: &str) -> Answer<Option<String>> {
        let (Viewer { person, zone, mut tiles }, lines) = self.before(caller, tile, text).await?;
        // Two may read the same, such as two tasks of one name: the first that is still open.
        let line = lines.iter().find(|shown| shown.tick == Some(Tick::Open)).or_else(|| lines.iter().find(|shown| shown.line.done.is_some()));
        let (Some(change), Some(tile)) = (line.and_then(|shown| shown.line.done.clone()), tiles.pop()) else { return Err(no_line()) };
        let now = self.0.kit.clock.now();
        // As it stands before the change: the tile's page takes the line away as soon as it hears of that.
        let (name, viewer, text) = (tile.name.clone(), Arc::clone(&person), text.to_owned());
        let said = self.0.kit.look(&person, move |own| {
            let lines = Lines::of(&own.today()?, Says::Page { tile: &name, person: &viewer }, now);
            Ok(lines.find(&text).map(|(at, line)| (at, line.clone())))
        });
        let said = said.await?;
        let today = zone.day(now.0).to_string();
        let makes = move |held: &mut _| change.make(held, Words { today: Some(&today), ..Words::default() }, None);
        match self.0.boards.change_in(&Writer::of(caller), &tile.id, makes).await {
            Ok((_, made)) => {
                let id = secrets::random::<12>();
                self.0.finished.keep(One { id: id.clone(), person, tile, made, said, until: now + KEPT }, now);
                Ok(Some(id))
            }
            Err(NotChanged::Item(NotMade::Made)) => Ok(None),
            Err(why) => Err(not_finished(why, &person, &tile.id)),
        }
    }

    /// Takes back what somebody finished: only what that changed.
    pub(crate) async fn take_back(&self, caller: &Caller, id: &str) -> Answer<()> {
        let now = self.0.kit.clock.now();
        let one = self.0.finished.get(&caller.account, id, now);
        let One { person, tile, made, said, .. } = one.ok_or_else(|| Refusal::missing("line_not_kept", "this can no longer be undone from Today"))?;
        let back = move |held: &mut _| made.take_back(held).map_err(|_| NotMade::Gone);
        self.0.boards.change_in(&Writer::of(caller), &tile.id, back).await.map_err(|why| not_finished(why, &person, &tile.id))?;
        self.0.finished.forget(id);
        // Its page took the line away, and says it again when it hears of this. Here it is back at once.
        if let Some((at, line)) = said {
            let put = self.0.kit.change(&caller.account, move |own| Lines::change(own, Says::Page { tile: &tile.name, person: &person }, |lines| lines.put_back(at, line, now)));
            put.await?;
        }
        Ok(())
    }

    /// Puts a line off until the person's next midnight, if something of it is left to be shown then.
    pub(crate) async fn put_off(&self, caller: &Caller, tile: &str, text: &str) -> Answer<Time> {
        let (Viewer { tiles, .. }, lines) = self.before(caller, tile, text).await?;
        let (Some(_), Some(tile)) = (lines.first(), tiles.first()) else { return Err(no_line()) };
        let until = lines.iter().find_map(|shown| shown.tomorrow).ok_or_else(|| Refusal::conflict("last_day", "nothing of this line is left to show tomorrow"))?;
        let text = text.to_owned();
        self.mark(caller, &tile.name, Some(&tile.id), move |lines, person| lines.put_off(&text, person, until)).await?;
        Ok(until)
    }

    /// Hides a line from whoever asks, also one of a tile that is shared with them no longer.
    pub(crate) async fn hide(&self, caller: &Caller, tile: TileRef, text: String) -> Answer<()> {
        let there = self.viewer(&caller.account, [tile.clone()]).await?.tiles;
        let missing = Refusal::missing("not_in_now", format!("\"{tile}\" has no such line in Now"));
        let is_hidden = self.mark(caller, &tile, there.first().map(|tile| &tile.id), move |lines, person| lines.hide(&text, person)).await?;
        if is_hidden { Ok(()) } else { Err(missing) }
    }

    /// Does the same to what a tile's page said for whoever asks and to what its script says: they see both as one line where
    /// they read alike. Whether either did something.
    async fn mark(&self, caller: &Caller, name: &TileRef, tile: Option<&TileId>, mark: impl Fn(&mut Lines, &str) -> bool + Clone + Send + 'static) -> Answer<bool> {
        let (day, person, name, marks) = (self.clone(), Arc::clone(&caller.account), name.clone(), mark.clone());
        let page = self.0.kit.change_as(caller, move |own| {
            day.tell(own);
            Lines::change(own, Says::Page { tile: &name, person: &person }, |lines| marks(lines, &person))
        });
        let page = page.await?;
        let Some(TileId { owner, name }) = tile.cloned() else { return Ok(page) };
        let person = Arc::clone(&caller.account);
        let script = self.0.kit.change(&owner, move |own| Lines::change(own, Says::Script { tile: &name }, |lines| mark(lines, &person)));
        Ok(page | script.await?)
    }

    /// The lines that read so and that whoever asks has before them now, and the tile.
    async fn before(&self, caller: &Caller, tile: &str, text: &str) -> Answer<(Viewer, Vec<Shown>)> {
        let name = TileRef::try_from(tile).map_err(|_| no_line())?;
        if name.is_own() {
            self.0.boards.own(&caller.account, &name).await.map_err(|refusal| if refusal.code() == "unknown_widget" { no_line() } else { refusal })?;
        }
        let viewer = self.viewer(&caller.account, [name]).await?;
        let now = self.0.kit.clock.now();
        let mut lines = self.lines(&viewer).await?;
        lines.retain(|shown| shown.line.text == text && shown.is_there(now));
        Ok((viewer, lines))
    }
}

fn no_line() -> Refusal {
    Refusal::conflict("line_changed", "Today holds no such line any more; open the tile")
}

/// Why a line was not finished, for whoever pressed. Whose storage is full makes a difference to them.
fn not_finished(why: NotChanged, person: &str, tile: &TileId) -> Refusal {
    match why {
        NotChanged::Item(_) => Refusal::conflict("line_changed", "the tile no longer holds what this line is about as it was; open the tile"),
        NotChanged::Refused(refusal) if refusal.code() == "storage_full" && *tile.owner != *person => Refusal::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "owner_full",
            "the widgets of this one's owner have reached what this server keeps for them, so this was not saved; the owner has to make room first",
        ),
        NotChanged::Refused(refusal) => refusal,
    }
}

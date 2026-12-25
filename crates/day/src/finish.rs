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
use crate::fits::{self, Kept};
use crate::lines::{Lines, Says, Shown, Tick};
use crate::said::Line;
use crate::viewer::Viewer;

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
    tile: TileId,
    /// What the person's board calls it.
    name: TileRef,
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
        let (viewer, lines) = self.before(caller, tile, text).await?;
        // Two may read the same, such as two tasks of one name: the first that is still open.
        let line = lines.iter().find(|shown| shown.tick == Some(Tick::Open)).or_else(|| lines.iter().find(|shown| shown.line.done.is_some()));
        let here = viewer.tile(tile).and_then(|tile| Some((tile.name.clone(), tile.id.clone()?)));
        let (Some(change), Some((name, tile))) = (line.and_then(|shown| shown.line.done.clone()), here) else { return Err(no_line()) };
        let Viewer { person, zone, .. } = viewer;
        let now = self.0.kit.clock.now();
        // As it stands before the change: the tile's page takes the line away as soon as it hears of that.
        let (of, viewer, text) = (name.clone(), Arc::clone(&person), text.to_owned());
        let said = self.0.kit.look(&person, move |own| {
            let lines = Lines::of(&own.today()?, Says::Page { tile: &of, person: &viewer }, now);
            Ok(lines.find(&text).map(|(at, line)| (at, line.clone())))
        });
        let said = said.await?;
        let today = zone.day(now.0).to_string();
        let makes = move |held: &mut _| change.make(held, Words { today: Some(&today), ..Words::default() }, None);
        match self.0.boards.change_in(&Writer::of(caller), &tile, makes).await {
            Ok((_, made)) => {
                let id = secrets::random::<12>();
                self.0.finished.keep(One { id: id.clone(), person, tile, name, made, said, until: now + KEPT }, now);
                Ok(Some(id))
            }
            Err(NotChanged::Item(NotMade::Made)) => Ok(None),
            Err(why) => Err(not_finished(why, &person, &tile)),
        }
    }

    /// Takes back what somebody finished: only what that changed.
    pub(crate) async fn take_back(&self, caller: &Caller, id: &str) -> Answer<()> {
        let now = self.0.kit.clock.now();
        let one = self.0.finished.get(&caller.account, id, now);
        let One { person, tile, name, made, said, .. } = one.ok_or_else(|| Refusal::missing("line_not_kept", "this can no longer be undone from Today"))?;
        let back = move |held: &mut _| made.take_back(held).map_err(|_| NotMade::Gone);
        self.0.boards.change_in(&Writer::of(caller), &tile, back).await.map_err(|why| not_finished(why, &person, &tile))?;
        self.0.finished.forget(id);
        // Its page took the line away, and says it again when it hears of this. Here it is back at once.
        if let Some((at, line)) = said {
            let put = self.0.kit.change(&caller.account, move |own| Lines::change(own, Says::Page { tile: &name, person: &person }, |lines| lines.put_back(at, line, now)));
            put.await?;
        }
        Ok(())
    }

    /// Puts a line off until the person's next midnight, if something of it is left to be shown then.
    pub(crate) async fn put_off(&self, caller: &Caller, tile: &str, text: &str) -> Answer<Time> {
        let (viewer, lines) = self.before(caller, tile, text).await?;
        let Some(name) = lines.first().map(|shown| shown.widget.clone()) else { return Err(no_line()) };
        let until = lines.iter().find_map(|shown| shown.tomorrow).ok_or_else(|| Refusal::conflict("last_day", "nothing of this line is left to show tomorrow"))?;
        self.set_aside(caller, viewer, name, text, Aside::Until(until)).await?;
        Ok(until)
    }

    /// Hides a line from whoever asks, also one of a tile that is shared with them no longer.
    pub(crate) async fn hide(&self, caller: &Caller, tile: TileRef, text: &str) -> Answer<()> {
        let viewer = self.viewer(&caller.account, [tile.clone()]).await?;
        let missing = Refusal::missing("not_in_now", format!("\"{tile}\" has no such line in Now"));
        if self.set_aside(caller, viewer, tile, text, Aside::Hidden).await? { Ok(()) } else { Err(missing) }
    }

    /// Does the same to what a tile's page said for whoever asks, to what its script says, and to the rules of what must
    /// fit that say something there: whoever sees them sees one line where they read alike. Whether any of it did something.
    async fn set_aside(&self, caller: &Caller, viewer: Viewer, name: TileRef, text: &str, aside: Aside) -> Answer<bool> {
        let (day, person, said, id) = (self.clone(), Arc::clone(&caller.account), text.to_owned(), viewer.tile(&name).and_then(|tile| tile.id.clone()));
        let own = self.0.kit.change_as(caller, move |own| {
            day.tell(own);
            let by_rules = fits::mark(own, &viewer, &name, &said, |rule| aside.of_rule(rule))?;
            Ok(Lines::change(own, Says::Page { tile: &name, person: &person }, |lines| aside.of_tile(lines, &said, &person))? | by_rules)
        });
        let own = own.await?;
        let Some(TileId { owner, name }) = id else { return Ok(own) };
        let (person, said) = (Arc::clone(&caller.account), text.to_owned());
        let script = self.0.kit.change(&owner, move |own| Lines::change(own, Says::Script { tile: &name }, |lines| aside.of_tile(lines, &said, &person)));
        Ok(own | script.await?)
    }

    /// The lines that read so and that whoever asks has before them now, with the person and the tile.
    async fn before(&self, caller: &Caller, tile: &str, text: &str) -> Answer<(Viewer, Vec<Shown>)> {
        let name = TileRef::try_from(tile).map_err(|_| no_line())?;
        if name.is_own() {
            self.0.boards.own(&caller.account, &name).await.map_err(|refusal| if refusal.code() == "unknown_widget" { no_line() } else { refusal })?;
        }
        let of = name.clone();
        let mut names = self.0.kit.look(&caller.account, move |own| fits::tiles_beside(own, &of)).await?;
        names.push(name.clone());
        let viewer = self.viewer(&caller.account, names).await?;
        let now = self.0.kit.clock.now();
        let mut lines = self.lines(&viewer).await?;
        lines.retain(|shown| shown.widget == name && shown.line.text == text && shown.is_there(now));
        Ok((viewer, lines))
    }
}

/// What a person does with a line without finishing its matter.
#[derive(Clone, Copy)]
enum Aside {
    /// It is away until something else is said.
    Hidden,
    Until(Time),
}

impl Aside {
    fn of_tile(self, lines: &mut Lines, text: &str, person: &str) -> bool {
        match self {
            Self::Hidden => lines.hide(text, person),
            Self::Until(until) => lines.put_off(text, person, until),
        }
    }

    fn of_rule(self, rule: &mut Kept) {
        match self {
            Self::Hidden => rule.hides(),
            Self::Until(until) => rule.waits_until(until),
        }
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

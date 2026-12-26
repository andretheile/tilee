//! A routine as its account keeps it, and how it changes.

use jiff::civil::Date;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_channels::Channel;
use tilee_chat::{Internet, Run, Status};
use tilee_kit::{Record, Time, secrets};
use tilee_rules::clock::Zone;
use tilee_rules::internet::Level;
use tilee_rules::names::TileName;
use tilee_rules::said::{Said, Sentence};
use tilee_rules::say;
use tilee_rules::text::code_points;

use super::schedule::Schedule;
use super::wanted::{New, Place, Wanted, joined, read};

/// How many of its last runs are shown.
const SHOWN: usize = 5;
/// What an archive leaves out of a routine.
const NOT_ARCHIVED: [&str; 4] = ["proposedRun", "waitingSince", "arranges", "change"];
/// The most that an archive has of an id, of what a script said to a run, and of why a run went wrong.
const ID: usize = 64;
const NOTE: usize = 400;
const MESSAGE: usize = 100_000;
/// The runs that its tile may ask for in a day, until the person says another number.
const ASKED_A_DAY: u32 = 6;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Routine {
    pub id: String,
    created_at: Time,
    #[serde(flatten)]
    pub does: Does,
    pub enabled: bool,
    /// The person allowed it as it is. Until then it does not run, neither by itself nor when somebody wants it to.
    pub approved: bool,
    /// As they allowed it last.
    allowed: Option<Does>,
    /// The run that made it or changed what it does.
    pub proposed_run: Option<String>,
    /// What an agent would have it do instead. It goes on as its person allowed it until they say yes to that.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub change: Option<Change>,
    /// Its tile was taken off the board, which switched it off.
    orphaned: bool,
    /// There is one while it is switched on.
    next_run: Option<Time>,
    /// It came due then, and waits for its turn.
    waiting_since: Option<Time>,
    last_run: Option<LastRun>,
    /// The newest first.
    recent_runs: Vec<Past>,
    #[serde(flatten)]
    pub may: May,
    #[serde(flatten)]
    pub asks: Asks,
    /// It puts the board in order for the day. One routine of a person's does at the most.
    pub arranges: bool,
    /// It goes through the assistants' notes and says what could be tidied. One does at the most, and none of a tile.
    pub tidies: bool,
}

/// What a tile shows of the routine that keeps it current.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "WidgetRoutine")]
pub(crate) struct OnTile {
    id: String,
    title: String,
    enabled: bool,
    approved: bool,
    last_run: Option<LastRun>,
    next_run: Option<Time>,
    /// Since when it waits for its turn behind another one.
    #[serde(skip_serializing_if = "Option::is_none")]
    waiting_since: Option<Time>,
}

/// What a person allows as a whole. A change of any of it by an agent asks them again.
#[derive(Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "RoutineAllowed")]
pub(crate) struct Does {
    pub title: String,
    pub prompt: String,
    pub schedule: Schedule,
    /// It says nothing when it has nothing to say.
    pub quiet: bool,
    /// The tile that it keeps current.
    pub widget: Option<TileName>,
    /// A level of its own; none for that of all routines.
    pub internet: Option<Level>,
}

/// A change of what a routine does, which waits for its person.
#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "RoutineChange")]
pub(crate) struct Change {
    /// The run that proposes it, where that is known.
    pub run: Option<String>,
    pub at: Time,
    pub does: Does,
}

/// What the person lets it do besides. An agent only ever takes away from it.
#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct May {
    /// The tiles that it writes while others see them.
    pub writes: Vec<TileName>,
    /// Its tile has it run.
    pub on_event: bool,
    max_event_runs: u32,
    /// Where else than on the board its result goes.
    pub tell: Vec<Channel>,
}

/// What a builder asked the person to let it do, and what they have not answered yet.
#[derive(Clone, Default, Serialize, Deserialize, JsonSchema)]
pub(crate) struct Asks {
    #[serde(rename = "wantsWrites")]
    pub writes: Vec<TileName>,
    #[serde(rename = "wantsOnEvent")]
    pub on_event: bool,
    #[serde(rename = "wantsTell")]
    pub tell: Vec<Channel>,
}

impl Asks {
    pub(crate) fn is_nothing(&self) -> bool {
        self.writes.is_empty() && !self.on_event && self.tell.is_empty()
    }
}

/// What became of it the last time it was to run.
#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "RoutineLastRun")]
pub(crate) struct LastRun {
    pub at: Time,
    /// Not known while it goes.
    ok: Option<bool>,
    run: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skipped: Option<Skipped>,
    /// Why it did not go, or not well.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_said: Option<Said>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    internet: Option<Internet>,
}

/// Why a run that was due never was.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "RoutineSkip")]
pub(crate) enum Skipped {
    Offline,
    Busy,
    Limit,
    NoAgent,
    Unavailable,
    TookOver,
}

#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "RoutineRunEntry")]
struct Past {
    at: Time,
    run: String,
    by: Cause,
    ok: Option<bool>,
    /// What the script of its tile said to it. Only the person reads that.
    note: Option<String>,
}

/// What has a routine run.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "RoutineAsker")]
pub(crate) enum Cause {
    Schedule,
    /// The person wants it now.
    User,
    /// Its tile's script that fetches something new.
    Refresh,
    /// A job of its tile's.
    Job,
}

/// A routine as its person sees it, or something that acts for them.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "Routine")]
pub(crate) struct Shown {
    id: String,
    #[serde(flatten)]
    does: Does,
    enabled: bool,
    /// The person allowed it as it is. Until then it does not run, neither by itself nor when somebody wants it to.
    approved: bool,
    /// While it waits for that: as they allowed it last, if they ever did, so that they see what an agent changed.
    last_allowed: Option<Does>,
    /// The run that made it or changed what it does.
    proposed_run: Option<String>,
    /// What an agent would have it do instead. It goes on as its person allowed it until they say yes to that.
    #[serde(skip_serializing_if = "Option::is_none")]
    change: Option<Change>,
    /// Its tile was taken off the board, which switched it off.
    orphaned: bool,
    /// There is one while it runs by itself.
    next_run: Option<Time>,
    /// It came due then, and waits for its turn.
    waiting_since: Option<Time>,
    last_run: Option<LastRun>,
    /// The newest first.
    recent_runs: Vec<Past>,
    #[serde(flatten)]
    may: May,
    #[serde(flatten)]
    asks: Asks,
    /// The runs that its tile asked for today.
    event_runs_today: usize,
    /// It puts the board in order for the day. One routine of a person's does at the most.
    arranges: bool,
    /// It goes through the assistants' notes and says what could be tidied. One does at the most, and none of a tile.
    tidies: bool,
}

impl Record for Routine {
    const KIND: &'static str = "routine";

    fn id(&self) -> &str {
        &self.id
    }

    fn due(&self) -> Option<Time> {
        self.waiting_since.or(self.next_run).filter(|_| self.runs())
    }
}

impl Routine {
    /// One that somebody wants, who may want all of that. Nobody allowed it yet, unless that is among it.
    pub fn new(New { wanted, title, prompt, schedule }: New, now: Time, zone: &Zone) -> Self {
        let new = Self {
            id: format!("r_{}", secrets::random::<9>()),
            created_at: now,
            // It speaks when it has something to say, unless somebody wants it otherwise.
            does: Does { title, prompt, schedule, quiet: true, widget: None, internet: None },
            enabled: true,
            approved: false,
            allowed: None,
            proposed_run: None,
            change: None,
            orphaned: false,
            next_run: None,
            waiting_since: None,
            last_run: None,
            recent_runs: Vec::new(),
            may: May { writes: Vec::new(), on_event: false, max_event_runs: ASKED_A_DAY, tell: Vec::new() },
            asks: Asks::default(),
            arranges: false,
            tidies: false,
        };
        new.with(wanted, now, zone)
    }

    /// It with what is wanted of it, by somebody who may want all of that.
    pub fn with(self, wanted: Wanted, now: Time, zone: &Zone) -> Self {
        let mut routine = self.clone();
        let begins_anew = wanted.schedule.is_some() || wanted.enabled == Some(true) && !self.enabled || wanted.approved == Some(true) && !self.approved || self.next_run.is_none();
        // It has a tile again, or its person wants it without.
        routine.orphaned &= wanted.widget.is_none() && wanted.enabled != Some(true);
        routine.takes(wanted);
        // Whatever it was to do instead was said of what it did until now.
        if routine.does != self.does
            && let Some(change) = routine.change.take()
            && routine.approved
            && change.does == routine.does
        {
            // Its person said yes to it: the answer of that run shows so.
            routine.proposed_run = change.run;
        }
        if routine.approved {
            routine.allowed = Some(routine.does.clone());
        }
        if !routine.runs() {
            routine.waiting_since = None;
        }
        if !routine.enabled {
            routine.next_run = None;
        } else if begins_anew {
            routine.next_run = routine.does.schedule.next(now, now, zone);
        }
        routine
    }

    /// It is and may what is wanted, and nothing of that is a question any more.
    fn takes(&mut self, wanted: Wanted) {
        if let Some(run) = wanted.proposed_run {
            self.proposed_run = run;
        }
        let Self { does, may, asks, .. } = self;
        let Does { title, prompt, schedule, quiet, widget, internet } = does;
        take(title, wanted.title);
        take(prompt, wanted.prompt);
        take(schedule, wanted.schedule);
        take(quiet, wanted.quiet);
        take(widget, wanted.widget);
        take(internet, wanted.internet);
        take(&mut self.enabled, wanted.enabled);
        take(&mut self.approved, wanted.approved);
        let May { writes, on_event, max_event_runs, tell } = may;
        take(writes, wanted.writes);
        take(on_event, wanted.on_event);
        take(max_event_runs, wanted.max_event_runs);
        take(tell, wanted.tell);
        take(&mut asks.writes, wanted.wants_writes);
        take(&mut asks.on_event, wanted.wants_on_event);
        take(&mut asks.tell, wanted.wants_tell);
        take(&mut self.arranges, wanted.arranges);
        take(&mut self.tidies, wanted.tidies);

        // Without a tile there is nothing that has it run, and the notes are no business of a tile.
        let has_tile = does.widget.is_some();
        may.on_event &= has_tile;
        asks.on_event &= has_tile && !may.on_event;
        asks.writes.retain(|tile| !may.writes.contains(tile));
        asks.tell.retain(|channel| !may.tell.contains(channel));
        asks.tell.sort_unstable();
        self.tidies &= !has_tile;
    }

    /// It with something else that it could do, for its person to say yes to. What the same run said before stays, but for
    /// what it says again. `None` when it does all of that already.
    pub fn with_change(self, wanted: Wanted, run: Option<String>, now: Time) -> Option<Self> {
        let before = self.change.as_ref().filter(|change| run.is_some() && change.run == run);
        let mut other = Self { does: before.map_or_else(|| self.does.clone(), |change| change.does.clone()), ..self.clone() };
        other.takes(wanted);
        (other.does != self.does).then(|| Self { change: Some(Change { run, at: now, does: other.does }), ..self })
    }

    /// As it goes into its account's archive: without what is between it and that account's runs and board.
    pub fn archived(&self) -> Value {
        let mut written = serde_json::json!(self);
        let fields = written.as_object_mut().expect("a routine has fields");
        fields.retain(|name, _| !NOT_ARCHIVED.contains(&&**name));
        written
    }

    /// One out of an archive, as it was there but for its id. Everything that somebody may want of a routine is held to
    /// the same as when they ask for it.
    pub(crate) fn of_archive(written: &Place<'_>, id: String) -> Result<Self, String> {
        let wanted = read(written)?;
        written.read("allowed", read)?;
        let Some(fields) = written.value.as_object() else { return written.wrong("a routine is an object") };
        let mut all = fields.clone();
        all.extend(NOT_ARCHIVED.map(str::to_owned).into_iter().zip([Value::Null, Value::Null, false.into(), Value::Null]));
        let mut routine: Self = serde_json::from_value(all.into()).or_else(|error| written.wrong(error))?;
        let known = routine.archived();
        if let Some(name) = other_than(written.value, &known) {
            return written.wrong(format_args!("it has \"{name}\", which no export writes"));
        }
        if let Some(name) = names(&known).find(|name| !fields.contains_key(*name)) {
            return written.wrong(format_args!("it has no \"{name}\""));
        }
        let runs = routine.last_run.iter().filter_map(|last| last.run.as_ref()).chain(routine.recent_runs.iter().map(|past| &past.run));
        let is_long = |text: &Option<String>, most| text.as_ref().is_some_and(|text| code_points(text) > most);
        if [&routine.id].into_iter().chain(runs).any(|id| !(1..=ID).contains(&id.len())) {
            return written.wrong("an id is none");
        }
        if routine.recent_runs.len() > SHOWN
            || routine.recent_runs.iter().any(|past| is_long(&past.note, NOTE))
            || routine.last_run.as_ref().is_some_and(|last| is_long(&last.message, MESSAGE))
        {
            return written.wrong("it says more of its runs than is kept");
        }
        routine.takes(wanted);
        routine.id = id;
        Ok(routine)
    }

    /// Whether its person let it do anything.
    pub fn is_let(&self) -> bool {
        self.approved || self.may.on_event || !self.may.writes.is_empty() || !self.may.tell.is_empty() || self.does.internet.is_some()
    }

    /// Nobody has let it do anything here. It asks for what it could do where it comes from.
    pub(crate) fn asks_anew(self) -> Self {
        let May { writes, on_event, tell, max_event_runs } = self.may;
        Self {
            approved: false,
            allowed: None,
            does: Does { internet: None, ..self.does },
            asks: Asks { writes: joined(&writes, self.asks.writes), on_event: on_event || self.asks.on_event, tell: joined(&tell, self.asks.tell) },
            may: May { writes: Vec::new(), on_event: false, tell: Vec::new(), max_event_runs },
            ..self
        }
    }

    /// Whether it runs by itself.
    pub fn runs(&self) -> bool {
        self.enabled && self.approved
    }

    /// Whether its tile may have it run.
    pub(crate) fn runs_for_its_tile(&self) -> bool {
        self.runs() && !self.orphaned && self.does.widget.is_some() && self.may.on_event
    }

    /// Its last time, if that did not go well and there is to be another.
    pub fn failed(&self) -> Option<&LastRun> {
        self.last_run.as_ref().filter(|last| (last.ok == Some(false) || last.skipped.is_some()) && self.enabled && !self.orphaned)
    }

    pub(crate) fn asked_most(&self) -> usize {
        self.may.max_event_runs as usize
    }

    pub(crate) fn waiting_since(&self) -> Option<Time> {
        self.waiting_since
    }

    /// When it runs next, for whoever looks at it. One that waits for its person has a time only for when they allow it.
    pub fn next_run(&self) -> Option<Time> {
        self.next_run.filter(|_| self.runs())
    }

    /// The clock on its person's wall shows another time now.
    pub fn moves(&mut self, now: Time, zone: &Zone) {
        if self.enabled && !matches!(self.does.schedule, Schedule::Every { .. }) {
            self.next_run = self.does.schedule.next(now, now, zone);
        }
    }

    /// Its tile is not on the board any more. What the person let that one do holds for no other of its name. Whether it
    /// had it until now.
    pub(crate) fn loses_its_tile(&mut self) -> bool {
        let had_it = !self.orphaned;
        if had_it {
            (self.enabled, self.orphaned) = (false, true);
            (self.next_run, self.waiting_since) = (None, None);
            (self.may.on_event, self.asks.on_event) = (false, false);
        }
        had_it
    }

    /// If its time has come, it waits for its turn from now on. Its next time does not move with that; one that waits
    /// already waits for one run still.
    pub(crate) fn comes_due(&mut self, now: Time, zone: &Zone) -> bool {
        let Some(due) = self.next_run().filter(|due| *due <= now) else { return false };
        self.next_run = self.does.schedule.next(now, due, zone);
        self.waiting_since.get_or_insert(now);
        true
    }

    /// Its turn passed without a run.
    pub(crate) fn is_skipped(&mut self, skipped: Skipped, why: Sentence, now: Time) {
        self.waiting_since = None;
        self.last_run = Some(LastRun { at: now, ok: Some(false), run: None, skipped: Some(skipped), message: Some(why.text), message_said: why.said, internet: None });
    }

    /// It has a run, whatever the cause: that was its turn.
    pub fn begins(&mut self, run: &str, by: Cause, note: Option<String>, now: Time) {
        self.waiting_since = None;
        self.last_run = Some(LastRun { at: now, ok: None, run: Some(run.to_owned()), skipped: None, message: None, message_said: None, internet: None });
        self.recent_runs.insert(0, Past { at: now, run: run.to_owned(), by, ok: None, note });
        self.recent_runs.truncate(SHOWN);
    }

    /// A run of it is over. A later one may have begun since.
    pub fn ends(&mut self, run: &Run) {
        let is_well = run.status == Status::Done;
        if let Some(past) = self.recent_runs.iter_mut().find(|past| past.run == run.id) {
            past.ok = Some(is_well);
        }
        let Some(last) = self.last_run.as_mut().filter(|last| last.run.as_ref() == Some(&run.id)) else { return };
        last.ok = Some(is_well);
        if !is_well {
            let why = run.error.as_ref().filter(|error| !error.message.is_empty()).map(|error| Sentence { text: error.message.clone(), said: error.message_said.clone() });
            let why = why.unwrap_or_else(|| if run.status == Status::Cancelled { say!("chat.stopped") } else { say!("chat.run_failed") });
            (last.message, last.message_said) = (Some(why.text), why.said);
        }
        last.internet = run.internet.clone().filter(|internet| internet.given.is_some());
    }

    /// A run that its tile asked for never went, so there was none.
    pub fn forgets(&mut self, run: &str) {
        self.recent_runs.retain(|past| past.run != run);
    }

    /// As its person sees it, or something that acts for them.
    pub fn shown(self, asked_today: usize, to_person: bool) -> Shown {
        let next_run = self.next_run();
        let Self { id, does, enabled, approved, allowed, proposed_run, change, orphaned, waiting_since, last_run, mut recent_runs, may, asks, arranges, tidies, .. } = self;
        if !to_person {
            recent_runs.iter_mut().for_each(|past| past.note = None);
        }
        let last_allowed = allowed.filter(|_| !approved);
        let event_runs_today = asked_today;
        Shown {
            id,
            does,
            enabled,
            approved,
            last_allowed,
            proposed_run,
            change,
            orphaned,
            next_run,
            waiting_since,
            last_run,
            recent_runs,
            may,
            asks,
            event_runs_today,
            arranges,
            tidies,
        }
    }

    /// What its tile shows of it.
    pub fn on_its_tile(self) -> OnTile {
        let next_run = self.next_run();
        let Self { id, does: Does { title, .. }, enabled, approved, last_run, waiting_since, .. } = self;
        OnTile { id, title, enabled, approved, last_run, next_run, waiting_since }
    }
}

fn names(object: &Value) -> impl Iterator<Item = &str> {
    object.as_object().into_iter().flat_map(|fields| fields.keys().map(String::as_str))
}

/// The first field in `written` that `known` has none of.
fn other_than<'a>(written: &'a Value, known: &Value) -> Option<&'a str> {
    if let (Some(written), Some(known)) = (written.as_array(), known.as_array()) {
        return written.iter().zip(known).find_map(|(written, known)| other_than(written, known));
    }
    names(written).find_map(|name| known.get(name).map_or(Some(name), |known| other_than(&written[name], known)))
}

fn take<T>(place: &mut T, new: Option<T>) {
    if let Some(new) = new {
        *place = new;
    }
}

/// How many runs of routines an account had on the last day that had one.
#[derive(Serialize, Deserialize)]
pub(crate) struct RunsOfDay {
    pub day: Date,
    pub runs: usize,
}

impl Record for RunsOfDay {
    const KIND: &'static str = "routine-day";

    fn id(&self) -> &str {
        ""
    }
}

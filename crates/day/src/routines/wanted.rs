//! What somebody wants of a routine, and how much of that they may.
//!
//! The person decides what a routine does and may do. What an agent makes, or changes of what one does, waits for them;
//! a builder can ask them to let it do more, and an assistant cannot even that. Everybody may take something away.

use schemars::JsonSchema;
use serde_json::Value;
use tilee_channels::Channel;
use tilee_chat::{Chat, Conversation, Status};
use tilee_kit::{Account, Answer, By, Caller, Refusal, RunKind};
use tilee_rules::clock::Weekday;
use tilee_rules::internet::Level;
use tilee_rules::json;
use tilee_rules::names::TileName;
use tilee_rules::text::{code_points, trim};

use super::routine::{Does, Routine};
use super::schedule::{At, Schedule};

/// What is to be another than it is. The person's answers to what a builder asked are among it.
#[derive(Clone, Default, JsonSchema)]
#[schemars(rename = "RoutineWanted", rename_all = "camelCase")]
pub(crate) struct Wanted {
    pub title: Option<String>,
    pub prompt: Option<String>,
    pub schedule: Option<Schedule>,
    pub quiet: Option<bool>,
    #[schemars(extend("null" = true))]
    pub widget: Option<Option<TileName>>,
    #[schemars(extend("null" = true))]
    pub internet: Option<Option<Level>>,
    pub enabled: Option<bool>,
    pub approved: Option<bool>,
    /// The run that wants it.
    #[schemars(skip)]
    pub proposed_run: Option<Option<String>>,
    pub writes: Option<Vec<TileName>>,
    pub on_event: Option<bool>,
    pub max_event_runs: Option<u32>,
    pub tell: Option<Vec<Channel>>,
    pub wants_writes: Option<Vec<TileName>>,
    pub wants_on_event: Option<bool>,
    pub wants_tell: Option<Vec<Channel>>,
    pub arranges: Option<bool>,
    pub tidies: Option<bool>,
}

/// A routine that somebody wants: the first three it needs, and what else is wanted of it.
#[derive(JsonSchema)]
#[schemars(rename = "RoutineInput")]
pub(crate) struct New {
    #[schemars(flatten)]
    pub wanted: Wanted,
    pub title: String,
    pub prompt: String,
    pub schedule: Schedule,
}

/// Who wants something of a routine.
pub(crate) enum Wants {
    Person,
    Agent {
        /// It builds for the person, and may ask them for more.
        builds: bool,
        run: Option<String>,
    },
}

/// What the routines call the run of an app that the person let in.
const OF_AN_APP: &str = "app";

impl Wants {
    pub fn of(caller: &Caller, chat: &Chat, own: &Account<'_>) -> Answer<Self> {
        Ok(match &caller.by {
            By::Session { .. } | By::Local => Self::Person,
            By::App { .. } => Self::Agent { builds: false, run: Some(OF_AN_APP.to_owned()) },
            By::Run(run) => Self::Agent { builds: run.kind == RunKind::Builder, run: Some(run.id.to_string()) },
            // What a builder does by hand comes with the workspace's own token, which names no run.
            By::Workspace { .. } | By::Connector { .. } => {
                let mut going: Vec<_> = chat.underway(own)?.into_iter().filter(|run| run.status == Status::Running).collect();
                going.sort_by_key(|run| run.conversation != Conversation::Builder);
                Self::Agent { builds: true, run: going.into_iter().next().map(|run| run.id) }
            }
        })
    }
}

impl Wanted {
    /// What of it may be, of a routine as it is now: none for one that is to be made.
    pub fn allowed(mut self, by: Wants, now: Option<&Routine>) -> Answer<Self> {
        let has_tile = self.widget.as_ref().map_or_else(|| now.is_some_and(|now| now.does.widget.is_some()), Option::is_some);
        let needs_tile = || (!has_tile).then(|| Refusal::invalid("on_event_needs_widget", "only a routine that keeps a widget current (\"widget\") can be started by that widget"));
        let asks_for_event = self.on_event == Some(true) || self.wants_on_event == Some(true);
        let Wants::Agent { builds, run } = by else {
            if let Some(refusal) = needs_tile().filter(|_| asks_for_event) {
                return Err(refusal);
            }
            if now.is_none() {
                self.approved.get_or_insert(true);
            }
            return Ok(self);
        };

        let needs_person = |what| {
            let message = format!("only the user {what}, in the routines panel; a routine an agent makes or changes waits for that");
            Refusal::forbidden("approval_needs_user", message)
        };
        if self.approved.is_some() {
            return Err(needs_person("allows a routine"));
        }
        if self.arranges.is_some() {
            return Err(Refusal::forbidden("arranges_needs_user", "only the user lets a routine arrange the board, in the routines panel"));
        }
        if self.tidies.is_some() {
            return Err(Refusal::forbidden("tidies_needs_user", "only the user lets a routine go through the assistants' notes, on the board"));
        }
        if self.writes.is_some() {
            return Err(Refusal::forbidden(
                "writes_need_user",
                "only the user lets a routine write a shared widget; ask with \"wantsWrites\" and the user answers in the routines panel",
            ));
        }
        if let Some(refusal) = needs_tile().filter(|_| asks_for_event) {
            return Err(refusal);
        }
        if self.max_event_runs.is_some() {
            return Err(Refusal::forbidden("max_event_runs_need_user", "only the user sets how often a widget may start its routine, in the routines panel"));
        }
        if self.on_event == Some(true) {
            return Err(Refusal::forbidden(
                "on_event_needs_user",
                "only the user lets a widget start its routine; ask with \"wantsOnEvent\": true and the user answers in the routines panel",
            ));
        }
        if self.wants_on_event == Some(true) && !builds {
            return Err(Refusal::forbidden("on_event_needs_builder", "only the builder asks for a widget to start its routine; an assistant's or a routine's run does not"));
        }
        let told = now.map_or(&[][..], |now| &now.may.tell);
        if self.tell.iter().flatten().any(|channel| !told.contains(channel)) {
            return Err(Refusal::forbidden(
                "tell_needs_user",
                "only the user lets a routine tell its result outside the board; ask with \"wantsTell\" and the user answers in the routines panel",
            ));
        }
        if self.wants_tell.as_ref().is_some_and(|wants| !wants.is_empty()) && !builds {
            return Err(Refusal::forbidden(
                "tell_needs_builder",
                "only the builder asks for a routine to tell its result outside the board; an assistant's or a routine's run does not",
            ));
        }
        if self.on_event == Some(false) {
            self.wants_on_event = Some(false);
        }

        let Some(now) = now else {
            self.approved = Some(false);
            self.proposed_run = Some(run);
            return Ok(self);
        };
        // What it asks for comes to what was asked for before.
        self.wants_writes = self.wants_writes.map(|wants| joined(&now.asks.writes, wants));
        self.wants_tell = self.wants_tell.map(|wants| if wants.is_empty() { wants } else { joined(&now.asks.tell, wants) });
        // The person let the tile have a routine run as that was, and it was they who switched it off.
        let ask_again = |this: &mut Self| {
            if now.may.on_event && this.on_event != Some(false) {
                (this.on_event, this.wants_on_event) = (Some(false), Some(builds));
            }
        };
        if self.does_something_else(&now.does) {
            self.approved = Some(false);
            self.proposed_run = Some(run);
            self.writes = Some(Vec::new());
            ask_again(&mut self);
            let telling = self.tell.take().unwrap_or_else(|| now.may.tell.clone());
            if !telling.is_empty() {
                let wants = self.wants_tell.take().unwrap_or_else(|| now.asks.tell.clone());
                self.wants_tell = Some(if builds { joined(&telling, wants) } else { Vec::new() });
            }
            self.tell = Some(Vec::new());
        }
        if self.enabled == Some(true) {
            if !self.approved.unwrap_or(now.approved) {
                return Err(needs_person("switches on a routine it has not allowed yet"));
            }
            if !now.enabled {
                ask_again(&mut self);
            }
        }
        Ok(self)
    }

    /// Whether this is more than a routine does now. Less of the internet is not.
    fn does_something_else(&self, now: &Does) -> bool {
        fn is_other<T: PartialEq>(wanted: &Option<T>, now: &T) -> bool {
            wanted.as_ref().is_some_and(|wanted| wanted != now)
        }
        is_other(&self.title, &now.title)
            || is_other(&self.prompt, &now.prompt)
            || is_other(&self.schedule, &now.schedule)
            || is_other(&self.quiet, &now.quiet)
            || is_other(&self.widget, &now.widget)
            || is_other(&self.internet, &now.internet) && self.internet != Some(Some(Level::Off))
    }

    /// The tiles that it names.
    pub fn tiles(&self) -> impl Iterator<Item = &TileName> {
        self.widget.iter().flatten().chain(self.writes.iter().flatten()).chain(self.wants_writes.iter().flatten())
    }
}

/// What was there, and what comes to it. Each once.
pub(super) fn joined<T: Clone + PartialEq>(before: &[T], more: Vec<T>) -> Vec<T> {
    let mut all = before.to_vec();
    all.extend(more);
    once(all)
}

/// Each once, where it stood first.
fn once<T: PartialEq>(all: Vec<T>) -> Vec<T> {
    let mut each = Vec::with_capacity(all.len());
    for one in all {
        if !each.contains(&one) {
            each.push(one);
        }
    }
    each
}

/// What is read from what somebody sent, or what is wrong with it, and where.
type Read<T> = Result<T, String>;

const TITLE: usize = 60;
const PROMPT: usize = 4000;
const TIMES: usize = 12;
/// The last day that every month has.
const LAST_DAY: i64 = 28;
const TILES: usize = 50;
const OF_ITS_TILE: i64 = 24;

pub(crate) fn read_new(sent: &Value) -> Read<New> {
    let sent = Place::whole(sent)?;
    let (title, prompt, schedule) = (sent.needs("title", title)?, sent.needs("prompt", words)?, sent.needs("schedule", schedule)?);
    Ok(New { wanted: read(&sent)?, title, prompt, schedule })
}

pub(crate) fn read_change(sent: &Value) -> Read<Wanted> {
    read(&Place::whole(sent)?)
}

/// What of a routine an agent can propose to change while that goes on: when it runs, and what it does then. All else is
/// its person's, or needs no yes of theirs.
pub(crate) fn read_proposal(sent: &Value) -> Read<Wanted> {
    const PARTS: [&str; 4] = ["title", "prompt", "schedule", "quiet"];
    let place = Place::whole(sent)?;
    if sent.as_object().is_none_or(|fields| fields.is_empty() || fields.keys().any(|name| !PARTS.contains(&&**name))) {
        return Err(format!("a change of a routine names only {}", PARTS.join(", ")));
    }
    read(&place)
}

pub(super) fn read(sent: &Place<'_>) -> Read<Wanted> {
    Ok(Wanted {
        title: sent.read("title", title)?,
        prompt: sent.read("prompt", words)?,
        schedule: sent.read("schedule", schedule)?,
        enabled: sent.read("enabled", Place::flag)?,
        quiet: sent.read("quiet", Place::flag)?,
        widget: sent.read("widget", |widget| if widget.value.is_null() { Ok(None) } else { tile(widget).map(Some) })?,
        writes: sent.read("writes", tiles)?,
        wants_writes: sent.read("wantsWrites", tiles)?,
        approved: sent.read("approved", Place::flag)?,
        internet: sent.read("internet", internet)?,
        on_event: sent.read("onEvent", Place::flag)?,
        wants_on_event: sent.read("wantsOnEvent", Place::flag)?,
        max_event_runs: sent.read("maxEventRuns", runs_a_day)?,
        tell: sent.read("tell", channels)?,
        wants_tell: sent.read("wantsTell", channels)?,
        arranges: sent.read("arranges", Place::flag)?,
        tidies: sent.read("tidies", Place::flag)?,
        proposed_run: None,
    })
}

/// A value in what was sent, and the way to it.
pub(crate) struct Place<'a> {
    pub at: String,
    pub value: &'a Value,
}

impl<'a> Place<'a> {
    pub fn whole(sent: &'a Value) -> Read<Self> {
        if sent.is_object() { Ok(Self { at: String::new(), value: sent }) } else { Err("the body must be an object".to_owned()) }
    }

    /// A field of it, if it is there.
    pub fn read<T>(&self, name: &str, read: impl FnOnce(&Self) -> Read<T>) -> Read<Option<T>> {
        self.value.get(name).map(|_| self.needs(name, read)).transpose()
    }

    /// A field of it that has to be there. One that is not is taken for null, which is nothing of what is read here.
    pub fn needs<T>(&self, name: &str, read: impl FnOnce(&Self) -> Read<T>) -> Read<T> {
        let at = if self.at.is_empty() { name.to_owned() } else { format!("{}.{name}", self.at) };
        read(&Self { at, value: self.value.get(name).unwrap_or(&Value::Null) })
    }

    pub fn wrong<T>(&self, what: impl std::fmt::Display) -> Read<T> {
        Err(format!("{}: {what}", self.at))
    }

    pub fn text(&self, what: &str) -> Read<&'a str> {
        self.value.as_str().map_or_else(|| self.wrong(what), Ok)
    }

    fn flag(&self) -> Read<bool> {
        self.value.as_bool().map_or_else(|| self.wrong(format_args!("{} must be true or false", self.at)), Ok)
    }

    fn whole_number(&self, name: &str) -> Read<i64> {
        if !self.value.is_number() {
            return self.wrong(format_args!("{name} must be a number"));
        }
        json::whole(self.value).map_or_else(|| self.wrong(format_args!("{name} must be a whole number")), Ok)
    }

    fn list<T>(&self, what: &str, each: impl Fn(&Self) -> Read<T>) -> Read<Vec<T>> {
        let Some(list) = self.value.as_array() else { return self.wrong(what) };
        list.iter().enumerate().map(|(at, value)| each(&Self { at: format!("{}.{at}", self.at), value })).collect()
    }
}

fn title(sent: &Place<'_>) -> Read<String> {
    let title = trim(sent.text("title is required")?);
    if title.is_empty() {
        sent.wrong("title must not be empty")
    } else if code_points(title) > TITLE {
        sent.wrong(format_args!("title may have at most {TITLE} characters"))
    } else if title.contains(|c: char| c.is_ascii_control()) {
        sent.wrong("title may not contain control characters")
    } else {
        Ok(title.to_owned())
    }
}

fn words(sent: &Place<'_>) -> Read<String> {
    let prompt = trim(sent.text("prompt is required")?);
    if prompt.is_empty() {
        sent.wrong("prompt must not be empty")
    } else if code_points(prompt) > PROMPT {
        sent.wrong("prompt may have at most 4,000 characters")
    } else if prompt.contains(|c: char| c.is_ascii_control() && !matches!(c, '\t' | '\n' | '\r')) {
        sent.wrong("prompt may not contain control characters")
    } else {
        Ok(prompt.to_owned())
    }
}

fn schedule(sent: &Place<'_>) -> Read<Schedule> {
    match sent.value.get("kind").and_then(Value::as_str) {
        Some("every") => {
            let minutes = |sent: &Place<'_>| match sent.whole_number("minutes")? {
                ..15 => sent.wrong("minutes must be at least 15"),
                minutes @ 15..=10_080 => Ok(minutes as u32),
                _ => sent.wrong("minutes may be at most 10080 (a week)"),
            };
            Ok(Schedule::Every { minutes: sent.needs("minutes", minutes)? })
        }
        Some("daily") => {
            let mut times = sent.needs("times", |sent| match sent.list("times must be a list of HH:MM", time)? {
                times if times.is_empty() => sent.wrong("times must name at least one time"),
                times if times.len() > TIMES => sent.wrong(format_args!("times may name at most {TIMES} times")),
                times => Ok(times),
            })?;
            times.sort_unstable();
            times.dedup();
            let days = sent.read("days", |sent| {
                let known = |sent: &Place<'_>| sent.value.as_str().and_then(Weekday::named).map_or_else(|| sent.wrong("days are sun, mon, tue, wed, thu, fri, sat"), Ok);
                match sent.list("days must be a list", known)? {
                    days if days.is_empty() => sent.wrong("days must name at least one day; leave it out for every day"),
                    days if days.len() > 7 => sent.wrong("a week has 7 days"),
                    days => Ok(Weekday::ALL.into_iter().filter(|day| days.contains(day)).collect()),
                }
            })?;
            Ok(Schedule::Daily { times, days })
        }
        Some("monthly") => {
            let day = |sent: &Place<'_>| match sent.whole_number("day")? {
                ..1 => sent.wrong("day is a day of the month, from 1"),
                day @ 1..=LAST_DAY => Ok(day as i8),
                _ => sent.wrong(format_args!("day may be at most {LAST_DAY}, which every month has")),
            };
            Ok(Schedule::Monthly { day: sent.needs("day", day)?, time: sent.needs("time", time)? })
        }
        _ => sent.wrong(
            "schedule is { \"kind\": \"every\", \"minutes\" }, { \"kind\": \"daily\", \"times\": [\"HH:MM\", ...], \"days\" } or { \"kind\": \"monthly\", \"day\", \"time\": \"HH:MM\" }",
        ),
    }
}

fn time(sent: &Place<'_>) -> Read<At> {
    At::read(sent.text("a time is HH:MM")?).map_or_else(|| sent.wrong("a time is HH:MM, from 00:00 to 23:59"), Ok)
}

/// A tile of the person's own, by its name.
pub(crate) fn tile(sent: &Place<'_>) -> Read<TileName> {
    TileName::try_from(sent.text("a widget name")?).or_else(|_| sent.wrong("must be a widget name of yours"))
}

fn tiles(sent: &Place<'_>) -> Read<Vec<TileName>> {
    match sent.list("must be a list of widget names", tile)? {
        tiles if tiles.len() > TILES => sent.wrong(format_args!("at most {TILES} widgets")),
        tiles => Ok(once(tiles)),
    }
}

fn internet(sent: &Place<'_>) -> Read<Option<Level>> {
    if sent.value.is_null() {
        return Ok(None);
    }
    let level = sent.value.as_str().and_then(|level| level.parse().ok());
    level.map_or_else(|| sent.wrong("internet is \"off\", \"search\", \"sites\" or \"open\", or null for your level for routines"), |level| Ok(Some(level)))
}

fn runs_a_day(sent: &Place<'_>) -> Read<u32> {
    match sent.whole_number("maxEventRuns")? {
        ..1 => sent.wrong("maxEventRuns must be at least 1; switch onEvent off instead"),
        runs @ 1..=OF_ITS_TILE => Ok(runs as u32),
        _ => sent.wrong(format_args!("maxEventRuns may be at most {OF_ITS_TILE}")),
    }
}

/// Each once, in the order in which they are always named.
fn channels(sent: &Place<'_>) -> Read<Vec<Channel>> {
    let known = |sent: &Place<'_>| match Channel::ALL.into_iter().find(|channel| sent.value == channel.as_str()) {
        Some(channel) => Ok(channel),
        None => sent.wrong("a channel is \"telegram\", \"mail\" or \"device\""),
    };
    let mut channels = sent.list("must be a list of channels", known)?;
    channels.sort_unstable();
    channels.dedup();
    Ok(channels)
}

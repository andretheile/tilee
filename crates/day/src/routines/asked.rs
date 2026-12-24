//! A tile's script has the tile's routine run: when there is something new, say, instead of at a time of the day.
//!
//! The person lets it. What a script asks for goes behind what they scheduled, once for each thing, so often a day and no
//! closer together than here. A script learns that nothing began and when to ask again, never a title, nor what the person
//! chose or whether there is a routine at all.

use std::time::Duration;

use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_kit::{Account, Answer, Own, Record, Refusal, Time};
use tilee_rules::clock::days_after;
use tilee_rules::names::TileName;
use tilee_rules::text::{code_points, hides_something, quotable, trim};

use super::routine::{Cause, Routine};
use super::turns::{Around, NotNow, runs_of_day, today};
use super::wanted::{Place, tile};
use super::{A_DAY, Routines};

/// Those of the account's runs of a day that scripts may have.
const FOR_SCRIPTS: usize = A_DAY / 2;
/// Between the end of one and the next.
const GAP: Duration = Duration::from_secs(10 * 60);
/// For how long a thing that a run was for is known.
const KNOWN: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// When to ask again while a run is in the way, and while none can begin.
const SOON: Duration = Duration::from_secs(60);
const LATER: Duration = Duration::from_secs(5 * 60);

const KEY: usize = 80;
const NOTE: usize = 200;

/// What a script wants. The workspace says whose it is, as it knows which one runs.
pub(crate) struct Ask {
    pub widget: TileName,
    pub by: Script,
    /// The thing that it is about, which gets one run.
    key: Option<String>,
    /// What the script says to it, on one line.
    pub note: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Script {
    Refresh,
    Job,
}

/// A run that a script had. It is kept for as long as its thing is known.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OfScript {
    run: String,
    routine: String,
    at: Time,
    /// The person's day that it counts for.
    day: jiff::civil::Date,
    by: Script,
    key: Option<String>,
    ended_at: Option<Time>,
}

impl Record for OfScript {
    const KIND: &'static str = "asked-run";

    fn id(&self) -> &str {
        &self.run
    }
}

impl From<Script> for Cause {
    fn from(script: Script) -> Self {
        match script {
            Script::Refresh => Self::Refresh,
            Script::Job => Self::Job,
        }
    }
}

/// Whether a script had this run.
pub(crate) fn is_asked(own: &Account<'_>, run: &str) -> Answer<bool> {
    Ok(own.get::<OfScript>(run)?.is_some())
}

/// The runs that scripts had on this day, by the ids of their routines.
pub(crate) fn asked_on(own: &Account<'_>, day: jiff::civil::Date) -> Answer<Vec<String>> {
    Ok(own.all::<OfScript>()?.into_iter().filter(|asked| asked.day == day).map(|asked| asked.routine).collect())
}

/// The routine is gone, and what it was asked for with it.
pub(crate) fn forget(own: &Own<'_>, routine: &str) -> Answer<()> {
    for asked in own.all::<OfScript>()?.into_iter().filter(|asked| asked.routine == routine) {
        own.delete::<OfScript>(&asked.run)?;
    }
    Ok(())
}

/// A run is over. One that a script had and that never went gives back all that it took. Whether it was such a one.
pub(crate) fn is_over(own: &Own<'_>, run: &str, had_gone: bool) -> Answer<bool> {
    let Some(asked) = own.get::<OfScript>(run)? else { return Ok(false) };
    if had_gone {
        own.put(&OfScript { ended_at: Some(own.now()), ..asked })?;
        return Ok(false);
    }
    own.delete::<OfScript>(run)?;
    super::turns::gives_back(own, asked.day)?;
    Ok(true)
}

/// What came of what a script wants.
pub(crate) enum Asked {
    Begun {
        run: String,
        /// How many it had today, of how many that it may have.
        today: usize,
        most: usize,
    },
    /// Its thing had one before.
    Before { run: String, at: Time },
}

impl Routines {
    pub(crate) fn asked(&self, own: &Own<'_>, ask: Ask, around: &Around) -> Answer<Asked> {
        let now = own.now();
        let routine = own.all::<Routine>()?.into_iter().find(|routine| routine.does.widget.as_ref() == Some(&ask.widget));
        let Some(routine) = routine.filter(Routine::runs_for_its_tile) else {
            let message = format!("this widget's routine is not one that its script may start (the user decides that in the routines panel); {NOTHING}");
            return Err(Refusal::forbidden("not_allowed", message));
        };

        let mut before = own.all::<OfScript>()?;
        for old in before.extract_if(.., |asked| asked.at < now - KNOWN) {
            own.delete::<OfScript>(&old.run)?;
        }
        if let Some(had) = before.iter().find(|asked| ask.key.is_some() && asked.routine == routine.id && asked.key == ask.key) {
            return Ok(Asked::Before { run: had.run.clone(), at: had.at });
        }
        let is_busy = || not_yet(StatusCode::CONFLICT, "routine_running", "a routine run is going or waits, or a routine waits for its turn", now + SOON);
        if self.is_running(own, None)? || own.all::<Routine>()?.iter().any(|routine| routine.waiting_since().is_some()) {
            return Err(is_busy());
        }
        let today = today(now, &around.zone);
        let tomorrow = Time(around.zone.midnight(days_after(today, 1)));
        if let Some(limit) = Limit::in_the_way(own, &before, &routine, today, tomorrow)? {
            return Err(limit.into());
        }

        let (id, most) = (routine.id.clone(), routine.asked_most());
        let (by, key) = (ask.by, ask.key.clone());
        match self.begins(own, routine, by.into(), Some(ask), around)? {
            Ok(run) => {
                own.put(&OfScript { run: run.id.clone(), routine: id.clone(), at: now, day: today, by, key, ended_at: None })?;
                self.tell(own);
                let today = asked_on(own, today)?.iter().filter(|routine| **routine == id).count();
                Ok(Asked::Begun { run: run.id, today, most })
            }
            Err(NotNow::Busy) => Err(is_busy()),
            Err(NotNow::Limit) => Err(Limit { of: Of::Day, opens: tomorrow }.into()),
            // What is wrong with the workspace or its agent is none of the script's business.
            Err(NotNow::Offline | NotNow::NoAgent(_)) => Err(not_yet(StatusCode::CONFLICT, "not_now", "no routine can start in this workspace now", now + LATER)),
        }
    }
}

struct Limit {
    of: Of,
    opens: Time,
}

/// What a limit counts.
enum Of {
    /// All runs of routines in a day.
    Day,
    /// Those that scripts have.
    Scripts,
    /// Those that this routine's tile has.
    Tile,
    Gap,
}

impl Limit {
    /// Nothing begins before the last of them opens.
    fn in_the_way(own: &Account<'_>, before: &[OfScript], routine: &Routine, today: jiff::civil::Date, tomorrow: Time) -> Answer<Option<Self>> {
        let of_today = || before.iter().filter(|asked| asked.day == today);
        let its = |asked: &&OfScript| asked.routine == routine.id;
        let last = before.iter().rfind(its).map(|last| last.ended_at.unwrap_or(last.at) + GAP);
        let limits = [
            (runs_of_day(own, today)? >= A_DAY).then_some((Of::Day, tomorrow)),
            (of_today().count() >= FOR_SCRIPTS).then_some((Of::Scripts, tomorrow)),
            (of_today().filter(its).count() >= routine.asked_most()).then_some((Of::Tile, tomorrow)),
            last.filter(|opens| own.now() < *opens).map(|opens| (Of::Gap, opens)),
        ];
        Ok(limits.into_iter().flatten().map(|(of, opens)| Self { of, opens }).reduce(|first, next| if next.opens > first.opens { next } else { first }))
    }
}

impl From<Limit> for Refusal {
    fn from(Limit { of, opens }: Limit) -> Self {
        let (limit, message) = match of {
            Of::Day => ("daily_limit", format!("{A_DAY} routine runs today already, the account's limit for a day")),
            Of::Scripts => ("daily_event_limit", format!("{FOR_SCRIPTS} runs that widgets asked for today already, half of the account's limit for a day")),
            Of::Tile => ("max_event_runs", "this widget's routine ran as many times today as its widget may start it (maxEventRuns, which the user sets)".to_owned()),
            Of::Gap => ("event_gap", format!("this widget's routine ran at its widget's request less than {} minutes ago", GAP.as_secs() / 60)),
        };
        not_yet(StatusCode::TOO_MANY_REQUESTS, "event_limit", &message, opens).with("limit", limit)
    }
}

const NOTHING: &str = "nothing was started or queued";

fn not_yet(status: StatusCode, code: &str, message: &str, opens: Time) -> Refusal {
    Refusal::new(status, code, format!("{message}; {NOTHING}; ask again from {opens}")).with("opensAt", opens)
}

impl Ask {
    /// A key is never changed, as two would become one. A note is somebody else's text and becomes one line.
    pub fn read(sent: &Value) -> Result<Self, String> {
        if let Some(other) = sent.as_object().and_then(|sent| sent.keys().find(|name| !["widget", "by", "key", "note"].contains(&name.as_str()))) {
            return Err(format!("{other:?} is no field of this"));
        }
        let sent = Place::whole(sent)?;
        let by = |sent: &Place<'_>| match sent.text("by is \"refresh\" or \"job\"")? {
            "refresh" => Ok(Script::Refresh),
            "job" => Ok(Script::Job),
            _ => sent.wrong("by is \"refresh\" or \"job\""),
        };
        let key = |sent: &Place<'_>| {
            let key = trim(sent.text("key must be text")?);
            if key.is_empty() {
                sent.wrong("key must not be empty; leave it out for none")
            } else if code_points(key) > KEY {
                sent.wrong(format_args!("key may have at most {KEY} characters"))
            } else if hides_something(key) {
                sent.wrong("key may not contain control, format or invisible characters")
            } else {
                Ok(key.to_owned())
            }
        };
        let note = |sent: &Place<'_>| {
            let note = quotable(sent.text("note must be text")?);
            if code_points(&note) > NOTE { sent.wrong(format_args!("note is one line of at most {NOTE} characters")) } else { Ok(note) }
        };
        Ok(Self { widget: sent.needs("widget", tile)?, by: sent.needs("by", by)?, key: sent.read("key", key)?, note: sent.read("note", note)?.filter(|note| !note.is_empty()) })
    }
}

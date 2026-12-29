//! How long each agent stays signed in, and whether it is paused, as the person chose at the page.
//!
//! The hub says it, and the runner keeps it in `~/.board/agent-access.json` and goes by its own clock, also while the hub is
//! away. What can go wrong with that:
//!
//! - The clock of the machine can be set. So a time to stay signed in is up when that clock says so, or when as much time has
//!   passed as there was left when the runner heard of it. A pause is over only when both say so.
//! - There is no record at the first start of a workspace. Then nothing of the agents is known until the hub has said it: they
//!   do not run, and nobody is signed out for it, however long the hub is away.
//! - A record that cannot be read did hold something. When the hub has not said it again within two minutes, the time of its
//!   agents counts as up, so that a limit which was lost keeps nobody signed in.
//! - A choice of hours without an end means that nothing is counted now. The time begins with a sign-in, which the runner
//!   and the hub each may see first. The hub's end takes the place of the runner's.
//! - A sign-in may be done just before an end. The hub counts anew from it, so the runner waits for its word a while.

use std::collections::BTreeMap;
use std::io;
use std::path::PathBuf;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_clock::{Clock, Time};
use tilee_log::Log;
use tilee_rules::agents::{Agent, StaySignedIn};
use tilee_rules::said::Sentence;
use tokio::time::Instant;

use crate::own_file::{OwnFile, VersionOne};
use crate::said::say;

/// So long the hub has after a start to say what the record has lost.
const LOST: Duration = Duration::from_secs(2 * 60);
/// A sign-in that is done so shortly before the end is not ended by it…
const JUST_BEFORE: i64 = 30_000;
/// …until the hub had so long to say the new one.
const NEW_TIME: Duration = Duration::from_secs(5 * 60);
/// After this a sign-out that did not work is tried again.
const AGAIN: Duration = Duration::from_secs(10 * 60);
const HOUR: i64 = 60 * 60_000;

pub struct Times {
    agents: BTreeMap<Agent, Access>,
    file: OwnFile<Kept>,
    /// What the file has.
    kept: BTreeMap<String, Value>,
    opened: Instant,
    clock: Clock,
    log: Log,
}

/// What the hub says of one agent.
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    stay_signed_in: StaySignedIn,
    // They have to be there, and may be null.
    #[serde(deserialize_with = "Option::deserialize")]
    signed_in_until: Option<Time>,
    paused: bool,
    #[serde(deserialize_with = "Option::deserialize")]
    paused_until: Option<Time>,
}

#[derive(Default)]
struct Access {
    /// Nothing until the hub or the record has said something.
    told: Option<Told>,
    /// The record said something that cannot be read.
    is_lost: bool,
    /// When a sign-in was done just before the end.
    new_login: Option<Instant>,
    /// When its login was gone the last time.
    signed_out: Option<Instant>,
    stuck: Option<Stuck>,
}

/// A login that is still there though its time is up.
struct Stuck {
    why: Sentence,
    /// When its sign-out is tried again, if that can help.
    again: Option<Instant>,
}

#[derive(Default)]
struct Told {
    /// Nothing for one whose choice was lost, and whose time was up for that.
    stay: Option<StaySignedIn>,
    /// Without one there is no limit, or nothing is counted now.
    until: Option<End>,
    /// The runner began to count, and the hub has not said its end yet.
    is_own: bool,
    paused: bool,
    paused_until: Option<End>,
    /// The end for which it was signed out. It does not run until a new time begins.
    signed_out_for: Option<Time>,
}

/// A moment to come, and when the runner heard of it.
#[derive(Clone, Copy)]
struct End {
    at: Time,
    heard: Now,
}

/// One moment by both clocks.
#[derive(Clone, Copy)]
struct Now {
    machine: Time,
    /// This one cannot be set.
    steady: Instant,
}

impl End {
    /// How many milliseconds are left by each clock.
    fn left(self, now: Now) -> [i64; 2] {
        let passed = now.steady.duration_since(self.heard.steady).as_millis().try_into().unwrap_or(i64::MAX);
        [self.at.0 - now.machine.0, (self.at.0 - self.heard.machine.0).saturating_sub(passed)]
    }

    /// Until one of them says that it is there.
    fn soonest(self, now: Now) -> i64 {
        let [one, other] = self.left(now);
        one.min(other)
    }

    /// Until both do.
    fn latest(self, now: Now) -> i64 {
        let [one, other] = self.left(now);
        one.max(other)
    }
}

/// The record.
#[derive(Default, Serialize, Deserialize)]
struct Kept {
    version: VersionOne,
    /// Each is read by itself.
    agents: BTreeMap<String, Value>,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum Entry {
    Unknown {
        unknown: Why,
    },
    #[serde(rename_all = "camelCase")]
    Told {
        // An entry without them says nothing.
        #[serde(deserialize_with = "Option::deserialize")]
        stay_signed_in: Option<StaySignedIn>,
        #[serde(deserialize_with = "Option::deserialize")]
        signed_in_until: Option<Time>,
        #[serde(default)]
        end_by_runner: bool,
        paused: bool,
        paused_until: Option<Time>,
        signed_out_for: Option<Time>,
    },
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Why {
    NoRecord,
    Unreadable,
}

impl Told {
    /// The end that keeps it from running: one that has passed, or the one for which it was signed out.
    fn ended(&self, now: Now) -> Option<Time> {
        match self.until {
            Some(end) => (end.soonest(now) <= 0).then_some(end.at),
            None => self.signed_out_for.filter(|_| self.is_counted()),
        }
    }

    fn is_counted(&self) -> bool {
        self.stay.is_some_and(|stay| stay.hours().is_some())
    }

    fn is_paused(&self, now: Now) -> bool {
        self.paused && self.paused_until.is_none_or(|until| until.latest(now) > 0)
    }
}

impl Times {
    pub fn open(file: PathBuf, clock: Clock, log: Log) -> io::Result<Self> {
        let (file, kept) = OwnFile::<Kept>::open(file, &log)?;
        let now = Now { machine: clock.now(), steady: Instant::now() };
        let is_there = !matches!(kept, Ok(None));
        let kept = kept.ok().flatten().unwrap_or_default().agents;
        let agents = Agent::ALL.into_iter().map(|agent| {
            // The runner writes an entry for each. One that is missing is lost too.
            let entry = kept.get(agent.as_str()).and_then(|entry| Entry::deserialize(entry).ok());
            let access = match entry {
                Some(Entry::Unknown { unknown }) => Access { is_lost: unknown == Why::Unreadable, ..Access::default() },
                Some(Entry::Told { stay_signed_in, signed_in_until, end_by_runner, paused, paused_until, signed_out_for }) => {
                    let end = |at: Option<Time>| at.map(|at| End { at, heard: now });
                    let told = Told { stay: stay_signed_in, until: end(signed_in_until), is_own: end_by_runner, paused, paused_until: end(paused_until), signed_out_for };
                    Access { told: Some(told), ..Access::default() }
                }
                // There is no sign-in to end where one of the server's own is not in the record of an earlier runner.
                None => Access { is_lost: is_there && agent.has_sign_in(), ..Access::default() },
            };
            (agent, access)
        });
        let agents: BTreeMap<_, _> = agents.collect();
        for (agent, _) in agents.iter().filter(|(_, access)| access.is_lost) {
            log.warn("access.unreadable", &[("agent", agent), ("until", &"the hub says it, or 2 minutes, and then it is signed out")]);
        }
        Ok(Self { agents, file, kept, opened: now.steady, clock, log })
    }

    fn now(&self) -> Now {
        Now { machine: self.clock.now(), steady: Instant::now() }
    }

    /// Writes what has changed. Where that fails it still counts for as long as the runner runs.
    fn keep(&mut self) {
        let entries = self.agents.iter().map(|(agent, access)| {
            let at = |end: Option<End>| end.map(|end| end.at);
            let entry = match &access.told {
                None => Entry::Unknown { unknown: if access.is_lost { Why::Unreadable } else { Why::NoRecord } },
                Some(Told { stay, until, is_own, paused, paused_until, signed_out_for }) => Entry::Told {
                    stay_signed_in: *stay,
                    signed_in_until: at(*until),
                    end_by_runner: *is_own,
                    paused: *paused,
                    paused_until: at(*paused_until),
                    signed_out_for: *signed_out_for,
                },
            };
            (agent.to_string(), serde_json::to_value(entry).unwrap_or_default())
        });
        let agents: BTreeMap<_, _> = entries.collect();
        if agents == self.kept {
            return;
        }
        self.kept.clone_from(&agents);
        if let Err(error) = self.file.write(&Kept { version: VersionOne, agents }) {
            self.log.error("access.not-kept", &[("error", &error)]);
        }
    }

    /// What the hub says of them. One that it says nothing of, or nothing that can be read, stays as it was.
    pub fn told(&mut self, choices: &BTreeMap<String, Value>) {
        let now = self.now();
        for (&agent, access) in &mut self.agents {
            match choices.get(agent.as_str()).map(Choice::deserialize) {
                Some(Ok(choice)) => access.take(choice, now),
                Some(Err(error)) => self.log.warn("access.not-understood", &[("agent", &agent), ("error", &error)]),
                // An earlier hub knows none of its own.
                None if !agent.has_sign_in() => {}
                None => self.log.warn("access.not-understood", &[("agent", &agent), ("error", &"the hub says nothing of it")]),
            }
        }
        self.keep();
    }

    /// Whose time is up, for its login to go. Without any, how long it is at most until somebody's is, or a pause ends: that
    /// is to be looked at again then, and sooner too, as the machine's clock may be set.
    pub fn due(&mut self) -> (Vec<Agent>, Option<Duration>) {
        let now = self.now();
        let (mut due, mut next) = (Vec::new(), None::<Duration>);
        let mut wait = |left: Duration| next = Some(next.map_or(left, |next| next.min(left)));
        let ms = |left: i64| Duration::from_millis(left.try_into().unwrap_or_default());
        for (&agent, access) in &mut self.agents {
            if access.told.is_none() && access.is_lost {
                let left = (self.opened + LOST).saturating_duration_since(now.steady);
                if !left.is_zero() {
                    wait(left);
                    continue;
                }
                self.log.error("access.lost", &[("agent", &agent), ("reason", &"its record cannot be read, and the hub did not say it")]);
                access.told = Some(Told { until: Some(End { at: now.machine, heard: now }), ..Told::default() });
            }
            let Some(told) = &mut access.told else { continue };
            if let Some(until) = told.paused_until.filter(|_| told.paused) {
                match until.latest(now) {
                    left @ 1.. => wait(ms(left)),
                    _ => {
                        (told.paused, told.paused_until) = (false, None);
                        self.log.info("access.pause-ended", &[("agent", &agent)]);
                    }
                }
            }
            let Some(end) = told.until.filter(|end| told.signed_out_for != Some(end.at)) else { continue };
            if let left @ 1.. = end.soonest(now) {
                wait(ms(left));
                continue;
            }
            let later = access.new_login.map(|since| since + NEW_TIME).or(access.stuck.as_ref().and_then(|stuck| stuck.again));
            let is_for_good = access.new_login.is_none() && access.stuck.as_ref().is_some_and(|stuck| stuck.again.is_none());
            match later.map(|later| later.saturating_duration_since(now.steady)) {
                Some(left) if !left.is_zero() => wait(left),
                _ if is_for_good => {}
                _ => {
                    access.new_login = None;
                    self.log.warn("access.time-up", &[("agent", &agent), ("until", &end.at)]);
                    due.push(agent);
                }
            }
        }
        self.keep();
        (due, next)
    }

    /// Its login is gone, by whoever's sign-out.
    pub fn signed_out(&mut self, agent: Agent) {
        let now = self.now();
        let Some(access) = self.agents.get_mut(&agent) else { return };
        access.is_signed_out(now);
        self.log.info("access.signed-out", &[("agent", &agent)]);
        self.keep();
    }

    /// Its time is up, and its login is still there.
    pub fn is_stuck(&mut self, agent: Agent, why: Sentence, can_be_tried_again: bool) {
        let again = can_be_tried_again.then(|| Instant::now() + AGAIN);
        self.log.error("access.not-signed-out", &[("agent", &agent), ("reason", &why.text), ("again", &again.is_some())]);
        if let Some(access) = self.agents.get_mut(&agent) {
            access.stuck = Some(Stuck { why, again });
        }
    }

    /// Somebody has signed in to it at the page. The hub says until when that is.
    pub fn new_login(&mut self, agent: Agent) {
        let now = self.now();
        let Some(access) = self.agents.get_mut(&agent) else { return };
        let end = access.told.as_ref().and_then(|told| told.until.filter(|end| told.signed_out_for != Some(end.at)));
        if end.is_some_and(|end| end.soonest(now) <= JUST_BEFORE) {
            access.new_login.get_or_insert(now.steady);
            access.stuck = None;
        }
    }

    /// Its CLI was asked at a moment whether it is signed in, and said this.
    pub fn seen(&mut self, agent: Agent, is_signed_in: bool, asked: Instant) {
        let now = self.now();
        let Some(access) = self.agents.get_mut(&agent) else { return };
        let is_new = access.signed_out.is_none_or(|gone| asked > gone);
        let Some(told) = access.told.as_mut().filter(|_| is_new) else { return };
        if !is_signed_in {
            // Somebody did it at a terminal.
            if access.stuck.is_some() {
                access.is_signed_out(now);
            }
        } else if let Some(hours) = told.stay.and_then(StaySignedIn::hours).filter(|_| told.until.is_none()) {
            let end = Time(now.machine.0 + HOUR * i64::from(hours));
            (told.until, told.is_own, told.signed_out_for) = (Some(End { at: end, heard: now }), true, None);
            self.log.info("access.time-started", &[("agent", &agent), ("until", &end)]);
        }
        self.keep();
    }

    /// Whether it may be asked for something now.
    pub fn may_run(&self, agent: Agent) -> bool {
        self.refuses(agent).is_none()
    }

    /// Why it may not.
    pub fn refuses(&self, agent: Agent) -> Option<NotNow> {
        let now = self.now();
        let access = self.agents.get(&agent)?;
        let Some(told) = &access.told else { return Some(NotNow::NotKnown { is_lost: access.is_lost }) };
        let paused = || told.is_paused(now).then(|| NotNow::Paused(told.paused_until.map(|until| until.at)));
        told.ended(now).map(NotNow::Ended).or_else(paused)
    }

    /// Why its login is still there though its time is up.
    pub fn stuck(&self, agent: Agent) -> Option<&Sentence> {
        self.agents.get(&agent)?.stuck.as_ref().map(|stuck| &stuck.why)
    }
}

/// Why an agent does not run now.
pub enum NotNow {
    /// The hub has not said yet how long it may stay signed in, and the record says nothing, or cannot be read.
    NotKnown {
        is_lost: bool,
    },
    Ended(Time),
    /// Until then, or until the person goes on with it.
    Paused(Option<Time>),
}

impl NotNow {
    pub fn sentence(self, agent: Agent) -> Sentence {
        let agent = agent.label();
        match self {
            Self::NotKnown { is_lost: false } => say!("access.not_known_yet", agent = agent),
            Self::NotKnown { is_lost: true } => say!("access.not_known", agent = agent),
            Self::Ended(at) => say!("access.ended", agent = agent, at = at.to_string()),
            Self::Paused(Some(until)) => say!("access.paused_until", agent = agent, until = until.to_string()),
            Self::Paused(None) => say!("access.paused_resume", agent = agent),
        }
    }
}

impl Access {
    /// Takes over what the hub says.
    fn take(&mut self, choice: Choice, now: Now) {
        let told = self.told.get_or_insert_default();
        told.stay = Some(choice.stay_signed_in);
        let before = told.until;
        let is_open = |end: End| if end.soonest(now) > 0 { told.is_own } else { told.signed_out_for != Some(end.at) };
        // The hub counts nothing. It has not heard of the sign-in that the runner counts from, or of an end that has passed
        // and is still to be carried out.
        let kept = before.filter(|end| choice.signed_in_until.is_none() && told.is_counted() && is_open(*end));
        if kept.is_none() && choice.signed_in_until != before.map(|end| end.at) {
            // Of the same end the moment counts at which the runner heard of it first.
            (told.until, told.is_own) = (choice.signed_in_until.map(|at| End { at, heard: now }), false);
            self.stuck = None;
            self.new_login = None;
        }
        if !told.is_counted() || told.until.is_some_and(|end| told.signed_out_for != Some(end.at)) {
            told.signed_out_for = None;
        }
        if told.until.is_none_or(|end| end.soonest(now) > 0) {
            self.new_login = None;
        }
        if (choice.paused, choice.paused_until) != (told.paused, told.paused_until.map(|until| until.at)) {
            (told.paused, told.paused_until) = (choice.paused, choice.paused_until.map(|at| End { at, heard: now }));
        }
    }

    fn is_signed_out(&mut self, now: Now) {
        (self.stuck, self.signed_out) = (None, Some(now.steady));
        let Some(told) = &mut self.told else { return };
        if let Some(end) = told.until.filter(|end| end.soonest(now) <= 0) {
            told.signed_out_for = Some(end.at);
        }
        // No end is left for the next sign-in. Only where the choice was lost does it stay, as nothing else says that the time
        // is up.
        if told.stay.is_some() {
            (told.until, told.is_own, self.new_login) = (None, false, None);
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tempfile::TempDir;

    use super::*;

    const MINUTE: i64 = 60_000;

    /// The times of a workspace whose hub speaks of Claude alone, with a clock that the test sets.
    struct Desk {
        folder: TempDir,
        clock: Clock,
        times: Times,
    }

    impl Desk {
        fn new() -> Self {
            Self::with(None)
        }

        fn with(record: Option<&str>) -> Self {
            let folder = tempfile::tempdir().unwrap();
            if let Some(record) = record {
                std::fs::write(folder.path().join("access.json"), record).unwrap();
            }
            let clock = Clock::new();
            clock.set(Some("2026-12-25T08:00:00.000Z".parse().unwrap()));
            let times = Self::open(&folder, &clock);
            Self { folder, clock, times }
        }

        fn open(folder: &TempDir, clock: &Clock) -> Times {
            Times::open(folder.path().join("access.json"), clock.clone(), Log::new(Box::new(drop))).unwrap()
        }

        fn starts_anew(&mut self) {
            self.times = Self::open(&self.folder, &self.clock);
        }

        fn at(&self, minutes: i64) -> Value {
            json!(Time(self.clock.now().0 + minutes * MINUTE))
        }

        fn hub_says(&mut self, stay: Value, until: Value) {
            self.times.told(&BTreeMap::from([("claude".into(), json!({ "staySignedIn": stay, "signedInUntil": until, "paused": false, "pausedUntil": null }))]));
        }

        fn hub_pauses(&mut self, until: Value) {
            self.times.told(&BTreeMap::from([("claude".into(), json!({ "staySignedIn": "always", "signedInUntil": null, "paused": true, "pausedUntil": until }))]));
        }

        /// Time passes, by both clocks.
        async fn pass(&self, minutes: i64) {
            self.clock.move_by(minutes * MINUTE);
            self.pass_unseen(minutes).await;
        }

        /// The same while the machine's clock stands.
        async fn pass_unseen(&self, minutes: i64) {
            tokio::time::advance(Duration::from_secs(minutes as u64 * 60)).await;
        }

        fn is_due(&mut self) -> bool {
            self.times.due().0.contains(&Agent::Claude)
        }

        fn may_run(&self) -> bool {
            self.times.may_run(Agent::Claude)
        }

        fn sees(&mut self, is_signed_in: bool) {
            self.times.seen(Agent::Claude, is_signed_in, Instant::now());
        }

        fn kept(&self) -> Value {
            serde_json::from_slice::<Value>(&std::fs::read(self.folder.path().join("access.json")).unwrap()).unwrap()["agents"]["claude"].clone()
        }
    }

    #[tokio::test(start_paused = true)]
    async fn nothing_is_known_and_nobody_signed_out_until_the_hub_has_spoken() {
        let mut desk = Desk::new();
        desk.sees(true);
        assert!(!desk.may_run());
        desk.pass(24 * 60).await;
        assert_eq!(desk.times.due(), (Vec::new(), None));
        assert_eq!(desk.kept(), json!({ "unknown": "no-record" }));
        desk.starts_anew();
        assert_eq!((desk.may_run(), desk.times.due()), (false, (Vec::new(), None)));
        desk.hub_says(json!("always"), json!(null));
        assert!(desk.may_run() && !desk.times.may_run(Agent::Codex));
        let always = json!({ "staySignedIn": "always", "signedInUntil": null, "endByRunner": false, "paused": false, "pausedUntil": null, "signedOutFor": null });
        assert_eq!(desk.kept(), always);
        desk.starts_anew();
        assert!(desk.may_run());
    }

    #[tokio::test(start_paused = true)]
    async fn a_time_is_up_by_whichever_clock_says_so_first() {
        let mut desk = Desk::new();
        desk.hub_says(json!(1), desk.at(60));
        assert_eq!(desk.times.due(), (Vec::new(), Some(Duration::from_secs(60 * 60))));
        desk.clock.move_by(61 * MINUTE);
        assert!(!desk.may_run() && desk.is_due());
        desk.clock.move_by(-61 * MINUTE);
        assert!(desk.may_run() && !desk.is_due());
        desk.pass_unseen(60).await;
        assert!(!desk.may_run() && desk.is_due());

        // The end is over with the sign-out, and no run begins before a new time does.
        desk.times.signed_out(Agent::Claude);
        assert!(!desk.may_run() && !desk.is_due());
        assert_eq!((&desk.kept()["signedInUntil"], &desk.kept()["signedOutFor"]), (&json!(null), &desk.at(60)));
        desk.starts_anew();
        assert!(!desk.may_run() && !desk.is_due());
        desk.hub_says(json!(1), json!(null));
        assert!(!desk.may_run());
        desk.hub_says(json!(1), desk.at(90));
        assert!(desk.may_run());
    }

    #[tokio::test(start_paused = true)]
    async fn an_end_that_passed_while_the_workspace_was_off_is_carried_out_without_the_hub() {
        let mut desk = Desk::new();
        desk.hub_says(json!(4), desk.at(240));
        desk.clock.move_by(300 * MINUTE);
        desk.starts_anew();
        assert!(desk.is_due());
        // The hub counts nothing any more. The login is still there.
        desk.hub_says(json!(4), json!(null));
        assert!(desk.is_due());
        desk.hub_says(json!("always"), json!(null));
        assert!(!desk.is_due() && desk.may_run());
    }

    #[tokio::test(start_paused = true)]
    async fn a_pause_ends_when_both_clocks_say_so() {
        let mut desk = Desk::new();
        desk.hub_pauses(desk.at(10));
        assert!(!desk.may_run());
        desk.clock.move_by(11 * MINUTE);
        assert_eq!((desk.times.due().1, desk.may_run()), (Some(Duration::from_secs(10 * 60)), false));
        desk.pass_unseen(10).await;
        assert!(desk.may_run());
        desk.times.due();
        assert_eq!(desk.kept()["paused"], false);
        desk.hub_pauses(json!(null));
        desk.pass(1_000_000).await;
        assert!(!desk.may_run());
    }

    #[tokio::test(start_paused = true)]
    async fn what_a_record_has_lost_counts_as_up_when_the_hub_does_not_say_it_soon() {
        let whole = r#"{ "version": 1, "agents": { "claude": { "paused": false }, "codex": { "staySignedIn": 7, "signedInUntil": null, "paused": false }, "grok": { "unknown": "no-record" } } }"#;
        for record in [whole, "{"] {
            let mut desk = Desk::with(Some(record));
            desk.pass(1).await;
            assert_eq!((desk.times.due(), desk.may_run()), ((Vec::new(), Some(Duration::from_secs(60))), false), "{record}");
            desk.pass(1).await;
            let due = desk.times.due().0;
            assert_eq!((due.contains(&Agent::Claude), due.contains(&Agent::Codex), due.contains(&Agent::Grok)), (true, true, record == "{"), "{record}");
            // It stays so until the hub says what the person chose.
            desk.times.signed_out(Agent::Claude);
            desk.starts_anew();
            assert!(!desk.may_run() && !desk.is_due());
            desk.hub_says(json!("always"), json!(null));
            assert!(desk.may_run());
        }
        let mut desk = Desk::with(Some(whole));
        desk.hub_says(json!("always"), json!(null));
        desk.pass(5).await;
        assert!(!desk.is_due() && desk.may_run());
    }

    #[tokio::test(start_paused = true)]
    async fn the_time_begins_with_a_sign_in_that_the_runner_sees() {
        let mut desk = Desk::new();
        desk.hub_says(json!(4), json!(null));
        assert!(desk.may_run());
        desk.sees(true);
        let end = desk.at(240);
        assert_eq!((&desk.kept()["signedInUntil"], &desk.kept()["endByRunner"]), (&end, &json!(true)));
        // The hub has not heard of it yet, and then says its own end.
        desk.hub_says(json!(4), json!(null));
        assert_eq!(desk.kept()["signedInUntil"], end);
        desk.hub_says(json!(4), desk.at(239));
        assert_eq!((&desk.kept()["signedInUntil"], &desk.kept()["endByRunner"]), (&desk.at(239), &json!(false)));

        // Signed out by the person. What was seen before that begins nothing anew.
        let before = Instant::now();
        desk.pass(1).await;
        desk.times.signed_out(Agent::Claude);
        desk.times.seen(Agent::Claude, true, before);
        assert_eq!(desk.kept()["signedInUntil"], json!(null));
        desk.sees(false);
        assert_eq!(desk.kept()["signedInUntil"], json!(null));
    }

    #[tokio::test(start_paused = true)]
    async fn a_login_made_just_before_the_end_waits_for_its_new_time() {
        let mut desk = Desk::new();
        desk.hub_says(json!(1), desk.at(60));
        desk.pass(60).await;
        desk.times.new_login(Agent::Claude);
        assert_eq!(desk.times.due(), (Vec::new(), Some(NEW_TIME)));
        // The hub may not know of it yet.
        desk.hub_says(json!(1), desk.at(0));
        assert!(!desk.is_due());
        desk.pass(4).await;
        assert!(!desk.is_due());
        desk.pass(1).await;
        assert!(desk.is_due());

        desk.times.new_login(Agent::Claude);
        desk.hub_says(json!(1), desk.at(60));
        desk.pass(59).await;
        assert!(!desk.is_due() && desk.may_run());
        desk.pass(1).await;
        assert!(desk.is_due());
    }

    #[tokio::test(start_paused = true)]
    async fn a_sign_out_that_did_not_work_is_tried_again_until_the_login_is_gone() {
        let mut desk = Desk::new();
        desk.hub_says(json!(1), desk.at(60));
        desk.pass(60).await;
        assert!(desk.is_due());
        desk.times.is_stuck(Agent::Claude, Sentence::plain("it is still there"), true);
        assert_eq!((desk.times.due(), desk.times.stuck(Agent::Claude).unwrap().text.as_str()), ((Vec::new(), Some(AGAIN)), "it is still there"));
        desk.pass(10).await;
        assert!(desk.is_due());
        desk.times.is_stuck(Agent::Claude, Sentence::plain("nothing helps"), false);
        desk.pass(1000).await;
        assert_eq!(desk.times.due(), (Vec::new(), None));
        assert!(!desk.may_run());
        desk.sees(true);
        assert!(desk.times.stuck(Agent::Claude).is_some());
        // Somebody did it at a terminal.
        desk.sees(false);
        assert!(desk.times.stuck(Agent::Claude).is_none());
        assert_eq!((desk.may_run(), &desk.kept()["signedInUntil"]), (false, &json!(null)));
    }

    #[tokio::test(start_paused = true)]
    async fn what_the_hub_says_without_sense_changes_nothing() {
        let mut desk = Desk::new();
        desk.hub_says(json!("always"), json!(null));
        for (stay, until) in [(json!(7), json!(null)), (json!(1), json!("tomorrow"))] {
            desk.hub_says(stay, until);
            assert!(desk.may_run() && desk.kept()["staySignedIn"] == "always");
        }
        desk.times.told(&BTreeMap::from([("claude".into(), json!({ "staySignedIn": 1, "paused": true }))]));
        desk.times.told(&BTreeMap::new());
        assert!(desk.may_run());
    }
}

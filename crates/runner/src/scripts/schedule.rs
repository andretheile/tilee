//! When the refresh script of each tile runs, and how it went. Nothing here waits or starts anything: whoever does, asks
//! what is next, and says what came of it.
//!
//! A script runs as soon as it is there, then whenever its time has come, and when something was done that it may have
//! waited for: its person asked for it, changed it, or entered a secret that it wants. And it runs once for each thing that
//! was sent to its tile's push address, if it receives that.

use std::collections::{BTreeMap, VecDeque};
use std::num::NonZeroU32;

use serde::{Deserialize, Serialize};
use tilee_clock::Time;
use tilee_rules::clock::Zone;
use tilee_rules::manifest::Refreshing;
use tilee_rules::names::TileName;
use tilee_rules::own_script::PRINTED_MAX;
use tilee_rules::said::{Said, Sentence};
use tilee_rules::secrets::SecretName;
use tilee_rules::text::{last_units, trim, units};
use tokio::sync::oneshot;

use crate::said::say;
use crate::triggers::Answer;

/// Of what a script said when it failed, so much is told: the end of it.
const MESSAGE_MAX: usize = 500;

/// The script of each tile, or why it cannot be run. A tile without one is not among them.
pub type Declared = BTreeMap<TileName, Result<Refreshing, String>>;

/// What came of a run.
#[derive(Debug)]
pub struct Ran {
    pub came: Came,
    /// What it printed, of a tile that shows it; `None` when the script did not even start.
    pub printed: Option<String>,
    /// The secrets that it wants and that are not set.
    pub missing: Vec<SecretName>,
}

impl Ran {
    /// Of one that did not start, or had nothing to say.
    pub fn without(came: Came) -> Self {
        Self { came, printed: None, missing: Vec::new() }
    }
}

#[derive(Debug)]
pub enum Came {
    Well,
    Failed(Sentence),
    /// The runner did not start it, which is no failure of the script's.
    Held(Sentence),
    /// The same, until its person set something.
    Waits(Sentence),
    /// It failed while nothing out there was reached. That counts neither as its failure nor as its end.
    Offline(Sentence),
}

/// How the script of a tile is, as the hub keeps it for the board, and gives it back to a runner that starts again.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Status {
    ok: Option<bool>,
    last_run: Option<Time>,
    last_success: Option<Time>,
    next_run: Option<Time>,
    message: String,
    /// The message's code, when it is the runner's own sentence.
    #[serde(skip_serializing_if = "Option::is_none")]
    message_said: Option<Said>,
    #[serde(skip_serializing_if = "String::is_empty")]
    output: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    missing_secrets: Vec<SecretName>,
    #[serde(skip_serializing_if = "Option::is_none")]
    window_ended: Option<Time>,
    #[serde(skip_serializing_if = "Option::is_none")]
    failing: Option<Failing>,
    /// It runs again, because its person entered a secret that it wants.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    retrying: bool,
}

/// How often in a row it failed.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
struct Failing {
    times: NonZeroU32,
    since: Time,
}

/// Why a script cannot end its window: a code, and a sentence for whoever wrote it.
#[derive(Debug, PartialEq, Eq)]
pub struct NoWindow {
    pub code: &'static str,
    pub message: String,
}

#[derive(Default)]
pub struct Schedules {
    /// Every tile that has a script, or had one: somebody who edits a tile may take its script away for a moment.
    tiles: BTreeMap<TileName, Tile>,
    zone: Zone,
    /// How many want nothing to run but what somebody asks for.
    pauses: u32,
}

#[derive(Default)]
struct Tile {
    script: Option<Result<Refreshing, String>>,
    /// Since when it is to run whatever its times say.
    wanted: Option<Wanted>,
    /// Those who wait for the end of the next run.
    asked: Vec<oneshot::Sender<Answer>>,
    /// What was sent to it, each for a run of its own, which somebody waits for.
    sent: VecDeque<(String, oneshot::Sender<Answer>)>,
    runs: Option<Run>,
    last: Option<Last>,
    window_ended: Option<Time>,
    retrying: bool,
}

/// What is first in this order runs first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Wanted {
    /// Somebody waits for it.
    AtOnce(Time),
    /// Something is new for it.
    Soon(Time),
    /// Its time has come.
    At(Time),
}

/// A run that is going.
struct Run {
    since: Time,
    /// Something that it was given has changed since. Whoever asks now waits for the run after it.
    is_old: bool,
    asked: Vec<oneshot::Sender<Answer>>,
}

/// The last run that is over.
struct Last {
    /// Unknown for one from before this runner started, and then taken to be the script's of now.
    command: Option<String>,
    at: Time,
    /// From when its next time is reckoned.
    from: Time,
    /// Nothing for one that did not run, as it waits for the person.
    ok: Option<bool>,
    succeeded: Option<Time>,
    message: Sentence,
    printed: String,
    missing: Vec<SecretName>,
    failing: Option<Failing>,
}

impl Tile {
    fn runnable(&self) -> Option<&Refreshing> {
        self.script.as_ref()?.as_ref().ok()
    }

    /// The last run, if it was one of the script that the tile has now.
    fn last_of(&self, script: &Refreshing) -> Option<&Last> {
        self.last.as_ref().filter(|last| last.command.as_ref().is_none_or(|command| *command == script.script.command))
    }

    /// When it runs next.
    fn next(&self, zone: &Zone) -> Option<Wanted> {
        let script = self.runnable()?;
        let its_time = || Some(Time(script.next_run(self.last_of(script)?.from.0, zone, self.window_ended.map(|ended| ended.0))));
        self.wanted.or_else(|| self.runs.as_ref().map(|run| run.since).or_else(its_time).map(Wanted::At))
    }

    /// Runs it as soon as there is a turn for it.
    fn want(&mut self, wanted: Wanted) {
        self.wanted = Some(self.wanted.map_or(wanted, |already| already.min(wanted)));
    }

    /// Its script is another one than before, or there again.
    fn is_new(&mut self, now: Time) {
        let Some(script) = self.runnable() else { return };
        if self.last_of(script).is_none() || self.retrying {
            self.want(Wanted::Soon(now));
        }
    }

    /// Tells whoever waits that there will be no run.
    fn give_up(&mut self, why: &str) {
        self.wanted = None;
        self.refuse_sent(why);
        for asked in self.asked.drain(..) {
            let _ = asked.send(Answer::failed(why.to_owned()));
        }
    }

    /// Tells whoever sent something that no run takes it.
    fn refuse_sent(&mut self, why: &str) {
        for (_, asked) in self.sent.drain(..) {
            let _ = asked.send(Answer::failed(why.to_owned()));
        }
    }
}

impl Wanted {
    fn since(self) -> Time {
        let (Self::AtOnce(at) | Self::Soon(at) | Self::At(at)) = self;
        at
    }
}

impl Schedules {
    /// Takes what the tiles say of their scripts now. A tile whose file cannot be read right now is `unreadable`, and keeps
    /// what it had.
    pub fn declare(&mut self, mut declared: Declared, unreadable: &[TileName], now: Time) {
        for (name, tile) in &mut self.tiles {
            let new = declared.remove(name);
            if tile.script == new || (new.is_none() && unreadable.contains(name)) {
                continue;
            }
            tile.script = new;
            match &tile.script {
                Some(Ok(script)) => {
                    if !script.receives {
                        tile.refuse_sent(&receives_nothing(name));
                    }
                    tile.is_new(now);
                }
                Some(Err(why)) => tile.give_up(&why.clone()),
                None => tile.give_up(&no_script(name)),
            }
        }
        for (name, script) in declared {
            let mut tile = Tile { script: Some(script), ..Tile::default() };
            tile.is_new(now);
            self.tiles.insert(name, tile);
        }
    }

    /// Whether the tile was said to have a script the last time.
    pub fn has(&self, name: &TileName) -> bool {
        self.tiles.get(name).is_some_and(|tile| tile.script.is_some())
    }

    /// Takes what the hub kept from before this start, so that a script does not run only because the runner started.
    pub fn recall(&mut self, before: BTreeMap<TileName, Status>) {
        for (name, status) in before {
            let last = status.last_run.map(|at| Last {
                command: None,
                at,
                from: at,
                ok: status.ok,
                succeeded: status.last_success,
                message: Sentence { text: status.message, said: status.message_said },
                printed: status.output,
                missing: status.missing_secrets,
                failing: status.failing,
            });
            self.tiles.insert(name, Tile { last, window_ended: status.window_ended, retrying: status.retrying, ..Tile::default() });
        }
    }

    /// The time zone in which the windows are.
    pub fn set_zone(&mut self, zone: Zone) {
        self.zone = zone;
    }

    /// When the next one is to run: now, for a moment that has passed.
    pub fn next(&self) -> Option<Time> {
        self.waiting().map(|(_, wanted)| wanted.since()).min()
    }

    /// Those that are to run, each with when. One that runs already has to end first.
    fn waiting(&self) -> impl Iterator<Item = (&TileName, Wanted)> {
        let next = self.tiles.iter().filter(|(_, tile)| tile.runs.is_none()).filter_map(|(name, tile)| Some((name, tile.next(&self.zone)?)));
        next.filter(|(_, wanted)| self.pauses == 0 || matches!(wanted, Wanted::AtOnce(_)))
    }

    /// The script whose turn it is, if it is one's, and what was sent for it: it is taken to run from now on.
    pub fn begin(&mut self, now: Time) -> Option<(TileName, Refreshing, Option<String>)> {
        let (name, _) = self.waiting().filter(|(_, wanted)| wanted.since() <= now).min_by_key(|(_, wanted)| *wanted)?;
        let name = name.clone();
        let tile = self.tiles.get_mut(&name)?;
        let script = tile.runnable()?.clone();
        let (sent, by) = tile.sent.pop_front().unzip();
        tile.wanted = (!tile.sent.is_empty()).then_some(Wanted::AtOnce(now));
        tile.runs = Some(Run { since: now, is_old: false, asked: std::mem::take(&mut tile.asked).into_iter().chain(by).collect() });
        Some((name, script, sent))
    }

    /// The run of a tile is over; whoever waited for it is told how it went.
    pub fn ended(&mut self, name: &TileName, script: &Refreshing, ran: Ran, now: Time) {
        let zone = &self.zone;
        let Some(tile) = self.tiles.get_mut(name) else { return };
        let Some(run) = tile.runs.take() else { return };
        let before = tile.last.take().filter(|last| last.command.as_ref().is_none_or(|command| *command == script.script.command));
        let at = run.since;
        // One that took longer than the time to its next run waits that time once more.
        let next = script.next_run(at.0, zone, tile.window_ended.map(|ended| ended.0));
        let from = if next > now.0 { at } else { now };
        let failed = before.as_ref().and_then(|before| before.failing);
        let failed_again = Failing { times: failed.map_or(NonZeroU32::MIN, |failed| failed.times.saturating_add(1)), since: failed.map_or(at, |failed| failed.since) };
        let (ok, message, failing) = match ran.came {
            Came::Well => (Some(true), Sentence::plain(""), None),
            Came::Failed(why) => (Some(false), why, Some(failed_again)),
            Came::Held(why) => (Some(false), why, None),
            Came::Waits(why) => (None, why, None),
            Came::Offline(why) => (Some(false), why, failed),
        };
        let (succeeded, printed) = before.map_or_else(Default::default, |before| (before.succeeded, before.printed));
        let answer = match (ok == Some(true), ran.missing.as_slice()) {
            (false, _) => Answer::no(message.clone()),
            (true, []) => Answer::yes(),
            (true, [one]) => Answer::yes_with(say!("refresh.missing_one", names = &**one)),
            (true, many) => Answer::yes_with(say!("refresh.missing_many", names = many.iter().map(|name| &**name).collect::<Vec<_>>().join(", "))),
        };
        for asked in run.asked {
            let _ = asked.send(answer.clone());
        }
        tile.last = Some(Last {
            command: Some(script.script.command.clone()),
            at,
            from,
            ok,
            succeeded: if ok == Some(true) { Some(at) } else { succeeded },
            message,
            // One that did not start printed nothing, and its tile goes on showing what the last one did.
            printed: ran.printed.map_or(printed, |printed| last_units(trim(&printed), PRINTED_MAX).to_owned()),
            missing: ran.missing,
            failing,
        });
        tile.retrying &= tile.wanted.is_some();
        tile.is_new(now);
    }

    /// Runs the script of a tile as soon as there is a turn, and tells how that went. A run that is going counts, unless
    /// something it was given has changed since. What was `sent` to the tile gets a run of its own, one after the other.
    pub fn ask(&mut self, name: &TileName, sent: Option<String>, asked: oneshot::Sender<Answer>, now: Time) {
        let why = match self.tiles.get_mut(name) {
            Some(Tile { script: Some(Err(why)), .. }) => why.clone(),
            Some(Tile { script: Some(Ok(script)), .. }) if sent.is_some() && !script.receives => receives_nothing(name),
            Some(tile @ Tile { script: Some(Ok(_)), .. }) => {
                match (sent, &mut tile.runs) {
                    (Some(sent), _) => tile.sent.push_back((sent, asked)),
                    (None, Some(run)) if !run.is_old => {
                        run.asked.push(asked);
                        return;
                    }
                    (None, _) => tile.asked.push(asked),
                }
                tile.want(Wanted::AtOnce(now));
                return;
            }
            _ => no_script(name),
        };
        let _ = asked.send(Answer::failed(why));
    }

    /// The person changed the script of a tile, and looks at what comes of it.
    pub fn changed(&mut self, name: &TileName, now: Time) {
        if let Some(tile) = self.tiles.get_mut(name).filter(|tile| tile.runnable().is_some()) {
            tile.runs.iter_mut().for_each(|run| run.is_old = true);
            tile.want(Wanted::AtOnce(now));
        }
    }

    /// The person entered a secret. Every script that wants it runs again.
    pub fn secret_entered(&mut self, secret: &SecretName, now: Time) {
        for tile in self.wanting(secret) {
            tile.retrying = true;
            tile.want(Wanted::Soon(now));
        }
    }

    /// A secret has another value: a script that runs has the one before.
    pub fn secret_changed(&mut self, secret: &SecretName) {
        for run in self.wanting(secret).filter_map(|tile| tile.runs.as_mut()) {
            run.is_old = true;
        }
    }

    fn wanting(&mut self, secret: &SecretName) -> impl Iterator<Item = &mut Tile> {
        self.tiles.values_mut().filter(move |tile| tile.runnable().is_some_and(|script| script.script.secrets.contains(secret)))
    }

    /// What the script of this tile waited for has come: its window is over for today, and its usual times hold until
    /// tomorrow's. Answers until when the window would have been, and whether it was ended before.
    pub fn end_window(&mut self, name: &TileName, now: Time) -> Result<(Time, bool), NoWindow> {
        let window = self.tiles.get(name).and_then(|tile| Some((tile.window_ended, tile.runnable()?.window?)));
        let Some((ended, window)) = window else {
            return Err(NoWindow { code: "no_window", message: format!("widget \"{name}\" has no refresh window (\"refresh.window\" in its widget.json)") });
        };
        let zone = &self.zone;
        let Some(hours) = window.open(now.0, zone, None) else {
            return Err(NoWindow { code: "not_open", message: format!("the window of widget \"{name}\" is not open now: it is {window} ({})", zone.name()) });
        };
        let is_ended = ended.is_some_and(|ended| ended.0 >= hours.start);
        if !is_ended && let Some(tile) = self.tiles.get_mut(name) {
            tile.window_ended = Some(now);
        }
        Ok((Time(hours.end), is_ended))
    }

    /// Nothing starts by itself until as many went on.
    pub fn pause(&mut self) {
        self.pauses += 1;
    }

    pub fn go_on(&mut self) {
        self.pauses -= 1;
    }

    /// Why this is no moment to stop the workspace, if it is none.
    pub fn is_busy(&self, now: Time) -> Option<&'static str> {
        if self.tiles.values().any(|tile| tile.runs.is_some()) {
            return Some("a refresh script runs");
        }
        self.tiles.values().any(|tile| tile.next(&self.zone).is_some_and(|wanted| wanted.since() <= now)).then_some("a refresh script is due")
    }

    pub fn statuses(&self) -> BTreeMap<&TileName, Status> {
        self.tiles.iter().filter_map(|(name, tile)| Some((name, self.status(tile)?))).collect()
    }

    fn status(&self, tile: &Tile) -> Option<Status> {
        Some(match tile.script.as_ref()? {
            Err(why) => Status {
                ok: Some(false),
                last_run: tile.last.as_ref().map(|last| last.at),
                last_success: tile.last.as_ref().and_then(|last| last.succeeded),
                message: told(why).to_owned(),
                ..Status::default()
            },
            Ok(script) => {
                let next = Status {
                    next_run: tile.next(&self.zone).map(Wanted::since),
                    window_ended: tile.window_ended.filter(|_| script.window.is_some()),
                    retrying: tile.retrying,
                    ..Status::default()
                };
                let Some(last) = tile.last_of(script) else { return Some(next) };
                let Sentence { text, said } = last.message.clone();
                Status {
                    ok: last.ok,
                    last_run: Some(last.at),
                    last_success: last.succeeded,
                    // A sentence that is cut is not what its code says.
                    message_said: said.filter(|_| units(&text) <= MESSAGE_MAX),
                    message: told(&text).to_owned(),
                    output: last.printed.clone(),
                    missing_secrets: last.missing.clone(),
                    failing: last.failing,
                    ..next
                }
            }
        })
    }
}

fn no_script(tile: &TileName) -> String {
    format!("widget \"{tile}\" has no refresh script")
}

fn receives_nothing(tile: &TileName) -> String {
    format!("the refresh script of widget \"{tile}\" receives nothing (\"refresh.receives\" in its widget.json)")
}

/// The end of what a script said, which is where it says what was wrong.
pub fn told(text: &str) -> &str {
    last_units(trim(text), MESSAGE_MAX)
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use serde_json::{Value, json};

    use super::*;

    const MINUTE: i64 = 60_000;
    /// Noon in Berlin, in winter.
    const NOON: i64 = 1_798_110_000_000;

    fn name(name: &str) -> TileName {
        TileName::try_from(name).unwrap()
    }

    fn script(more: Value) -> Result<Refreshing, String> {
        let mut refresh = json!({ "command": "./a.sh", "every": "1h" });
        refresh.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        Refreshing::of(json!({ "refresh": refresh }).as_object().unwrap(), Path::new("/w/widgets/a")).unwrap()
    }

    /// Schedules, and what time it is for them.
    struct Day {
        schedules: Schedules,
        now: Time,
    }

    impl Day {
        fn with(tiles: &[(&str, Value)]) -> Self {
            let mut day = Self { schedules: Schedules::default(), now: Time(NOON) };
            day.schedules.set_zone(Zone::named("Europe/Berlin").unwrap());
            day.declare(tiles);
            day
        }

        fn declare(&mut self, tiles: &[(&str, Value)]) {
            self.schedules.declare(tiles.iter().map(|(tile, more)| (name(tile), script(more.clone()))).collect(), &[], self.now);
        }

        fn later(&mut self, minutes: i64) -> &mut Self {
            self.now = Time(self.now.0 + minutes * MINUTE);
            self
        }

        /// Runs all that are to run now, for no time at all, and gives their names in their order.
        fn runs(&mut self) -> Vec<String> {
            let mut ran = Vec::new();
            while let Some((tile, script, _)) = self.schedules.begin(self.now) {
                self.schedules.ended(&tile, &script, went(Came::Well), self.now);
                ran.push(tile.to_string());
            }
            ran
        }

        fn asks(&mut self, tile: &str) -> oneshot::Receiver<Answer> {
            let (asked, answer) = oneshot::channel();
            self.schedules.ask(&name(tile), None, asked, self.now);
            answer
        }

        fn sends(&mut self, tile: &str, sent: &str) -> oneshot::Receiver<Answer> {
            let (asked, answer) = oneshot::channel();
            self.schedules.ask(&name(tile), Some(sent.to_owned()), asked, self.now);
            answer
        }

        fn status(&self, tile: &str) -> Value {
            json!(self.schedules.statuses()[&name(tile)])
        }
    }

    fn went(came: Came) -> Ran {
        Ran { came, printed: Some(String::new()), missing: Vec::new() }
    }

    fn said(mut answer: oneshot::Receiver<Answer>) -> Option<Value> {
        answer.try_recv().ok().map(|answer| json!(answer))
    }

    #[test]
    fn a_script_runs_when_it_is_there_and_then_when_its_time_has_come() {
        let mut day = Day::with(&[("a", json!({})), ("b", json!({ "every": "30m" }))]);
        assert_eq!(day.status("a"), json!({ "ok": null, "lastRun": null, "lastSuccess": null, "nextRun": day.now, "message": "" }));
        assert_eq!((day.runs(), day.runs()), (vec!["a".into(), "b".into()], vec![]));
        assert_eq!(day.schedules.next(), Some(Time(NOON + 30 * MINUTE)));
        assert_eq!(day.later(29).runs(), [""; 0]);
        assert_eq!(day.later(1).runs(), ["b"]);
        assert_eq!(day.later(30).runs(), ["a", "b"]);
        // The same word again changes nothing; another script is a new one.
        day.declare(&[("a", json!({})), ("b", json!({ "every": "30m" }))]);
        assert_eq!(day.runs(), [""; 0]);
        day.declare(&[("a", json!({ "command": "./b.sh" })), ("b", json!({ "every": "2h" }))]);
        assert_eq!(day.status("a")["lastRun"], json!(null));
        assert_eq!((day.runs(), day.later(90).runs()), (vec!["a".into()], vec!["a".into()]));
        // Whoever edits a tile may take its script away for a moment.
        day.declare(&[("b", json!({ "every": "2h" }))]);
        assert_eq!(day.schedules.statuses().len(), 1);
        day.declare(&[("a", json!({ "command": "./b.sh" })), ("b", json!({ "every": "2h" }))]);
        assert_eq!(day.runs(), [""; 0]);
    }

    #[test]
    fn one_that_took_too_long_waits_its_whole_time() {
        let mut day = Day::with(&[("a", json!({ "every": "1m" }))]);
        let (tile, script, _) = day.schedules.begin(day.now).unwrap();
        assert_eq!((day.schedules.begin(day.now).is_none(), day.schedules.is_busy(day.now)), (true, Some("a refresh script runs")));
        day.now = Time(NOON + MINUTE + 1);
        day.schedules.ended(&tile, &script, went(Came::Well), day.now);
        assert_eq!((day.schedules.next(), day.status("a")["lastRun"].clone()), (Some(Time(NOON + 2 * MINUTE + 1)), json!(Time(NOON))));
    }

    #[test]
    fn whoever_asks_is_first_and_hears_how_it_went() {
        let mut day = Day::with(&[("a", json!({})), ("b", json!({})), ("c", json!({}))]);
        day.runs();
        day.later(60);
        let (first, second, unknown) = (day.asks("c"), day.asks("c"), day.asks("d"));
        assert_eq!(said(unknown), Some(json!({ "ok": false, "message": "widget \"d\" has no refresh script" })));
        let (tile, script, _) = day.schedules.begin(day.now).unwrap();
        assert_eq!(*tile, *"c");
        // A run that is going counts, until what it was given is no longer so.
        let third = day.asks("c");
        day.schedules.changed(&tile, day.now);
        let late = day.asks("c");
        let failure = say!("refresh.exit", code = "3");
        day.schedules.ended(&tile, &script, went(Came::Failed(failure)), day.now);
        let no = json!({ "ok": false, "message": "exited with code 3", "messageSaid": { "code": "refresh.exit", "values": { "code": "3" } } });
        for answer in [first, second, third] {
            assert_eq!(said(answer), Some(no.clone()));
        }
        assert_eq!(day.runs(), ["c", "a", "b"]);
        assert_eq!(said(late), Some(json!({ "ok": true, "message": "" })));
        // One whose script cannot run any more waits for nothing.
        let given_up = day.asks("a");
        day.schedules.declare([(name("a"), Err("it is not executable".to_owned()))].into(), &[name("b")], day.now);
        assert_eq!(said(given_up), Some(json!({ "ok": false, "message": "it is not executable" })));
        assert_eq!(day.status("a")["message"], "it is not executable");
        assert_eq!(day.schedules.statuses().len(), 2);
    }

    #[test]
    fn what_is_sent_gets_a_run_each_and_whoever_sent_it_hears_of_that_run_alone() {
        let receives = json!({ "receives": "json" });
        let mut day = Day::with(&[("a", receives.clone()), ("b", json!({}))]);
        day.runs();
        let refused = json!({ "ok": false, "message": "the refresh script of widget \"b\" receives nothing (\"refresh.receives\" in its widget.json)" });
        assert_eq!(said(day.sends("b", "1")), Some(refused));
        let first = day.sends("a", "1");
        let (tile, script, sent) = day.schedules.begin(day.now).unwrap();
        assert_eq!(sent.as_deref(), Some("1"));
        // It waits for a run of its own, and somebody who only asks does not.
        let (second, third, asks) = (day.sends("a", "2"), day.sends("a", "3"), day.asks("a"));
        day.schedules.ended(&tile, &script, went(Came::Failed(Sentence::plain("no"))), day.now);
        assert_eq!([said(first), said(asks)], [(); 2].map(|()| Some(json!({ "ok": false, "message": "no" }))));
        let (tile, script, sent) = day.schedules.begin(day.now).unwrap();
        assert_eq!(sent.as_deref(), Some("2"));
        day.schedules.ended(&tile, &script, went(Came::Well), day.now);
        assert_eq!(said(second), Some(json!({ "ok": true, "message": "" })));
        // It is lost to a script that does not want it any more, and whoever sent it hears that too.
        day.declare(&[("a", json!({})), ("b", json!({}))]);
        assert_eq!(said(third).unwrap()["ok"], false);
        assert!(day.schedules.begin(day.now).unwrap().2.is_none());
    }

    #[test]
    fn how_often_it_failed_is_counted_until_it_goes_well() {
        let mut day = Day::with(&[("a", json!({}))]);
        let runs = |day: &mut Day, failure: Option<&str>| {
            day.later(60);
            let (tile, script, _) = day.schedules.begin(day.now).unwrap();
            let printed = failure.is_none().then(|| "one\ntwo\n".to_owned());
            day.schedules.ended(
                &tile,
                &script,
                Ran { came: failure.map_or(Came::Well, |why| Came::Failed(Sentence::plain(why))), printed, missing: vec!["KEY".try_into().unwrap()] },
                day.now,
            );
            (day.status("a"), day.now)
        };
        let (_, first) = runs(&mut day, None);
        let (_, since) = runs(&mut day, Some("no"));
        let (status, last) = runs(&mut day, Some(&format!("{}end", "x".repeat(600))));
        assert_eq!((&status["failing"], status["message"].as_str().unwrap().len()), (&json!({ "times": 2, "since": since }), 500));
        assert_eq!((&status["lastSuccess"], &status["output"], &status["missingSecrets"]), (&json!(first), &json!("one\ntwo"), &json!(["KEY"])));

        // A runner that starts again goes on counting, and runs nothing before its time.
        let before: BTreeMap<TileName, Status> = serde_json::from_value(json!({ "a": status, "gone": {} })).unwrap();
        let mut next = Day { schedules: Schedules::default(), now: last };
        next.schedules.recall(before);
        next.declare(&[("a", json!({}))]);
        assert_eq!((next.later(59).runs(), next.status("a")), (vec![], status));
        assert_eq!(runs(&mut next, Some("no")).0["failing"], json!({ "times": 3, "since": since }));
        assert_eq!(runs(&mut next, None).0.get("failing"), None);
    }

    #[test]
    fn a_secret_that_is_entered_runs_whatever_wants_it() {
        let mut day = Day::with(&[("a", json!({ "secrets": ["KEY"] })), ("b", json!({}))]);
        day.runs();
        let key = SecretName::try_from("KEY").unwrap();
        day.schedules.secret_entered(&"OTHER".try_into().unwrap(), day.now);
        assert_eq!(day.runs(), [""; 0]);
        day.schedules.secret_entered(&key, day.now);
        assert_eq!(day.status("a")["retrying"], true);
        let (tile, script, _) = day.schedules.begin(day.now).unwrap();
        // It has the value from before.
        day.schedules.secret_changed(&key);
        day.schedules.secret_entered(&key, day.now);
        day.schedules.ended(&tile, &script, went(Came::Well), day.now);
        assert_eq!(day.status("a")["retrying"], true);
        // The runner may end before it runs again.
        let kept = serde_json::from_value(json!({ "a": day.status("a") })).unwrap();
        day.schedules = Schedules::default();
        day.schedules.recall(kept);
        day.declare(&[("a", json!({ "secrets": ["KEY"] }))]);
        assert_eq!((day.runs(), day.status("a").get("retrying").cloned()), (vec!["a".into()], None));
    }

    #[test]
    fn a_script_ends_its_window_for_the_day() {
        let window = json!({ "window": { "from": "09:00", "until": "13:00", "every": "5m" }, "every": "6h" });
        let mut day = Day::with(&[("a", window), ("b", json!({}))]);
        day.runs();
        assert_eq!(day.schedules.next(), Some(Time(NOON + 5 * MINUTE)));
        assert_eq!(day.schedules.end_window(&name("b"), day.now).unwrap_err().code, "no_window");
        day.later(5);
        let until = Time(NOON + 60 * MINUTE);
        assert_eq!([(); 2].map(|()| day.schedules.end_window(&name("a"), day.now)), [Ok((until, false)), Ok((until, true))]);
        assert_eq!((day.status("a")["windowEnded"].clone(), day.status("a")["nextRun"].clone()), (json!(day.now), json!(Time(NOON + 360 * MINUTE))));
        let closed = day.schedules.end_window(&name("a"), until).unwrap_err();
        assert_eq!((closed.code, closed.message.as_str()), ("not_open", "the window of widget \"a\" is not open now: it is from 09:00 to 13:00 (Europe/Berlin)"));
    }

    #[test]
    fn a_pause_is_for_what_nobody_asked_for() {
        let mut day = Day::with(&[("a", json!({})), ("b", json!({}))]);
        day.runs();
        assert_eq!(day.schedules.is_busy(day.now), None);
        day.later(60);
        assert_eq!(day.schedules.is_busy(day.now), Some("a refresh script is due"));
        day.schedules.pause();
        assert_eq!((day.runs(), day.schedules.next()), (vec![], None));
        let _answer = day.asks("b");
        assert_eq!(day.runs(), ["b"]);
        day.schedules.go_on();
        assert_eq!(day.runs(), ["a"]);
    }
}

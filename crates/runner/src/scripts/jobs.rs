//! The jobs of tiles: long work, such as a first import, which only the person starts.
//!
//! One goes at a time, as a user of its own, so that the other scripts run meanwhile. It starts only as the page showed it.
//! What it says of how far it is reaches the page once a second at most, and how it ended does in any case: the runner
//! writes down which ones it started, and its next start tells the hub of those whose end nobody heard.

use std::convert::Infallible;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tilee_clock::Time;
use tilee_log::Log;
use tilee_rules::clock::Zone;
use tilee_rules::jobs::{Ask, Refusal as Wrong, TODAY_SLACK_DAYS, check_answer};
use tilee_rules::manifest::LongScript;
use tilee_rules::names::TileName;
use tilee_rules::said::Sentence;
use tilee_rules::text::first_units;
use tokio::sync::watch;
use tokio::time::sleep;

use super::declared;
use super::lines::Lines;
use super::runs::{NotStarted, Started, Starter, errors_of, last_lines, rest};
use crate::callers::Does;
use crate::hub::{Hub, Id, Patience};
use crate::own_file::OwnFile;
use crate::projects::NoPlace;
use crate::said::say;
use crate::secrets::Given;
use crate::triggers::{Answer, Kinds};
use crate::users::{self, User, signal};

/// The page hears of its progress no more often than this.
const PROGRESS: Duration = Duration::from_secs(1);
/// So long one has to come to an end when it is stopped.
const GRACE: Duration = Duration::from_secs(10);
const NOTE_MAX: usize = 200;
const MESSAGE_MAX: usize = 500;

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Jobs(Arc<Inner>);

struct Inner {
    starter: Arc<Starter>,
    state: Mutex<State>,
    /// Whose turn it is to begin one.
    beginning: tokio::sync::Mutex<()>,
    /// Held until nothing is left of the one that has it.
    turn: tokio::sync::Mutex<()>,
    hub: Hub,
    log: Log,
}

struct State {
    now: Option<Going>,
    /// None starts any more.
    is_ending: bool,
    /// Those that were started, and of whose end the hub has not heard.
    untold: Vec<Untold>,
    file: OwnFile<Kept>,
}

#[derive(Default, Serialize, Deserialize)]
struct Kept {
    started: Vec<Untold>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Untold {
    id: Id,
    at: Time,
}

/// The one that runs.
struct Going {
    id: Id,
    tile: TileName,
    title: String,
    /// There is a receiver for as long as anything of it goes on.
    stop: watch::Sender<Option<Cut>>,
}

/// Who ends a job before its time.
#[derive(Clone, Copy)]
enum Cut {
    Person,
    Runner,
}

/// What the hub asks for.
#[derive(Deserialize)]
struct Asked {
    widget: TileName,
    job: String,
    /// Of what the page showed.
    digest: String,
    input: Option<String>,
}

/// How a job ended.
struct End {
    /// Whether it went well; nothing when its person stopped it.
    ok: Option<bool>,
    said: Sentence,
    /// It is another one now than the page showed.
    is_changed: bool,
}

impl End {
    fn no(said: Sentence) -> Self {
        Self { ok: Some(false), said, is_changed: false }
    }

    fn of(cut: Cut) -> Self {
        match cut {
            Cut::Person => Self { ok: None, said: say!("job.stopped"), is_changed: false },
            Cut::Runner => Self::no(say!("job.restarted")),
        }
    }

    /// As the hub hears it.
    fn event(&self) -> Value {
        let Self { ok, said: Sentence { text, said }, is_changed } = self;
        let message = first_units(text, MESSAGE_MAX);
        let mut event = match ok {
            Some(ok) => json!({ "done": true, "ok": ok, "message": message }),
            None => json!({ "stopped": true, "message": message }),
        };
        // Words that were cut are not what their code says.
        if let Some(said) = said.as_ref().filter(|_| message == text) {
            event["messageSaid"] = json!(said);
        }
        if *is_changed {
            event["code"] = "job_changed".into();
        }
        event
    }
}

/// What a job has said of itself.
#[derive(Clone, Default)]
struct Heard {
    /// How far it is, from 0 to 1, and what it does.
    progress: Option<(f64, Option<String>)>,
    /// Its last word.
    message: Option<String>,
}

impl Heard {
    /// Takes in a line, if it is one of these. A job may print other things too.
    fn take(&mut self, line: &str) -> bool {
        let Ok(line) = serde_json::from_str::<Map<String, Value>>(line) else { return false };
        let text = |name: &str| line.get(name).and_then(Value::as_str).map(str::to_owned);
        if line.get("done") == Some(&Value::Bool(true)) {
            self.message = text("message");
            return true;
        }
        let progress = line.get("progress").and_then(Value::as_f64);
        self.progress = progress.map(|progress| (progress.clamp(0.0, 1.0), text("note"))).or(self.progress.take());
        progress.is_some()
    }
}

impl Jobs {
    /// `file` is where it is written down which ones were started.
    pub fn open(starter: Arc<Starter>, file: PathBuf, hub: Hub, log: Log) -> std::io::Result<Self> {
        let (file, kept) = OwnFile::<Kept>::open(file, &log)?;
        let untold = kept.ok().flatten().unwrap_or_default().started;
        let state = Mutex::new(State { now: None, is_ending: false, untold, file });
        Ok(Self(Arc::new(Inner { starter, state, beginning: tokio::sync::Mutex::default(), turn: tokio::sync::Mutex::default(), hub, log })))
    }

    pub fn answer(&self, kinds: &mut Kinds) {
        let this = self.clone();
        kinds.add_answering("job-start", move |id, asked| this.clone().start(id, asked));
        let this = self.clone();
        kinds.add_answering("job-stop", move |id, _: serde::de::IgnoredAny| std::future::ready(this.stop_one(&id)));
    }

    /// Tells the hub of the ones that ended with the last runner. Nothing is to be done for them after that.
    pub async fn keep(self) -> Infallible {
        let left = self.state().untold.clone();
        for Untold { id, .. } in left {
            self.0.log.warn("job.cut-off", &[("job", &id), ("reason", &"the runner ended while it ran")]);
            self.tell_end(&id, &End::no(say!("job.restarted"))).await;
        }
        std::future::pending().await
    }

    /// Why this is no moment to stop the workspace, if it is none.
    pub fn is_busy(&self) -> Option<&'static str> {
        (!self.state().untold.is_empty()).then_some("a job runs")
    }

    /// Ends the one that runs, and waits until it is over. None starts any more.
    pub async fn stop(&self) {
        let going = {
            let mut state = self.state();
            state.is_ending = true;
            state.now.as_ref().map(|going| going.stop.clone())
        };
        if let Some(going) = going {
            going.send_if_modified(|cut| cut.is_none() && cut.replace(Cut::Runner).is_none());
            going.closed().await;
        }
    }

    fn stop_one(&self, id: &Id) -> Answer {
        let state = self.state();
        let Some(going) = state.now.as_ref().filter(|going| going.id == *id) else { return Answer::failed("no such job is running in this workspace".to_owned()) };
        self.0.log.info("job.stopping", &[("job", id), ("widget", &going.tile)]);
        going.stop.send_if_modified(|cut| cut.is_none() && cut.replace(Cut::Person).is_none());
        Answer::yes()
    }

    async fn start(self, id: Id, asked: Asked) -> Answer {
        match self.begin(&id, &asked).await {
            Ok((script, stop)) => {
                tokio::spawn(async move { self.run(&id, &asked, &script, stop).await });
                Answer::yes()
            }
            Err(end) => {
                let answer = Answer::no(end.said.clone());
                self.0.log.info("job.refused", &[("job", &id), ("widget", &asked.widget), ("reason", &end.said.text)]);
                // The page learns it from its end.
                tokio::spawn(async move { self.tell_end(&id, &end).await });
                answer
            }
        }
    }

    /// Takes the place of the job that runs, or says why this one does not start.
    async fn begin(&self, id: &Id, asked: &Asked) -> Result<(LongScript, watch::Receiver<Option<Cut>>), End> {
        let _one = self.0.beginning.lock().await;
        if let Some(why) = self.refusal() {
            return Err(End::no(why));
        }
        let script = declared::job(&self.0.starter.repository, &asked.widget, &asked.job).await.map_err(|why| End::no(Sentence::plain(why)))?;
        if !script.is(&asked.digest) {
            return Err(End { is_changed: true, ..End::no(say!("job.changed")) });
        }
        if let Some(why) = wrong_answer(script.ask.as_ref(), asked.input.as_deref()).or_else(|| self.0.starter.allowance.refusal()).or_else(|| self.refusal()) {
            return Err(End::no(why));
        }
        let (stop, stops) = watch::channel(None);
        let mut state = self.state();
        state.now = Some(Going { id: id.clone(), tile: asked.widget.clone(), title: script.title.clone(), stop });
        state.untold.push(Untold { id: id.clone(), at: SystemTime::now().into() });
        self.write_down(&state);
        Ok((script, stops))
    }

    /// Why none can start now, whichever it is.
    fn refusal(&self) -> Option<Sentence> {
        match &*self.state() {
            State { is_ending: true, .. } => Some(say!("job.restarting")),
            State { now: Some(Going { tile, title, .. }), .. } => Some(say!("job.running_other", widget = &**tile, title = &**title)),
            _ => None,
        }
    }

    async fn run(&self, id: &Id, asked: &Asked, script: &LongScript, mut stop: watch::Receiver<Option<Cut>>) {
        let Inner { starter, log, .. } = &*self.0;
        let begun = tokio::time::Instant::now();
        let turn = self.0.turn.lock().await;
        log.info("job.start", &[("job", id), ("widget", &asked.widget), ("name", &asked.job), ("limit", &script.limit)]);
        let end = self.run_to_its_end(id, asked, script, &mut stop).await;
        log.info("job.end", &[("job", id), ("widget", &asked.widget), ("name", &asked.job), ("ok", &(end.ok == Some(true))), ("ms", &begun.elapsed().as_millis())]);
        self.state().now = None;
        let settles = async {
            starter.allowance.look();
            // Whatever it left could read what the next one gets.
            if let Err(error) = starter.users.end_all(User::Job).await {
                log.error("job.not-settled", &[("job", id), ("error", &error)]);
                self.state().is_ending = true;
            }
            drop(turn);
        };
        tokio::join!(settles, self.tell_end(id, &end));
    }

    async fn run_to_its_end(&self, id: &Id, Asked { widget: tile, input, .. }: &Asked, job: &LongScript, stop: &mut watch::Receiver<Option<Cut>>) -> End {
        let starter = &self.0.starter;
        let ready = async { if job.script.uses_database { starter.database.ensure().await } else { Ok(()) } };
        let ready = tokio::select! {
            biased;
            cut = is_cut(stop) => return End::of(cut),
            ready = ready => ready,
        };
        if let Err(why) = ready {
            return End::no(say!("job.could_not_start", error = why));
        }
        let more = [("BOARD_JOB", id.to_string())].into_iter().chain(input.clone().map(|input| ("BOARD_JOB_INPUT", input)));
        let Started { running: users::Running { input, out, errors, mut program }, given, known: _known, place: _place } =
            match starter.start(tile, Does::Job, &job.script, more).await {
                Ok(started) => started,
                Err(NotStarted::NoPlace(NoPlace::Waits(why))) => return End::no(say!("refresh.not_started", reason = why)),
                Err(NotStarted::NoPlace(NoPlace::No(why))) => return End::no(Sentence::plain(why)),
                Err(why) => return End::no(say!("job.could_not_start", error = why.to_string())),
            };
        // It is asked nothing.
        drop(input);
        let given = Mutex::new(given);
        let (errors, (tell, heard)) = (errors_of(errors), watch::channel(Heard::default()));
        let hears = tokio::spawn(async move {
            let mut lines = Lines::of(out);
            while let Some(line) = lines.next().await {
                tell.send_if_modified(|heard| heard.take(&line));
            }
        });
        let limit = job.limit.ms();
        let cut = tokio::select! {
            cut = is_cut(stop) => Err(cut),
            () = sleep(Duration::from_millis(limit)) => Ok(Some(limit)),
            _ = program.end() => Ok(None),
            never = self.pass_on(id, heard.clone(), &given) => match never {},
        };
        let exit = program.stop_within(GRACE).await;
        rest(hears).await;
        let mut given = given.into_inner().unwrap_or_else(PoisonError::into_inner);
        // Also from one that failed or was stopped: what a service gave it in the place of a token holds all the same.
        given.keep(true, tile);
        let limit = match cut {
            Err(cut) => return End::of(cut),
            Ok(limit) => limit,
        };
        let message = heard.borrow().message.as_deref().map(|message| given.taken_out_of(message)).unwrap_or_default();
        let errors = last_lines(&given.taken_out_of(&String::from_utf8_lossy(&rest(errors).await)));
        match (limit, exit) {
            (None, Ok(0)) => End { ok: Some(true), said: Sentence::plain(message), is_changed: false },
            (limit, exit) => End::no(failed(limit, exit, &message, errors)),
        }
    }

    /// Tells the hub how far it is, whenever that is another word, for as long as this is held.
    async fn pass_on(&self, id: &Id, mut heard: watch::Receiver<Heard>, given: &Mutex<Given>) -> Infallible {
        while heard.changed().await.is_ok() {
            let Some((progress, note)) = heard.borrow_and_update().progress.clone() else { continue };
            let mut event = json!({ "progress": progress });
            if let Some(note) = note.filter(|note| !note.is_empty()) {
                let note = given.lock().unwrap_or_else(PoisonError::into_inner).taken_out_so_far(&note);
                event["note"] = first_units(&note, NOTE_MAX).into();
            }
            if self.0.hub.post(&events_of(id), &event).await.is_err_and(|failure| failure.may_pass()) {
                heard.mark_changed();
            }
            sleep(PROGRESS).await;
        }
        std::future::pending().await
    }

    /// Tells the hub how it ended, however long that takes.
    async fn tell_end(&self, id: &Id, end: &End) {
        let Inner { hub, log, .. } = &*self.0;
        let (path, event) = (events_of(id), end.event());
        if let Err(refused) = Patience::ENDLESS.with(|| hub.post(&path, &event), |_, _| {}).await {
            log.warn("job.end-refused", &[("job", id), ("error", &refused)]);
        }
        let mut state = self.state();
        let before = state.untold.len();
        state.untold.retain(|untold| untold.id != *id);
        if state.untold.len() < before {
            self.write_down(&state);
        }
    }

    fn write_down(&self, State { untold, file, .. }: &State) {
        if let Err(error) = file.write(&Kept { started: untold.clone() }) {
            self.0.log.warn("job.state-not-kept", &[("error", &error)]);
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.0.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn events_of(id: &Id) -> String {
    format!("/api/workspace/jobs/{id}/events")
}

async fn is_cut(stop: &mut watch::Receiver<Option<Cut>>) -> Cut {
    match stop.wait_for(Option::is_some).await.map(|cut| *cut) {
        Ok(Some(cut)) => cut,
        _ => std::future::pending().await,
    }
}

/// Why it failed: in its own last words, or else in the runner's with the end of what it said was wrong. `limit` is there
/// when its time was over, and in milliseconds.
fn failed(limit: Option<u64>, exit: tilee_workspace::refusal::Result<i32>, message: &str, output: String) -> Sentence {
    const HOUR: u64 = 60 * 60 * 1000;
    let own = |how: String| Sentence::plain(format!("{message} ({how})"));
    match (limit, exit) {
        (Some(ms), _) if ms.is_multiple_of(HOUR) => match (ms / HOUR, message.is_empty(), output.is_empty()) {
            (n, false, _) => own(format!("stopped after its limit of {n} h")),
            (n, _, true) => say!("job.limit_hours", n = n),
            (n, ..) => say!("job.limit_hours_output", n = n, output = output),
        },
        (Some(ms), _) => match (ms / 60_000, message.is_empty(), output.is_empty()) {
            (n, false, _) => own(format!("stopped after its limit of {n} min")),
            (n, _, true) => say!("job.limit_minutes", n = n),
            (n, ..) => say!("job.limit_minutes_output", n = n, output = output),
        },
        (None, Err(error)) => say!("job.could_not_start", error = error.to_string()),
        (None, Ok(exit @ ..0)) => match (signal(exit), message.is_empty(), output.is_empty()) {
            (signal, false, _) => own(format!("ended by {signal}")),
            (signal, _, true) => say!("job.signal", signal = signal),
            (signal, ..) => say!("job.signal_output", signal = signal, output = output),
        },
        (None, Ok(exit)) => match (exit.to_string(), message.is_empty(), output.is_empty()) {
            (code, false, _) => own(format!("exited with code {code}")),
            (code, _, true) => say!("job.exit", code = code),
            (code, ..) => say!("job.exit_output", code = code, output = output),
        },
    }
}

/// Why the answer that came with a start is none to what the job asks now.
fn wrong_answer(ask: Option<&Ask>, input: Option<&str>) -> Option<Sentence> {
    let today = Zone::utc().day(Time::from(SystemTime::now()).0);
    let wrong = check_answer(ask, input.map(Value::from).as_ref(), today, TODAY_SLACK_DAYS).err()?;
    let (label, input) = (ask.map(Ask::label).unwrap_or_default(), first_units(input.unwrap_or_default(), 64));
    let day = |day: Option<tilee_rules::clock::Date>| day.map(|day| day.to_string()).unwrap_or_default();
    let (first, last) = ask.map(|ask| ask.days(today, TODAY_SLACK_DAYS)).unwrap_or_default();
    Some(match wrong {
        Wrong::NotAsked => say!("job.input_not_asked"),
        Wrong::Missing => say!("job.input_missing", label = label),
        Wrong::NotAChoice | Wrong::NotADay => say!("job.input_wrong", input = input, label = label),
        Wrong::TooEarly => say!("job.input_too_early", input = input, min = day(first), label = label),
        Wrong::TooLate => say!("job.input_too_late", input = input, max = day(last), label = label),
    })
}

#[cfg(test)]
mod tests {
    use tilee_rules::jobs::{Shown, digest};
    use tilee_rules::secrets::SecretName;

    use super::super::tests::Stand;
    use super::*;
    use crate::secrets::tests::set;

    /// A tile with the job `a`, which asks this and whose script this is.
    async fn with(script: &str, ask: Value) -> Stand {
        let mut job = json!({ "command": "./a.sh", "title": "Import", "secrets": ["TOKEN"], "limit": "90m" });
        if !ask.is_null() {
            job["ask"] = ask;
        }
        Stand::with(&[("runs", json!({ "jobs": { "a": job } }), &format!("#!/bin/sh\n{script}\n"))], json!({})).await
    }

    fn shown(ask: Option<&Value>) -> String {
        let secrets: [SecretName; 1] = ["TOKEN".try_into().unwrap()];
        let ask = ask.map(|ask| Ask::read(ask).unwrap());
        digest(Shown { command: "./a.sh", limit_ms: 90 * 60_000, secrets: &secrets, project: None, ask: ask.as_ref() })
    }

    async fn start(stand: &Stand, id: &str) -> Value {
        stand.asks("job-start", json!({ "id": id, "widget": "runs", "job": "a", "digest": shown(None) })).await
    }

    /// The last thing that the hub heard of it and that is like this.
    async fn heard(stand: &Stand, id: &str, is_right: impl Fn(&Value) -> bool) -> Value {
        stand.sent(&format!("/api/workspace/jobs/{id}/events"), is_right).await
    }

    async fn end(stand: &Stand, id: &str) -> Value {
        heard(stand, id, |event| event.get("progress").is_none()).await
    }

    fn written_down(stand: &Stand) -> usize {
        serde_json::from_str::<Value>(&stand.workspace.read("../jobs.json")).unwrap()["started"].as_array().unwrap().len()
    }

    async fn until(stand: &Stand, file: &str) {
        while !stand.workspace.path(file).exists() {
            sleep(Duration::from_millis(10)).await;
        }
    }

    #[tokio::test]
    async fn a_job_says_how_far_it_is_and_never_a_secret() {
        let script = r#"echo TOKEN=second-value > $BOARD_SECRETS_OUT; echo 'a word'; echo '{"progress":7,"note":"with '$TOKEN' and second-value"}'
until [ -e go ]; do sleep 0.02; done; echo "$BOARD_JOB ${BOARD_JOB_INPUT-none}" >> got; echo '{"done":true,"message":"All of it, by second-value"}'"#;
        let stand = with(script, Value::Null).await;
        set(&stand.secrets, "TOKEN", "first-value");
        assert_eq!(start(&stand, "j1").await, json!({ "ok": true, "message": "" }));
        assert_eq!(heard(&stand, "j1", |_| true).await, json!({ "progress": 1.0, "note": "with [secret TOKEN] and [secret TOKEN]" }));
        assert_eq!((stand.jobs.is_busy(), written_down(&stand)), (Some("a job runs"), 1));
        let refused = start(&stand, "j2").await;
        assert_eq!(refused["message"], "Another job is running in this workspace (runs: Import); one job runs at a time.");
        assert_eq!(end(&stand, "j2").await["messageSaid"]["code"], "job.running_other");

        stand.workspace.write("widgets/runs/go", "");
        assert_eq!(end(&stand, "j1").await, json!({ "done": true, "ok": true, "message": "All of it, by [secret TOKEN]" }));
        assert_eq!((stand.workspace.read("widgets/runs/got"), stand.secrets.values().taken_out_of("second-value")), ("j1 none\n".into(), "[secret TOKEN]".into()));
        while stand.jobs.is_busy().is_some() {
            sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(written_down(&stand), 0);
        assert_eq!(start(&stand, "j3").await["ok"], true);
        assert_eq!(end(&stand, "j3").await["ok"], true);
    }

    #[tokio::test]
    async fn how_it_ended_is_said() {
        let stand = with("true", Value::Null).await;
        let mut ids = 0;
        let mut ends = async |script: &str| {
            ids += 1;
            let id = format!("j{ids}");
            stand.workspace.write("widgets/runs/a.sh", &format!("#!/bin/sh\n{script}\n"));
            while stand.jobs.is_busy().is_some() {
                sleep(Duration::from_millis(5)).await;
            }
            start(&stand, &id).await;
            let end = end(&stand, &id).await;
            let code = end["messageSaid"]["code"].as_str().unwrap_or("").to_owned();
            (end["ok"].as_bool().unwrap(), end["message"].as_str().unwrap().to_owned(), code)
        };
        let said = |message: &str, code: &str| (false, message.to_owned(), code.to_owned());
        assert_eq!(ends("exit 3").await, said("The job exited with code 3.", "job.exit"));
        assert_eq!(ends("echo 'one\ntwo\nthree\nfour' >&2; exit 3").await, said("The job exited with code 3: two three four", "job.exit_output"));
        assert_eq!(ends(r#"echo '{"done":true,"message":"It said no"}'; kill -9 $$"#).await, said("It said no (ended by SIGKILL)", ""));
        assert_eq!(ends("kill -9 $$").await, said("The job ended by SIGKILL.", "job.signal"));
        assert_eq!(ends("exit 0").await, (true, String::new(), String::new()));
        stand.workspace.write("widgets/runs/a.sh", "#!/nothing/here\n");
        let hour = 60 * 60_000;
        assert_eq!(failed(Some(2 * hour), Ok(0), "", String::new()).text, "The job stopped after its limit of 2 h.");
        assert_eq!(failed(Some(hour), Ok(0), "Half", String::new()).text, "Half (stopped after its limit of 1 h)");
        // What was cut is not what its code says.
        let long = End::no(failed(None, Ok(1), "", "x".repeat(600))).event();
        assert_eq!((long["message"].as_str().unwrap().len(), long.get("messageSaid")), (MESSAGE_MAX, None));
    }

    #[tokio::test]
    async fn only_what_the_page_showed_starts_and_with_an_answer() {
        let ask = json!({ "type": "date", "label": "Since", "min": "2020-01-01", "max": "today" });
        let stand = with("echo $BOARD_JOB_INPUT > got", ask.clone()).await;
        let mut ids = 0;
        let mut starts = async |digest: &str, more: Value| {
            ids += 1;
            let mut asked = json!({ "id": format!("j{ids}"), "widget": "runs", "job": "a", "digest": digest });
            asked.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            stand.asks("job-start", asked).await["messageSaid"]["code"].as_str().unwrap_or("").to_owned()
        };
        assert_eq!(starts(&shown(None), json!({})).await, "job.changed");
        assert_eq!(end(&stand, "j1").await["code"], "job_changed");
        let digest = shown(Some(&ask));
        for (input, code) in [(json!(null), "missing"), (json!("2020-02-30"), "wrong"), (json!("2019-12-31"), "too_early"), (json!("2999-01-01"), "too_late")] {
            assert_eq!(starts(&digest, json!({ "input": input })).await, format!("job.input_{code}"));
        }
        assert_eq!(
            end(&stand, "j4").await["message"],
            "2019-12-31 is before 2020-01-01, the first day “Since” takes, so the job did not start. Pick another day on the tile and start it again."
        );
        assert_eq!(stand.asks("job-start", json!({ "id": "no", "widget": "runs", "job": "b", "digest": digest })).await["message"], "Widget \"runs\" has no job \"b\".");
        assert_eq!(starts(&digest, json!({ "input": "2020-01-01" })).await, "");
        end(&stand, "j6").await;
        assert_eq!(stand.workspace.read("widgets/runs/got"), "2020-01-01\n");
    }

    #[tokio::test]
    async fn it_ends_when_its_person_the_runner_or_its_limit_says_so() {
        // Also one that never stops talking.
        let script = "trap 'touch ended; exit' TERM; touch begun; while :; do echo word; done";
        let stand = with(script, Value::Null).await;
        assert_eq!(start(&stand, "j1").await["ok"], true);
        until(&stand, "widgets/runs/begun").await;
        assert_eq!(stand.asks("job-stop", json!({ "id": "other" })).await["ok"], false);
        assert_eq!(stand.asks("job-stop", json!({ "id": "j1" })).await["ok"], true);
        let stopped = json!({ "code": "job.stopped" });
        let message = "Stopped on the page; what it wrote stays, and it can be started again.";
        assert_eq!(end(&stand, "j1").await, json!({ "stopped": true, "message": message, "messageSaid": stopped }));
        assert!(stand.workspace.path("widgets/runs/ended").exists());

        std::fs::remove_file(stand.workspace.path("widgets/runs/begun")).unwrap();
        assert_eq!(start(&stand, "j2").await["ok"], true);
        until(&stand, "widgets/runs/begun").await;
        tokio::time::pause();
        tokio::time::advance(Duration::from_secs(90 * 60)).await;
        tokio::time::resume();
        assert_eq!(end(&stand, "j2").await["message"], "The job stopped after its limit of 90 min.");

        std::fs::remove_file(stand.workspace.path("widgets/runs/begun")).unwrap();
        assert_eq!(start(&stand, "j3").await["ok"], true);
        until(&stand, "widgets/runs/begun").await;
        stand.jobs.stop().await;
        assert_eq!(end(&stand, "j3").await["messageSaid"]["code"], "job.restarted");
        assert_eq!(start(&stand, "j4").await["messageSaid"]["code"], "job.restarting");
    }

    #[tokio::test]
    async fn the_hub_hears_of_one_that_ended_with_the_last_runner() {
        let stand = with("true", Value::Null).await;
        let path = stand.workspace.path("../left.json");
        std::fs::write(&path, r#"{"started":[{"id":"j9","at":"2026-12-01T00:00:00.000Z"}]}"#).unwrap();
        let jobs = Jobs::open(Arc::clone(&stand.jobs.0.starter), path.clone(), stand.hub.clone(), Log::new(Box::new(drop))).unwrap();
        assert_eq!(jobs.is_busy(), Some("a job runs"));
        let keeps = tokio::spawn(jobs.clone().keep());
        assert_eq!(end(&stand, "j9").await["messageSaid"]["code"], "job.restarted");
        while jobs.is_busy().is_some() {
            sleep(Duration::from_millis(5)).await;
        }
        assert_eq!(serde_json::from_slice::<Value>(&std::fs::read(path).unwrap()).unwrap(), json!({ "started": [] }));
        keeps.abort();
    }
}

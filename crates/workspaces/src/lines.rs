//! The lines to runners, which are programs elsewhere: a runner opens one and holds it, and the hub asks on it.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use axum::Json;
use bytes::Bytes;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tilee_kit::live::{Event, Line, Stream, Topic};
use tilee_kit::{Answer, Caller, Everyone, Going, Kit, Refusal, Sent, secrets};
use tilee_rules::abilities::{Abilities, Ability};
use tokio::sync::oneshot;
use tokio::time::timeout;

use crate::trigger::{Asked, Outcome, Report, Trigger, Unanswered};

const OUTCOME: Duration = Duration::from_secs(60);
const ANSWER: Duration = Duration::from_secs(20);
/// How often it is heard that a runner is still there.
const STILL: Duration = Duration::from_secs(60);
/// About so many of them in one change, so that nothing waits long for it.
const AT_ONCE: usize = 500;

/// The lines to runners of one kind, each under an id of its own: an account's, for the workspaces; a connector's, for the
/// connectors. Clones are the same ones.
///
/// What goes out on a line is written to it once and forgotten. Of what the hub waits for it keeps the id and who asked,
/// never what it carried.
#[derive(Clone)]
pub struct Lines(Arc<Inner>);

struct Inner {
    kit: Arc<Kit>,
    hears: Box<Hears>,
    runners: Mutex<HashMap<Arc<str>, Runner>>,
    next: AtomicU64,
}

type Hears = dyn Fn(&Everyone<'_>, &Heard<'_>) -> Answer<()> + Send + Sync;

/// What is heard of a runner.
#[derive(Clone, Copy, Debug)]
pub struct Heard<'a> {
    pub id: &'a str,
    /// Whose it is.
    pub account: &'a str,
    pub how: How,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum How {
    /// It is there, and was not before.
    Came,
    /// It connected anew before the hub knew that its old line was dead. What went out on that may never have arrived.
    Again,
    /// It is still there, which is heard about once a minute.
    Still,
    Left,
}

struct Runner {
    account: Arc<str>,
    open: Option<Open>,
    /// It was heard that it came, and not yet that it left.
    heard: bool,
    /// What it was asked and has not said the outcome of.
    asked: HashMap<String, Waiting<oneshot::Sender<(Outcome, Going)>>>,
    /// Those questions that it answers in a form of their own.
    questions: HashMap<String, Waiting<Takes>>,
}

struct Open {
    /// Which of all lines it is.
    place: u64,
    line: Line,
    can: Abilities,
}

struct Waiting<T> {
    /// To be asked again on a new line.
    again: Option<Event>,
    takes: T,
}

/// Takes an answer, and says whether it could be read.
type Takes = Box<dyn FnOnce(Result<Bytes, Unanswered>) -> bool + Send>;

impl Lines {
    /// `hears` is told what happens to the runners, within a change of what is between the accounts: it can keep something
    /// about it there, and tell others once that is kept. Of one runner it hears everything in its order, and that it left
    /// exactly once for each time it came. `name` is that of the round for those who are still there.
    pub fn new(kit: &Arc<Kit>, name: &'static str, hears: impl Fn(&Everyone<'_>, &Heard<'_>) -> Answer<()> + Send + Sync + 'static) -> Self {
        let lines = Self(Arc::new(Inner { kit: Arc::clone(kit), hears: Box::new(hears), runners: Mutex::default(), next: AtomicU64::new(0) }));
        let all = lines.clone();
        kit.work.every(name, STILL, move || {
            let all = all.clone();
            async move { all.look_at_all().await }
        });
        lines
    }

    /// Has the hub's numbers say how many runners there are, and for how many answers of theirs somebody waits.
    pub(crate) fn counted(&self) {
        let sum = |of: fn(&Runner) -> usize| move |lines: &Inner| lines.runners.lock().unwrap_or_else(PoisonError::into_inner).values().map(of).sum::<usize>() as f64;
        let numbers = &self.0.kit.numbers;
        numbers.level("tilee_runners_connected", "Runners of workspaces that are connected.", &self.0, sum(|runner| runner.open.is_some().into()));
        numbers.level("tilee_triggers_waiting", "What the hub asked workspaces and has no answer to yet.", &self.0, sum(|runner| runner.asked.len() + runner.questions.len()));
    }

    /// The line that the runner of `id` opens, as the answer to its request. It takes the place of an older one, and is over
    /// when its caller may no longer act for the account.
    pub fn open(&self, id: &str, caller: &Caller, can: Abilities) -> Stream {
        let (id, place): (Arc<str>, _) = (id.into(), self.0.next.fetch_add(1, Ordering::Relaxed));
        let stream = self.0.kit.live.open().of(caller).keeping(Leaves { lines: self.clone(), id: Arc::clone(&id), place });
        let line = stream.line();
        let (before, again) = {
            let mut runners = self.runners();
            let runner = runners.entry(Arc::clone(&id)).or_insert_with(|| Runner {
                account: Arc::clone(&caller.account),
                open: None,
                heard: false,
                asked: HashMap::new(),
                questions: HashMap::new(),
            });
            let before = runner.open.replace(Open { place, line: line.clone(), can });
            let again = runner.asked.values().filter_map(|waiting| waiting.again.clone());
            (before, again.chain(runner.questions.values().filter_map(|waiting| waiting.again.clone())).collect::<Vec<_>>())
        };
        if let Some(before) = before {
            before.line.end();
        }
        for question in &again {
            line.tell(question);
        }
        let (lines, caller) = (self.clone(), caller.clone());
        self.heard(move |everyone| {
            if !lines.with(&id, |runner| runner.open.as_ref().is_some_and(|open| open.place == place)).unwrap_or(false) {
                return Ok(());
            }
            // Its right may have ended while it was let in.
            match caller.still(everyone) {
                Err(refusal) if !refusal.status().is_server_error() => line.end(),
                _ => lines.look_at(everyone, &id, true)?,
            }
            Ok(())
        });
        stream
    }

    /// Whether the runner is connected.
    #[must_use]
    pub fn is_open(&self, id: &str) -> bool {
        self.line(id).is_some()
    }

    /// Whether the runner is connected and said that it can do this.
    #[must_use]
    pub fn can(&self, id: &str, ability: Ability) -> bool {
        self.with(id, |runner| runner.open.as_ref().is_some_and(|open| open.can.has(ability))).unwrap_or(false)
    }

    /// Ends the line, for a runner that may not come back with the token it has.
    pub fn end(&self, id: &str) {
        let open = self.with(id, |runner| runner.open.as_ref().map(|open| (open.place, open.line.clone()))).flatten();
        if let Some((place, line)) = open {
            self.left(id, place);
            line.end();
        }
    }

    /// Tells the runner something, and waits for nothing. `false` when it is not connected.
    pub fn tell(&self, id: &str, trigger: Trigger) -> bool {
        if let Some(its) = &trigger.known_as {
            return self.line(id).map(|line| line.tell(&trigger.event(its))).is_some();
        }
        // A runner takes nothing without an id, and says how it went.
        self.ask(id, trigger).is_some()
    }

    /// Asks the runner to do something, of which it says how it went; `None` when it is not connected. A runner that leaves
    /// meanwhile may come back and say it, as long as there is time.
    pub fn ask(&self, id: &str, trigger: Trigger) -> Option<Asked> {
        let kit = &self.0.kit;
        let wait = trigger.within.unwrap_or_else(|| kit.tuning.wait("trigger", OUTCOME));
        let (says, said) = oneshot::channel();
        let (question, account) = self.put(id, &trigger, says, |runner| &mut runner.asked)?;
        let (done, outcome) = oneshot::channel();
        let asked = Asked { id: question.clone(), outcome, work: kit.work.clone() };
        let (lines, id): (_, Arc<str>) = (self.clone(), id.into());
        kit.work.stay(async move {
            let (outcome, going) = match timeout(wait, said).await {
                Ok(Ok(said)) => said,
                _ => {
                    lines.take(&id, &question, |runner| &mut runner.asked);
                    (Outcome::late(wait), lines.0.kit.work.going())
                }
            };
            if let Some(names) = trigger.pages {
                lines.0.kit.live.tell(&Topic::Account(account), &outcome.event(&question, trigger.kind, names));
            }
            let _ = done.send((outcome, going));
        });
        Some(asked)
    }

    /// Asks the runner something that it answers in a form of its own. That is over when it leaves.
    pub async fn ask_for<T: DeserializeOwned + Send + 'static>(&self, id: &str, trigger: Trigger) -> Result<T, Unanswered> {
        let (done, answer) = oneshot::channel();
        let takes: Takes = Box::new(move |given| {
            let read = given.and_then(|bytes| serde_json::from_slice(&bytes).map_err(|_| Unanswered::Unreadable));
            let is_read = read.is_ok();
            let _ = done.send(read);
            is_read
        });
        let (question, _) = self.put(id, &trigger, takes, |runner| &mut runner.questions).ok_or(Unanswered::Away)?;
        // Whoever asked may give up before.
        let _forgets = Forgets { lines: self, id, question };
        match timeout(trigger.within.unwrap_or(ANSWER), answer).await {
            Ok(answer) => answer.unwrap_or(Err(Unanswered::Away)),
            Err(_) => Err(Unanswered::TooSlow),
        }
    }

    /// Takes what a runner says about something it was [asked](Self::ask): the body of its request, and the answer to that.
    pub async fn take_outcome(&self, id: &str, question: &str, sent: Sent) -> Answer<Json<Value>> {
        let report: Report = sent.json(64 * 1024).await?;
        let says = self.take(id, question, |runner| &mut runner.asked);
        let says = says.ok_or_else(|| Refusal::missing("unknown_trigger", "no trigger with this id is waiting for an answer (it may have timed out)"))?;
        let _ = says.send((report.into(), self.0.kit.work.going()));
        Ok(Json(json!({ "ok": true })))
    }

    /// Gives the answer to a question of [`Self::ask_for`] to who asked. Whether it could be read; `None` when nobody waits
    /// for it.
    pub(crate) fn take_answer(&self, id: &str, question: &str, given: Result<Bytes, Unanswered>) -> Option<bool> {
        self.take(id, question, |runner| &mut runner.questions).map(|takes| takes(given))
    }

    /// Sends the question, and keeps who takes its answer; its id, and whose runner it is.
    fn put<T>(&self, id: &str, trigger: &Trigger, takes: T, among: impl FnOnce(&mut Runner) -> &mut HashMap<String, Waiting<T>>) -> Option<(String, Arc<str>)> {
        let question = trigger.known_as.clone().unwrap_or_else(secrets::random_id);
        let event = trigger.event(&question);
        let again = trigger.only_asks.then(|| event.clone());
        let (line, account) = self.with(id, |runner| {
            let line = runner.open.as_ref()?.line.clone();
            among(runner).insert(question.clone(), Waiting { again, takes });
            Some((line, Arc::clone(&runner.account)))
        })??;
        line.tell(&event);
        Some((question, account))
    }

    /// Who takes the answer to this question of this runner. That is over with it.
    fn take<T>(&self, id: &str, question: &str, among: impl FnOnce(&mut Runner) -> &mut HashMap<String, Waiting<T>>) -> Option<T> {
        self.with(id, |runner| among(runner).remove(question)).flatten().map(|waiting| waiting.takes)
    }

    fn line(&self, id: &str) -> Option<Line> {
        self.with(id, |runner| runner.open.as_ref().map(|open| open.line.clone())).flatten()
    }

    /// The line is over; if a newer one took its place, nothing else is.
    fn left(&self, id: &str, place: u64) {
        let unanswered = self.with(id, |runner| runner.open.take_if(|open| open.place == place).map(|_| std::mem::take(&mut runner.questions)));
        let Some(unanswered) = unanswered.flatten() else { return };
        for waiting in unanswered.into_values() {
            (waiting.takes)(Err(Unanswered::Away));
        }
        let (lines, id): (_, Arc<str>) = (self.clone(), id.into());
        self.heard(move |everyone| lines.look_at(everyone, &id, false));
    }

    /// Tells `hears` what is new about a runner since it was last told.
    fn look_at(&self, everyone: &Everyone<'_>, id: &Arc<str>, is_new: bool) -> Answer<()> {
        let Some((account, is_open, heard)) = self.with(id, |runner| (Arc::clone(&runner.account), runner.open.is_some(), runner.heard)) else { return Ok(()) };
        let how = match (heard, is_open) {
            (false, true) => How::Came,
            (true, true) if is_new => How::Again,
            (true, true) => How::Still,
            (true, false) => How::Left,
            (false, false) => return Ok(()),
        };
        (self.0.hears)(everyone, &Heard { id, account: &account, how })?;
        let (lines, id) = (self.clone(), Arc::clone(id));
        everyone.after(move || _ = lines.with(&id, |runner| runner.heard = is_open));
        Ok(())
    }

    /// All of them. That makes up for what could not be kept when it happened.
    async fn look_at_all(&self) -> Answer<()> {
        let ids: Vec<Arc<str>> = self.runners().keys().cloned().collect();
        for some in ids.chunks(AT_ONCE) {
            let (lines, some) = (self.clone(), some.to_vec());
            self.0.kit.change_all(move |everyone| some.iter().try_for_each(|id| lines.look_at(everyone, id, false))).await?;
        }
        Ok(())
    }

    /// Goes on by itself, also when nobody waits for it and the runtime ends.
    fn heard(&self, what: impl FnOnce(&Everyone<'_>) -> Answer<()> + Send + 'static) {
        let log = self.0.kit.log.clone();
        drop(self.0.kit.change_all(move |everyone| what(everyone).inspect_err(|error| log.warn("runner-not-kept", &[("error", error)]))));
    }

    /// Does something with the runner, if anything is known of it. One of whom nothing is left to know is forgotten.
    fn with<T>(&self, id: &str, what: impl FnOnce(&mut Runner) -> T) -> Option<T> {
        let mut runners = self.runners();
        let runner = runners.get_mut(id)?;
        let done = what(runner);
        if runner.open.is_none() && !runner.heard && runner.asked.is_empty() && runner.questions.is_empty() {
            runners.remove(id);
        }
        Some(done)
    }

    fn runners(&self) -> MutexGuard<'_, HashMap<Arc<str>, Runner>> {
        self.0.runners.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Its line is over when this is dropped.
struct Leaves {
    lines: Lines,
    id: Arc<str>,
    place: u64,
}

impl Drop for Leaves {
    fn drop(&mut self) {
        self.lines.left(&self.id, self.place);
    }
}

/// Nobody waits for the answer any more when this is dropped.
struct Forgets<'a> {
    lines: &'a Lines,
    id: &'a str,
    question: String,
}

impl Drop for Forgets<'_> {
    fn drop(&mut self) {
        drop(self.lines.take(self.id, &self.question, |runner| &mut runner.questions));
    }
}

//! What becomes of a job: whether it is taken, when it has its turn, and what the hub is told.
//!
//! A job comes from the hub. It waits, held by the day's limit or a pause, until it gets one of the two places. Then
//! the hub is told that it is accepted, and only when the hub took that does anything of it happen. How it ended is
//! kept until the hub knows.
//!
//! The desk does nothing itself: it knows neither Docker nor the hub's socket. It is told one thing after the other and
//! hands out what is to be done as [`Action`]s, in their order. Before anything happens that must not be forgotten, it
//! has written that down; while it cannot write, no job gets a place.

use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use indexmap::IndexMap;
use tilee_clock::{Clock, Time};
use tilee_log::Log;
use tilee_rules::addresses::Handle;
use tilee_rules::provisioning::{Code, Conflict, Delivery, End, Job, JobId, Kind, NoJob, Report, Step, WorkspaceToken};
use tokio::sync::watch;

use crate::hub::Answer;
use crate::settings::Settings;
use crate::state::{Deletion, Note, Removing, Slept, State, Took, Volume, Went, Why};

/// So many jobs run at once, or are about to.
const PLACES: usize = 2;
/// So many may wait. One more is refused.
const MOST_WAITING: usize = 64;
/// A hub that has its reasons gives a job again. One that never stops is refused after so many runs in a day.
const RUNS_OF_ONE_JOB: u32 = 3;
/// The hub takes a job for lost that it heard nothing of for two minutes, and writes it again at the next connection
/// alone. A job that waits longer than that for its copy gets one that way.
const TOO_LONG_FOR_A_COPY: Duration = Duration::from_secs(150);

const INTERRUPTED: &str = "interrupted by a restart";

/// How a job went.
pub(crate) type Outcome = Result<Done, Failed>;

#[derive(Debug)]
pub(crate) struct Done {
    pub message: String,
    /// The image that the workspace is made of, when there is one.
    pub image: Option<String>,
    pub went: Option<Went>,
}

#[derive(Debug)]
pub(crate) struct Failed {
    pub code: Code,
    pub message: String,
    pub image: Option<String>,
}

impl Failed {
    pub fn new(code: Code, message: impl Into<String>) -> Self {
        Self { code, message: message.into(), image: None }
    }
}

impl From<anyhow::Error> for Failed {
    fn from(error: anyhow::Error) -> Self {
        Self::new(Code::DockerError, format!("Docker could not be asked: {error:#}"))
    }
}

/// What is to be done after something was decided.
#[derive(Debug)]
pub(crate) enum Action {
    Tell(JobId, Report),
    /// Nothing is to be told of this job any more, also not what waits to be.
    Forget(JobId),
    Work(Job, Option<WorkspaceToken>),
    /// What the hub knows of this machine is no longer true.
    ShowInventory,
    /// The hub writes some things at a new connection alone. With the reason.
    ConnectAnew(String),
}

/// A job that has not ended.
pub(crate) struct Open {
    pub job: Job,
    /// Of the newest copy of a `create`. It is kept nowhere else, so that a restart loses it.
    pub token: Option<WorkspaceToken>,
    pub phase: Phase,
    /// By the administrator: past the day's limit and a pause, for one place.
    pub released: bool,
    pub since: Time,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Phase {
    /// The hub knows it. Until a moment that is known, or until the administrator says so.
    Held {
        why: Why,
        until: Option<Time>,
    },
    /// For the hub to write it again, with a token that is right.
    AwaitsCopy {
        since: Time,
    },
    /// For a place.
    Waiting,
    /// It has a place, and the hub is being told.
    Accepting,
    Running {
        since: Time,
        step: Option<Step>,
    },
}

impl Open {
    pub fn has_place(&self) -> bool {
        matches!(self.phase, Phase::Accepting | Phase::Running { .. })
    }

    /// Whether what runs of the machine's memory changes with it, so that only one of these may be under way.
    fn takes_memory(&self) -> bool {
        matches!(self.job.kind, Kind::Create | Kind::Start)
    }

    fn lacks_token(&self) -> bool {
        self.job.kind == Kind::Create && self.token.is_none()
    }

    fn accepted(&self) -> Report {
        Report::Accepted { token: self.token.as_ref().map(WorkspaceToken::mark) }
    }
}

pub(crate) struct Desk {
    settings: Arc<Settings>,
    clock: Clock,
    log: Log,
    /// For what the hub can cause as often as it likes.
    hub_log: Log,
    state: State,
    /// In the order in which they came.
    jobs: IndexMap<JobId, Open>,
    /// Whose volumes are being deleted. No job of that workspace gets a place meanwhile.
    deleting: watch::Sender<Option<Handle>>,
    /// Whether the state could be written the last time, or why not.
    written: Result<(), String>,
    changed: bool,
    stopping: bool,
    actions: Vec<Action>,
}

// The start, the state on disk and what goes out.
impl Desk {
    /// Goes on where the last one ended or was cut off. What a cut-off removal took has to be looked at first
    /// ([`Desk::cut_off`]); every other job that was running has ended with it.
    pub fn open(settings: Arc<Settings>, clock: Clock, log: Log, hub_log: Log) -> Result<Self> {
        let state = State::read(&settings.state_dir)?;
        let held = state.held.iter().filter(|held| state.accepted.iter().all(|accepted| accepted.job.id != held.job.id));
        let jobs = held.map(|held| {
            (held.job.id.clone(), Open { job: held.job.clone(), token: None, phase: Phase::Held { why: held.reason, until: None }, released: false, since: held.since })
        });
        let jobs = jobs.collect();
        let mut desk = Self { settings, clock, log, hub_log, state, jobs, deleting: watch::Sender::new(None), written: Ok(()), changed: false, stopping: false, actions: vec![] };
        desk.give_up_old_ends();
        desk.tell_what_ended();
        for (id, off) in desk.jobs.values().filter_map(|open| Some((open.job.id.clone(), desk.settings.switched_off(open.job.kind)?))).collect::<Vec<_>>() {
            desk.end(&id, Err(Failed::new(Code::InvalidJob, format!("{off} It was held from before."))));
        }
        Ok(desk)
    }

    fn tell_what_ended(&mut self) {
        let now = self.clock.now();
        let ended: Vec<_> = self
            .state
            .accepted
            .iter()
            .filter(|accepted| accepted.end().is_some() || accepted.removing.is_none())
            .map(|accepted| (accepted.job.clone(), accepted.end().cloned()))
            .collect();
        for (job, end) in ended {
            let event = if end.is_some() { "job.end-untold" } else { "job.interrupted" };
            let end = end.unwrap_or_else(|| {
                let end = End::new(Some(Code::DockerError), INTERRUPTED, &self.settings.image);
                self.change().ends(&job, &end, now);
                end
            });
            self.log.warn(event, &[("id", &job.id), ("type", &job.kind), ("handle", &job.handle), ("code", &code(&end))]);
            self.tell(&job.id, Report::Ended(end));
        }
    }

    pub fn state(&self) -> &State {
        &self.state
    }

    /// The state, to change something in it. It is written before anything is done that was decided with it.
    pub fn change(&mut self) -> &mut State {
        self.changed = true;
        &mut self.state
    }

    /// Writes the state now, before something that may not be forgotten.
    pub fn save(&mut self) -> Result<(), Failed> {
        self.state.held = self.jobs.values().filter_map(Open::as_held).collect();
        let now = self.clock.now();
        let written = self.state.write(&self.settings.state_dir, now).map_err(|error| error.to_string());
        match (&self.written, &written) {
            (Ok(()), Err(error)) => {
                self.log.error("state.save-failed", &[("error", error), ("message", &"it gives no job a place and deletes no volume until its state can be written again")])
            }
            (Err(_), Ok(())) => self.log.info("state.saved-again", &[("message", &"its state can be written again; jobs go on")]),
            _ => {}
        }
        self.changed = written.is_err();
        self.written = written;
        self.written.clone().map_err(|error| Failed::new(Code::DockerError, format!("Not run: the provisioner cannot write its state ({error}).")))
    }

    /// Why the state cannot be written, while it cannot.
    pub(crate) fn is_not_written(&self) -> Option<&str> {
        self.written.as_ref().err().map(String::as_str)
    }

    /// Ends every time that somebody was at the desk: free places are given, what changed is written, and what is to be
    /// done now is handed out.
    pub fn settle(&mut self) -> Vec<Action> {
        if self.written.is_err() {
            _ = self.save();
        }
        self.give_places();
        if self.changed {
            _ = self.save();
        }
        std::mem::take(&mut self.actions)
    }

    /// What the hub knows of this machine is no longer true.
    pub(crate) fn inventory_changed(&mut self) {
        self.actions.push(Action::ShowInventory);
    }

    fn tell(&mut self, id: &JobId, report: Report) {
        self.actions.push(Action::Tell(id.clone(), report));
    }
}

// Jobs come, and wait.
impl Desk {
    /// A job as the hub wrote it.
    pub(crate) fn deliver(&mut self, delivered: Result<Delivery, NoJob>) {
        if self.stopping {
            return;
        }
        let Delivery { job, token } = match delivered {
            Ok(delivery) => delivery,
            Err(NoJob { id: None, reason }) => return self.hub_log.warn("job.invalid", &[("reason", &reason)]),
            Err(NoJob { id: Some(id), reason }) if self.jobs.contains_key(&id) => {
                let reason = format!("a job of this id is going; this copy is ignored: {reason}");
                return self.hub_log.warn("job.conflicting", &[("id", &id), ("reason", &reason)]);
            }
            Err(NoJob { id: Some(id), reason }) => {
                self.hub_log.warn("job.invalid", &[("id", &id), ("reason", &reason)]);
                let end = self.end_of(&Err(Failed::new(Code::InvalidJob, format!("Refused: {reason}."))));
                return self.tell(&id, Report::Ended(end));
            }
        };
        match self.jobs.get(&job.id) {
            Some(open) if open.job == job => self.copy(&job.id, token),
            Some(open) => {
                let failed = Failed::new(Code::InvalidJob, format!("Refused: the id {} is the {} of {}; an id is one job for good.", job.id, open.job.kind, open.job.handle));
                self.refuse(&job, failed);
            }
            None => match self.may_come(&job) {
                Err(failed) => self.refuse(&job, failed),
                Ok(()) => {
                    let again = self.state.ran(&job.id);
                    self.hub_log.info("job.received", &[("id", &job.id), ("type", &job.kind), ("handle", &job.handle), ("again", &again)]);
                    let id = job.id.clone();
                    self.jobs.insert(id.clone(), Open { job, token, phase: Phase::Waiting, released: false, since: self.clock.now() });
                    self.line_up(&id, false);
                }
            },
        }
    }

    /// Whether a job is taken at all.
    fn may_come(&self, job: &Job) -> Result<(), Failed> {
        let (state, now) = (&self.state, self.clock.now());
        if self.cut_off().any(|(cut_off, _)| cut_off.id == job.id) {
            return Err(Failed::new(
                Code::Busy,
                "Refused for now: an earlier run of this job was cut off by a restart, and what it took is still being looked at; its end is told first.",
            ));
        }
        if let Some(other) = state.other_of_id(job, now) {
            return Err(Failed::new(Code::InvalidJob, format!("Refused: the id {} was the {} of {}; an id is one job for good.", job.id, other.kind, other.handle)));
        }
        if let Some(off) = self.settings.switched_off(job.kind) {
            return Err(Failed::new(Code::InvalidJob, off));
        }
        // The hub writes none of them again once it was accepted, and twice does no more than once.
        if job.kind.is_sleep() && state.slept_already(job, now) {
            return Err(Failed::new(Code::Busy, format!("Refused: this {} ran already; an id runs once.", job.kind)));
        }
        let runs = state.runs(job, now);
        if runs >= RUNS_OF_ONE_JOB {
            return Err(Failed::new(Code::Busy, format!("Refused: this job ran {runs} times in the last 24 hours already; the hub keeps sending it.")));
        }
        let waiting = self.jobs.values().filter(|open| !matches!(open.phase, Phase::Running { .. })).count();
        if waiting >= MOST_WAITING {
            return Err(Failed::new(Code::Busy, format!("Refused: {waiting} jobs wait or are held already.")));
        }
        Ok(())
    }

    fn refuse(&mut self, job: &Job, failed: Failed) {
        let end = self.end_of(&Err(failed));
        log_end(&self.hub_log, job, &end);
        self.tell(&job.id, Report::Ended(end));
    }

    /// The hub wrote a job again. Until it is accepted, the newer copy counts with its token.
    fn copy(&mut self, id: &JobId, token: Option<WorkspaceToken>) {
        let Some(open) = self.jobs.get_mut(id) else { return };
        if matches!(open.phase, Phase::Running { .. }) {
            // The token of a script never changes under it.
            let reason = "the hub accepted this job already and writes it no more; this copy is ignored";
            return self.hub_log.warn("job.copy-ignored", &[("id", id), ("reason", &reason)]);
        }
        self.hub_log.info("job.received", &[("id", id), ("type", &open.job.kind), ("handle", &open.job.handle), ("again", &true), ("phase", &open.phase.name())]);
        open.token = token;
        if open.phase != Phase::Accepting {
            return self.line_up(id, true);
        }
        // It keeps its place, and what the hub is told names this copy.
        let accepted = open.accepted();
        self.tell(id, accepted);
    }

    /// Decides what a job waits for. `retell`: the hub wrote it anew, so it does not know that the job is held.
    fn line_up(&mut self, id: &JobId, retell: bool) {
        let Some(open) = self.jobs.get(id) else { return };
        let phase = if open.lacks_token() { Phase::AwaitsCopy { since: self.clock.now() } } else { Phase::Waiting };
        match self.pass(id) {
            Err((why, until)) => self.hold(id, why, until, retell),
            Ok(()) => self.jobs[id].phase = phase,
        }
    }

    /// Whether a job may have its turn now. If so, a `create` or a `remove` counts toward its day's limit from this
    /// moment, so that never more of them than the limit begin within any 24 hours.
    fn pass(&mut self, id: &JobId) -> Result<(), (Why, Option<Time>)> {
        if self.state.paused && !self.jobs[id].released {
            return Err((Why::Pause, None));
        }
        self.count(id).map_err(|until| (Why::Window, until))
    }

    fn count(&mut self, id: &JobId) -> Result<(), Option<Time>> {
        let Open { job, released, .. } = &self.jobs[id];
        let Some(limit) = self.settings.per_day(job.kind) else { return Ok(()) };
        self.changed = true;
        self.state.count(job, (!released).then_some(limit), self.clock.now())
    }

    fn hold(&mut self, id: &JobId, why: Why, until: Option<Time>, retell: bool) {
        let phase = Phase::Held { why, until };
        let open = &mut self.jobs[id];
        let is_new = open.phase != phase;
        open.phase = phase;
        if is_new {
            self.state.uncount(&open.job);
            self.changed = true;
            let when = until.map_or_else(|| "released by the administrator".into(), |until| until.to_string());
            self.hub_log.info("job.held", &[("id", id), ("type", &open.job.kind), ("handle", &open.job.handle), ("reason", &why), ("until", &when)]);
        }
        if is_new || retell {
            self.tell(id, Report::Held { until });
        }
    }

    /// Gives the free places to the jobs that wait for one, the oldest first.
    fn give_places(&mut self) {
        while !self.stopping
            && self.written.is_ok()
            && let Some(id) = self.next()
        {
            if let Err((why, until)) = self.pass(&id) {
                self.hold(&id, why, until, false);
                continue;
            }
            let job = &self.jobs[&id].job;
            if job.kind.is_sleep()
                && let Err(message) = self.state.count_place(job, self.clock.now())
            {
                self.end(&id, Err(Failed::new(Code::Busy, message)));
                continue;
            }
            // Before the hub hears of it: a program that is killed after the hub's yes forgets no count.
            if self.save().is_err() {
                return;
            }
            let open = &mut self.jobs[&id];
            open.phase = Phase::Accepting;
            let accepted = open.accepted();
            self.tell(&id, accepted);
        }
    }

    fn next(&self) -> Option<JobId> {
        let placed: Vec<&Open> = self.jobs.values().filter(|open| open.has_place()).collect();
        if placed.len() >= PLACES {
            return None;
        }
        let memory_is_taken = placed.iter().any(|open| open.takes_memory());
        let is_busy = |handle: &Handle| placed.iter().any(|open| open.job.handle == *handle) || self.deleting.borrow().as_ref() == Some(handle);
        let next = self.jobs.values().find(|open| open.phase == Phase::Waiting && !is_busy(&open.job.handle) && !(memory_is_taken && open.takes_memory()));
        next.map(|open| open.job.id.clone())
    }
}

// What the hub answers, and how jobs end.
impl Desk {
    /// A new connection to the hub. What it holds it writes again now, and forgets what it was told of that before.
    pub fn connected(&mut self) {
        self.inventory_changed();
        let held = self.jobs.values().filter_map(|open| match open.phase {
            Phase::Held { until, .. } => Some(Action::Tell(open.job.id.clone(), Report::Held { until })),
            _ => None,
        });
        self.actions.extend(held);
    }

    /// The hub's answer to a report of a job.
    pub fn answered(&mut self, id: &JobId, report: &Report, answer: &Answer) {
        let open = self.jobs.get(id);
        match report {
            Report::Held { .. } if open.is_some_and(|open| matches!(open.phase, Phase::Held { .. })) => {
                if answer.job_is_over() {
                    self.forget(id, "the hub has ended it or does not know it");
                } else if answer.is(Conflict::AlreadyAccepted) {
                    // To run it on the hub's word would go past the limit or the pause that hold it.
                    self.end(id, Err(Failed::new(Code::Busy, "Refused: the hub took this job for accepted while it was held here, so it was not run. Queue it anew.")));
                }
            }
            // The answer to an older copy decides nothing.
            Report::Accepted { .. } if open.is_some_and(|open| open.phase == Phase::Accepting && open.accepted() == *report) => self.accepted(id, answer),
            Report::Ended(end) => {
                let Some(kind) = self.state.end_is_known(id, end) else { return };
                // Starts and stops come often: written with the next change. Told once more after a kill before that,
                // the hub knows it already.
                self.changed |= !kind.is_sleep();
                if answer.is(Conflict::NotAccepted) {
                    self.actions.push(Action::ConnectAnew(format!("the end of {id} was answered not_accepted")));
                }
            }
            _ => {}
        }
    }

    fn accepted(&mut self, id: &JobId, answer: &Answer) {
        let now = self.clock.now();
        let open = &mut self.jobs[id];
        let job = open.job.clone();
        if answer.is(Conflict::StaleToken) {
            // The place is free again, and a release was for this one place.
            (open.phase, open.released) = (Phase::AwaitsCopy { since: now }, false);
            let message = "the hub has a newer copy of this job; it starts with that one";
            return self.hub_log.warn("job.stale-token", &[("id", id), ("type", &job.kind), ("handle", &job.handle), ("message", &message)]);
        }
        if !answer.is_ok() {
            return self.forget(id, &format!("the hub refused its acceptance ({} {})", answer.status, answer.code));
        }
        self.change().accept(&job, now);
        self.log.info("job.accepted", &[("id", id), ("type", &job.kind), ("handle", &job.handle)]);
        if self.stopping {
            return self.end(id, Err(Failed::new(Code::DockerError, INTERRUPTED)));
        }
        // The hub may have taken its time, and the job that was counted then counts no more.
        if self.count(id).is_err() {
            let limit = self.settings.per_day(job.kind).unwrap_or_default();
            let what = if job.kind == Kind::Create { "creates" } else { "removals" };
            let message = format!(
                "Not started: the hub took its acceptance only after its count for the day had run out, and the day's limit of {limit} {what} in 24 hours has no room now. Queue it anew."
            );
            return self.end(id, Err(Failed::new(Code::Busy, message)));
        }
        let run = self.change().begins(&job, now);
        self.jobs[id].phase = Phase::Running { since: now, step: None };
        if let Err(failed) = self.save() {
            return self.end(id, Err(failed));
        }
        self.log.info("job.started", &[("id", id), ("type", &job.kind), ("handle", &job.handle), ("run", &run)]);
        let token = self.jobs[id].token.clone();
        self.actions.push(Action::Work(job, token));
    }

    /// How far the making of a workspace is.
    pub fn step(&mut self, id: &JobId, now_at: Step) {
        let Some(open) = self.jobs.get_mut(id) else { return };
        if let Phase::Running { step, .. } = &mut open.phase {
            *step = Some(now_at);
        }
        self.log.info("job.step", &[("id", id), ("type", &open.job.kind), ("handle", &open.job.handle), ("step", &now_at)]);
        self.tell(id, Report::Step(now_at));
    }

    /// The end of a job, whether it ran or not.
    pub fn end(&mut self, id: &JobId, outcome: Outcome) {
        let Some(open) = self.jobs.shift_remove(id) else { return };
        let (job, now) = (open.job, self.clock.now());
        let ran = matches!(open.phase, Phase::Running { .. });
        let end = self.end_of(&outcome);
        let state = self.change();
        state.uncount(&job);
        state.ends(&job, &end, now);
        if ran && job.kind.is_sleep() {
            let note = match &outcome {
                Ok(done) => done.went.map(Note::Went),
                Err(failed) => Some(Note::Failed(failed.code)),
            };
            state.sleep.record.push(Slept { at: now, kind: job.kind, handle: job.handle.clone(), job: job.id.clone(), ok: end.ok, note });
        }
        log_end(if ran { &self.log } else { &self.hub_log }, &job, &end);
        self.tell(id, Report::Ended(end));
        if ran {
            self.inventory_changed();
        }
    }

    fn end_of(&self, outcome: &Outcome) -> End {
        let (code, message, image) = match outcome {
            Ok(done) => (None, &done.message, &done.image),
            Err(failed) => (Some(failed.code), &failed.message, &failed.image),
        };
        End::new(code, message, image.as_deref().unwrap_or(&self.settings.image))
    }

    /// The hub has no such job any more. It does not run.
    fn forget(&mut self, id: &JobId, reason: &str) {
        let Some(open) = self.jobs.shift_remove(id) else { return };
        self.change().uncount(&open.job);
        self.hub_log.info("job.forgotten", &[("id", id), ("type", &open.job.kind), ("handle", &open.job.handle), ("reason", &reason)]);
        self.actions.push(Action::Forget(id.clone()));
    }

    /// Looks at everything that time alone changes.
    pub fn tick(&mut self) {
        self.give_up_old_ends();
        let held: Vec<_> = self.jobs.values().filter(|open| matches!(open.phase, Phase::Held { why: Why::Window, .. })).map(|open| open.job.id.clone()).collect();
        held.iter().for_each(|id| self.line_up(id, false));
        let long_ago = self.clock.now() - TOO_LONG_FOR_A_COPY;
        if self.jobs.values().any(|open| matches!(open.phase, Phase::AwaitsCopy { since } if since < long_ago)) {
            self.actions.push(Action::ConnectAnew("a job waits for a newer copy, which the hub writes at a new connection".into()));
        }
    }

    fn give_up_old_ends(&mut self) {
        let given_up = self.state.give_up_ends(self.clock.now());
        self.changed |= !given_up.is_empty();
        for job in given_up {
            let reason = "the hub did not take its end within an hour; its inventory says what runs";
            self.hub_log.warn("job.end-given-up", &[("id", &job.id), ("type", &job.kind), ("handle", &job.handle), ("reason", &reason)]);
            self.actions.push(Action::Forget(job.id));
        }
    }

    /// From now on nothing starts. What runs may end.
    pub fn stop(&mut self) {
        self.stopping = true;
    }
}

// Removals, which may be cut off.
impl Desk {
    /// Writes down what a removal is about to take, before it does.
    pub fn removes(&mut self, id: &JobId, removing: Removing) -> Result<(), Failed> {
        let Some(accepted) = self.state.accepted(id) else { return Err(Failed::new(Code::DockerError, INTERRUPTED)) };
        accepted.removing = Some(removing);
        let saved = self.save();
        if saved.is_err()
            && let Some(accepted) = self.state.accepted(id)
        {
            accepted.removing = None;
        }
        saved
    }

    /// What a removal took, however it ended.
    pub(crate) fn has_taken(&mut self, job: &Job, gone: Vec<String>, at: Time) {
        let state = self.change();
        if let Some(accepted) = state.accepted(&job.id) {
            accepted.removing = None;
        }
        if !gone.is_empty() {
            state.took(Took::Removal, &job.handle, &job.id, gone, at);
        }
    }

    /// The removals that were cut off, each with what it was to take. Their end is told once that was looked at.
    pub(crate) fn cut_off(&self) -> impl Iterator<Item = (&Job, &Removing)> {
        let cut_off = self.state.accepted.iter().filter(|accepted| accepted.end().is_none() && !self.jobs.contains_key(&accepted.job.id));
        cut_off.filter_map(|accepted| Some((&accepted.job, accepted.removing.as_ref()?)))
    }

    /// What a removal that was cut off had taken.
    pub(crate) fn had_taken(&mut self, job: &Job, at: Time, gone: Vec<String>) {
        let said = if gone.is_empty() { "it had removed nothing".into() } else { format!("before that it had removed {}", gone.join(" and ")) };
        let end = End::new(Some(Code::DockerError), &format!("{INTERRUPTED}; {said}."), &self.settings.image);
        self.log.warn("job.interrupted", &[("id", &job.id), ("type", &job.kind), ("handle", &job.handle), ("code", &code(&end)), ("removed", &gone.join(","))]);
        self.has_taken(job, gone, at);
        let now = self.clock.now();
        self.change().ends(job, &end, now);
        self.tell(&job.id, Report::Ended(end));
    }
}

// The deletion of volumes: no job of their workspace has a place meanwhile.
impl Desk {
    /// The deletion of a workspace's volumes, if it may begin now.
    pub fn begin_deletion(&mut self, handle: &Handle) -> Option<Deletion> {
        if self.stopping || self.written.is_err() || self.jobs.values().any(|open| open.job.handle == *handle) {
            return None;
        }
        let deletion = self.state.deletion(handle)?.clone();
        self.deleting.send_replace(Some(handle.clone()));
        Some(deletion)
    }

    /// Writes down that a volume goes, right before it does: gone after a kill, it is known to have been deleted. False
    /// when it may not go.
    pub(crate) fn is_about_to_delete(&mut self, deletion: &Deletion, volume: &Volume) -> bool {
        let now = self.clock.now();
        if !self.state.mark(deletion, volume, Some(now)) {
            return false;
        }
        let saved = self.save().is_ok();
        if !saved {
            self.state.mark(deletion, volume, None);
        }
        saved
    }

    /// `again_at`: what is left of it is tried again then.
    pub fn end_deletion(&mut self, deletion: &Deletion, again_at: Option<Time>) {
        self.deleting.send_replace(None);
        if let Some(again_at) = again_at
            && let Some(left) = self.change().same_deletion(deletion)
        {
            left.delete_at = again_at;
        }
    }

    /// Whose volumes are being deleted, now and from now on.
    pub fn deleting(&self) -> watch::Receiver<Option<Handle>> {
        self.deleting.subscribe()
    }
}

// The administrator.
impl Desk {
    pub fn jobs(&self) -> impl Iterator<Item = &Open> {
        self.jobs.values()
    }

    pub fn job(&self, id: &JobId) -> Option<&Open> {
        self.jobs.get(id)
    }

    /// Holds every job that has no place, those too that the day's limit holds. False when it was paused already.
    pub fn pause(&mut self) -> bool {
        if self.state.paused {
            return false;
        }
        self.change().paused = true;
        let waiting: Vec<_> = self.jobs.values().filter(|open| !open.released && !open.has_place()).map(|open| open.job.id.clone()).collect();
        waiting.iter().for_each(|id| self.hold(id, Why::Pause, None, false));
        true
    }

    /// Lets the jobs that the pause held go on, and says how many. None when there was no pause.
    pub fn resume(&mut self) -> Option<usize> {
        if !self.state.paused {
            return None;
        }
        self.change().paused = false;
        let held: Vec<_> = self.jobs.values().filter(|open| matches!(open.phase, Phase::Held { why: Why::Pause, .. })).map(|open| open.job.id.clone()).collect();
        held.iter().for_each(|id| self.line_up(id, false));
        Some(held.len())
    }

    /// Lets a held job have the next free place, past the day's limit and the pause.
    pub fn release(&mut self, id: &JobId) {
        let Some(open) = self.jobs.get_mut(id) else { return };
        open.released = true;
        self.log.info("job.released", &[("id", id), ("type", &open.job.kind), ("handle", &open.job.handle)]);
        self.line_up(id, false);
    }
}

impl Open {
    fn as_held(&self) -> Option<crate::state::Held> {
        match self.phase {
            Phase::Held { why, .. } => Some(crate::state::Held { job: self.job.clone(), since: self.since, reason: why }),
            _ => None,
        }
    }
}

impl Phase {
    fn name(self) -> &'static str {
        match self {
            Self::Held { .. } => "held",
            Self::AwaitsCopy { .. } => "stale",
            Self::Waiting => "pending",
            Self::Accepting => "accepting",
            Self::Running { .. } => "running",
        }
    }
}

fn code(end: &End) -> String {
    end.code.map_or_else(|| "null".into(), |code| code.to_string())
}

fn log_end(log: &Log, job: &Job, end: &End) {
    let write = if end.ok { Log::info } else { Log::warn };
    write(log, "job.done", &[("id", &job.id), ("type", &job.kind), ("handle", &job.handle), ("ok", &end.ok), ("code", &code(end)), ("message", &end.message)]);
}

#[cfg(test)]
mod tests;

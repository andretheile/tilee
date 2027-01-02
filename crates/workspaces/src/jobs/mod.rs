//! What is done to the workspaces on the server's machines: a container is made, started, stopped or removed.
//!
//! The hub has no right over containers. On each machine a provisioner holds a line to the hub, is given one job after the
//! other on it, and says how each goes. Nothing here waits for it: a job is a row, and [`Jobs::go_on`] does whatever is due
//! for all of them, after everything that happens and every few seconds. So it makes no difference when the hub was
//! restarted, or what of all this it missed.
//!
//! | A job is | until | and then |
//! |---|---|---|
//! | `queued` | the provisioner of its machine has a line | it is `sent` |
//! | `queued`, for a new workspace that no machine had memory for | one says that it has | it is `sent` there |
//! | `sent` | that accepts it, or says that it is `held` for a while | after 2 minutes, `queued` for its next line |
//! | `accepted` | that says how it ended, `done` or `failed` | after 10 minutes it failed |
//! | `done`, for a new workspace | its runner connects, which makes it ready | after 3 minutes it failed |
//!
//! A new workspace gets its token at the moment at which its job is sent, and another one each time that is sent again. So
//! a job is never sent again once it was accepted, and only the one who has the newest token can accept it.

mod job;

use std::collections::{HashMap, HashSet};
use std::fmt::Display;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::live::{Event, Line, Stream};
use tilee_kit::{Answer, Everyone, Kit, Refusal, Time, secrets};
use tilee_mail::Post;
use tilee_rules::mails::{self, Mail};
use tilee_rules::provisioning::{self, Code, Conflict, Delivery, End, Inventory, Kind, Report, Workspace};
use tilee_storage::{Outcome, Profile, WorkspaceMode};

use crate::machines::{self, Machines, Open, Placed};
use crate::tokens::Tokens;
use crate::{Ended, Lines, MovedToHub, RequestEnded, SetupChanged, bell, holds, leaving};

pub(crate) use job::{Job, LEFT_SOMETHING, NO_CONNECT, State};

/// How often it is looked whether something is due.
const LOOKS: Duration = Duration::from_secs(5);
/// A workspace that took longer than this is mailed about, as its person was told that it would be.
const LONG: Duration = Duration::from_secs(2 * 60);
/// How long somebody's request for a workspace waits.
const REQUEST: Duration = Duration::from_secs(24 * 60 * 60);

/// News: a start or a stop of the workspace of `handle` is further than before, or over.
#[derive(Clone)]
pub(crate) struct Moved {
    pub handle: String,
}

/// News: a machine said what it has.
#[derive(Clone)]
pub(crate) struct Listed {
    pub machine: String,
}

/// What becomes of a workspace whose account is being deleted.
pub(crate) enum Removing {
    /// It was never made.
    Nothing,
    /// Something is still done to it, which ends by itself. Whoever asks again hears what then.
    Later,
    /// The job of this id removes it.
    With(String),
}

/// A workspace on a machine, as that said last.
pub(crate) struct Placement {
    pub machine: String,
    pub handle: String,
    /// Whether its machine starts and stops it.
    pub can_sleep: bool,
    pub is_running: bool,
}

/// All jobs. Clones are the same ones.
#[derive(Clone)]
pub(crate) struct Jobs(Arc<Inner>);

struct Inner {
    kit: Arc<Kit>,
    lines: Lines,
    tokens: Tokens,
    post: Post,
    waits: Waits,
    /// Only used on the directory's thread, so that it changes in the same order as what is kept.
    memory: Mutex<Memory>,
    next: AtomicU64,
}

/// How long a job may be what it is.
struct Waits {
    sent: Duration,
    accepted: Duration,
    /// For a workspace that is made, without its runner.
    connect: Duration,
    /// Before it is tried again.
    again: Duration,
}

#[derive(Default)]
struct Memory {
    machines: Machines,
    jobs: HashMap<String, Remembered>,
}

/// What is known of a job that goes on, and is found out again after a restart.
#[derive(Default)]
struct Remembered {
    /// The line on which it was sent. It is not sent there again, unless it failed in between.
    on: Option<u64>,
    /// The machines that had no room for it, as far as they said nothing else since.
    without: HashSet<String>,
    /// It was said that it waits for its workspace's archive.
    is_held: bool,
}

/// Why a job did not end well.
#[derive(Clone, Copy)]
enum Why {
    /// As its provisioner says it, or would.
    Said(Code),
    NotNeeded,
    /// Its provisioner said nothing more of it.
    Timeout,
    /// The runner of the workspace that it made did not come.
    NoConnect,
}

impl Why {
    const fn word(self) -> &'static str {
        match self {
            Self::Said(code) => code.as_str(),
            Self::NotNeeded => "not_needed",
            Self::Timeout => "timeout",
            Self::NoConnect => NO_CONNECT,
        }
    }
}

/// Where the workspace of an account is, for its person and for those who run the server.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "WorkspaceSetup")]
pub struct Setup {
    pub state: SetupState,
    /// How far it is while it is made.
    pub step: Option<String>,
    /// When the hub was first to have it made.
    pub requested_at: Option<Time>,
    /// Since when it is so, if that is known.
    pub since: Option<Time>,
    /// What its person is told when it could not be made, and never why.
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message_said: Option<tilee_rules::said::Said>,
    /// It was made, and its runner did not reach the hub: something on the server stands between them, most often a firewall.
    /// Until the runner comes, also while it is made once more.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub is_unreached: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "WorkspaceSetupState")]
pub enum SetupState {
    /// Nobody has begun to make one.
    None,
    Queued,
    Making,
    /// It is made, and its runner has not come yet.
    Starting,
    Ready,
    Failed,
}

impl SetupState {
    pub(crate) const fn since(self, since: Option<Time>) -> Setup {
        Setup { state: self, step: None, requested_at: None, since, message: None, message_said: None, is_unreached: false }
    }
}

impl Jobs {
    pub fn new(kit: &Arc<Kit>, lines: &Lines, tokens: &Tokens, post: &Post) -> Self {
        let wait = |name, seconds| kit.tuning.wait(name, Duration::from_secs(seconds));
        let waits = Waits { sent: wait("job-sent", 2 * 60), accepted: wait("job-accepted", 10 * 60), connect: wait("job-connect", 3 * 60), again: wait("job-retry", 60) };
        let inner = Inner { kit: Arc::clone(kit), lines: lines.clone(), tokens: tokens.clone(), post: post.clone(), waits, memory: Mutex::default(), next: AtomicU64::new(0) };
        let jobs = Self(Arc::new(inner));
        // What was due while no hub was there is done at once.
        jobs.later(Self::look);
        let all = jobs.clone();
        kit.work.every("provisioning", LOOKS, move || {
            let (all, kit) = (all.clone(), Arc::clone(&all.0.kit));
            async move { kit.change_all(move |everyone| all.look(everyone)).await }
        });
        jobs
    }

    /// Looks what an operator's command, another process, did to the machines, and does whatever is due.
    fn look(&self, everyone: &Everyone<'_>) -> Answer<()> {
        let mut now = self.at(everyone);
        now.memory.machines.look(everyone)?;
        now.go_on()
    }

    /// Has a workspace made for an account whose workspace is the server's to make.
    pub fn make(&self, everyone: &Everyone<'_>, account: &Profile) -> Answer<()> {
        self.queued(everyone, account, &Job::queue(everyone, account)?)
    }

    /// Makes a workspace for a person who asks for one, if there is a place left: within a day, or not at all
    /// ([`RequestEnded`]).
    pub fn request(&self, everyone: &Everyone<'_>, person: &Profile, places: i64) -> Answer<Outcome<()>> {
        let job = Job::new_id();
        if let Err(why) = everyone.request(&person.id, places, &job, everyone.now() + REQUEST)? {
            return Ok(Err(why));
        }
        self.queued(everyone, person, &job).map(Ok)
    }

    /// Tries again to make the workspace of an account; the id of the job. `None` when the last try has not failed.
    pub(crate) fn make_again(&self, everyone: &Everyone<'_>, account: &Profile) -> Answer<Option<String>> {
        let Some(job) = Job::queue_again(everyone, account)? else { return Ok(None) };
        self.queued(everyone, account, &job)?;
        Ok(Some(job))
    }

    fn queued(&self, everyone: &Everyone<'_>, account: &Profile, job: &str) -> Answer<()> {
        self.0.kit.log.info("provision.queued", &[("job", &job), ("account", &format_args!("@{}", account.handle))]);
        let mut now = self.at(everyone);
        now.changed(&account.handle)?;
        now.go_on()
    }

    /// Where the workspace of an account is, if the hub ever was to have one made for it.
    pub fn setup(&self, everyone: &Everyone<'_>, account: &Profile) -> Answer<Option<Setup>> {
        let jobs = Job::that_made(everyone, account)?;
        let (Some(first), Some(last)) = (jobs.first(), jobs.last()) else { return Ok(None) };
        let state = match last.state {
            _ if last.ready_at.is_some() => SetupState::Ready,
            State::Queued | State::Sent | State::Held => SetupState::Queued,
            State::Accepted => SetupState::Making,
            State::Done => SetupState::Starting,
            State::Failed => SetupState::Failed,
        };
        let since = state.since(last.ready_at.or(Some(last.since)));
        let mut setup = Setup { requested_at: Some(first.created_at), is_unreached: state != SetupState::Ready && last.did_not_connect(), ..since };
        if state == SetupState::Making {
            setup.step.clone_from(&last.step);
        }
        if state == SetupState::Failed {
            let sentence = tilee_rules::say!("workspace.failed");
            (setup.message, setup.message_said) = (Some(sentence.text), sentence.said);
        }
        Ok(Some(setup))
    }

    /// Has the workspace of `handle` started or stopped; the id of the job, or the one that goes on with it already. Whoever
    /// wants to know how it goes hears [`Moved`].
    pub fn queue(&self, everyone: &Everyone<'_>, handle: &str, kind: Kind) -> Answer<Result<String, Job>> {
        if let Some(open) = Job::open(everyone, handle)? {
            return Ok(Err(open));
        }
        self.queue_on(everyone, handle, kind, None).map(Ok)
    }

    fn queue_on(&self, everyone: &Everyone<'_>, handle: &str, kind: Kind, machine: Option<&str>) -> Answer<String> {
        let id = Job::queue_other(everyone, handle, kind, machine)?;
        self.0.kit.log.info("provision.queued", &[("job", &id), ("type", &kind), ("account", &format_args!("@{handle}"))]);
        self.at(everyone).go_on()?;
        Ok(id)
    }

    /// Has the workspace of `handle` removed, whose account is being deleted, and nothing else done to it any more.
    /// `was_there`: its runner connected once.
    pub fn remove(&self, everyone: &Everyone<'_>, handle: &str, was_there: bool) -> Answer<Removing> {
        match Job::open(everyone, handle)? {
            Some(job) if job.kind == Kind::Remove => return Ok(Removing::With(job.id)),
            Some(job) if job.state == State::Accepted => return Ok(Removing::Later),
            _ => {}
        }
        let began = Job::that_began(everyone, handle)?;
        Job::forget(everyone, handle)?;
        if began.is_none() && !was_there {
            return Ok(Removing::Nothing);
        }
        let machine = began.and_then(|job| job.machine);
        self.queue_on(everyone, handle, Kind::Remove, machine.as_deref()).map(Removing::With)
    }

    /// When the files go of the workspace of `handle`, which was removed `since` then, if its machine said so.
    pub(crate) fn files_go(&self, everyone: &Everyone<'_>, handle: &str, since: Time) -> Option<Time> {
        self.at(everyone).memory.machines.files_go(handle, since)
    }

    /// Whether the provisioner of this machine is connected.
    pub fn is_connected(&self, everyone: &Everyone<'_>, machine: &str) -> bool {
        self.at(everyone).memory.machines.line(machine).is_some()
    }

    /// Ends a start or a stop that nobody accepted yet, so that it is never done. `false` when it is too late for that.
    pub fn take_back(&self, everyone: &Everyone<'_>, id: &str) -> Answer<bool> {
        let Some(mut job) = Job::with_id(everyone, id)?.filter(|job| job.is_open() && job.state != State::Accepted) else { return Ok(false) };
        job.becomes(State::Failed, everyone.now());
        (job.code, job.message) = (Some(Why::NotNeeded.word().to_owned()), Some("taken back by the hub before the provisioner accepted it".to_owned()));
        self.at(everyone).keep(&job)?;
        Ok(true)
    }

    /// Why nobody would stop the workspace of `handle` now, if so.
    pub(crate) fn no_stop(&self, everyone: &Everyone<'_>, handle: &str) -> Answer<Option<&'static str>> {
        self.at(everyone).memory.machines.no_stop(everyone, handle)
    }

    /// The workspaces that the machines have: which one, whose, whether it can be stopped and started, and whether it runs.
    pub fn workspaces(&self, everyone: &Everyone<'_>) -> Vec<Placement> {
        let now = self.at(everyone);
        let place = |(machine, workspace): (&str, &Workspace)| Placement {
            machine: machine.to_owned(),
            handle: workspace.handle.to_string(),
            can_sleep: workspace.sleep == Some(true),
            is_running: workspace.running,
        };
        now.memory.machines.workspaces().map(place).collect()
    }

    /// The runner of an account's workspace connected.
    pub(crate) fn runner_came(&self, everyone: &Everyone<'_>, account: &str) -> Answer<()> {
        let Some(account) = everyone.account(account)? else { return Ok(()) };
        let last = Job::that_made(everyone, &account)?.pop();
        // Also after a try that failed: then somebody made it by hand.
        match last.filter(|job| job.ready_at.is_none() && !job.is_open()) {
            Some(job) => self.at(everyone).ready(job),
            None => Ok(()),
        }
    }

    /// The line that a machine's provisioner opens, as the answer to its request. It takes the place of an older one.
    /// `token`: the hash of the one it came with.
    pub fn open(&self, machine: &str, token: &str) -> Stream {
        let place = self.0.next.fetch_add(1, Ordering::Relaxed);
        let stream = self.0.kit.live.open().keeping(Leaves { jobs: self.clone(), machine: machine.to_owned(), place });
        let (line, machine, token) = (stream.line(), machine.to_owned(), token.to_owned());
        self.later(move |jobs, everyone| {
            // It may have been given another token while it was let in.
            if machines::with_token(everyone, &token)?.is_none_or(|with| with != machine) {
                line.end();
                return Ok(());
            }
            let mut now = jobs.at(everyone);
            if let Some(before) = now.memory.machines.connected(&machine, Open { place, token, line }) {
                before.line.end();
            }
            jobs.0.kit.log.info("provision.connected", &[("machine", &machine)]);
            now.go_on()
        });
        stream
    }

    /// Takes what a machine says it has; `said` is that as it was sent.
    pub fn has(&self, everyone: &Everyone<'_>, inventory: Inventory, said: &str) -> Answer<()> {
        let (kit, machine) = (Arc::clone(&self.0.kit), inventory.machine.to_string());
        let mut now = self.at(everyone);
        now.memory.machines.has(everyone, inventory, said)?;
        now.has_room(&machine)?;
        now.go_on()?;
        everyone.after(move || kit.tell(&Listed { machine }));
        Ok(())
    }

    /// Takes what the provisioner of a machine says of a job.
    pub fn take(&self, everyone: &Everyone<'_>, machine: &str, job: &str, said: Report) -> Answer<()> {
        let job = Job::with_id(everyone, job)?.filter(|job| job.machine.as_deref() == Some(machine));
        let job = job.ok_or_else(|| Refusal::missing("unknown_job", "there is no such job for this provisioner"))?;
        let mut now = self.at(everyone);
        now.take(job, said)?;
        now.go_on()
    }

    /// All jobs in a change of what is between the accounts.
    fn at<'a>(&'a self, everyone: &'a Everyone<'a>) -> Now<'a> {
        Now { of: &self.0, everyone, memory: self.0.memory.lock().unwrap_or_else(PoisonError::into_inner) }
    }

    /// Goes on by itself, also when nobody waits for it.
    fn later(&self, what: impl FnOnce(&Self, &Everyone<'_>) -> Answer<()> + Send + 'static) {
        let (jobs, log) = (self.clone(), self.0.kit.log.clone());
        drop(self.0.kit.change_all(move |everyone| what(&jobs, everyone).inspect_err(|error| log.warn("provision.broken", &[("error", error)]))));
    }
}

/// All jobs in a change of what is between the accounts.
struct Now<'a> {
    of: &'a Inner,
    everyone: &'a Everyone<'a>,
    memory: MutexGuard<'a, Memory>,
}

impl Now<'_> {
    /// Does whatever is due.
    fn go_on(&mut self) -> Answer<()> {
        let (now, waits) = (self.everyone.now(), &self.of.waits);
        for mut job in Job::live(self.everyone)? {
            let is_over = |wait| now >= job.since + wait;
            match job.state {
                State::Sent if is_over(waits.sent) => {
                    // It waits for a line now, and not for what it waited for before it was sent.
                    job.becomes(State::Queued, now);
                    (job.code, job.message) = (None, None);
                    self.keep(&job)?;
                }
                State::Accepted if is_over(waits.accepted) => {
                    self.fail(job, Why::Timeout, format!("the provisioner reported no end within {} minutes after it accepted the job", minutes(waits.accepted)))?;
                }
                State::Done if self.is_there(&job)? => self.ready(job)?,
                State::Done if is_over(waits.connect) => {
                    self.fail(job, Why::NoConnect, format!("the workspace's runner did not connect within {} minutes after it was made", minutes(waits.connect)))?;
                }
                _ => {}
            }
        }
        self.end_requests()?;
        self.send()
    }

    /// Whether the runner of a job's workspace is connected.
    fn is_there(&self, job: &Job) -> Answer<bool> {
        Ok(self.everyone.called(&job.handle)?.is_some_and(|account| self.of.lines.is_open(&account.id)))
    }

    /// A machine said what it has. As many of those that wait for room are sent to it as it has room for, the oldest
    /// first, and no more: a provisioner begins a job three times a day at most.
    fn has_room(&mut self, machine: &str) -> Answer<()> {
        let Memory { machines, jobs } = &mut *self.memory;
        let room = usize::try_from(machines.room(self.everyone, machine)?).unwrap_or(0);
        for job in Job::live(self.everyone)?.iter().filter(|job| job.waits_for_room()).take(room) {
            Self::remembered(jobs, machines, job).without.remove(machine);
        }
        Ok(())
    }

    /// What is known of a job. After a restart, one that waits for room is not sent before a machine says that it has some.
    fn remembered<'m>(jobs: &'m mut HashMap<String, Remembered>, machines: &Machines, job: &Job) -> &'m mut Remembered {
        let all = || if job.waits_for_room() { machines.names().map(ToOwned::to_owned).collect() } else { HashSet::new() };
        jobs.entry(job.id.clone()).or_insert_with(|| Remembered { without: all(), ..Remembered::default() })
    }

    /// Sends what waits for a machine that is connected, the oldest first.
    fn send(&mut self) -> Answer<()> {
        let jobs: Vec<Job> = Job::live(self.everyone)?.into_iter().filter(Job::is_open).collect();
        self.memory.jobs.retain(|id, _| jobs.iter().any(|job| job.id == *id));
        for job in jobs {
            let is_tried_later = job.state == State::Queued && job.until.is_some_and(|until| until > self.everyone.now());
            if is_tried_later || job.state == State::Accepted {
                continue;
            }
            let Memory { machines, jobs, .. } = &mut *self.memory;
            let remembered = Self::remembered(jobs, machines, &job);
            let Some((machine, open)) = machines.of(self.everyone, job.placed(), &remembered.without)? else { continue };
            if remembered.on == Some(open.place) {
                continue;
            }
            let account = self.everyone.called(&job.handle)?;
            let hold = account.as_ref().and_then(|account| holds::on(&self.of.kit.settings.data_dir, &account.id, self.everyone.now()));
            if let Some(why) = &hold
                && !remembered.is_held
            {
                self.of.kit.log.info("provision.held", &[("job", &job.id), ("account", &format_args!("@{}", job.handle)), ("why", &why.why())]);
            }
            remembered.is_held = hold.is_some();
            if hold.is_none() {
                remembered.on = Some(open.place);
                self.send_one(job, account, machine, open.line)?;
            }
        }
        Ok(())
    }

    fn send_one(&mut self, mut job: Job, account: Option<Profile>, machine: String, line: Line) -> Answer<()> {
        let token = match (job.kind, account) {
            (Kind::Remove, _) | (Kind::Start | Kind::Stop, Some(_)) => None,
            (Kind::Create, Some(account)) if account.workspace_mode == WorkspaceMode::Provisioned => Some(self.of.tokens.make(self.everyone, &account.id)?),
            (Kind::Create, Some(_)) => return self.fail(job, Why::NotNeeded, "the account is not managed (its board is on the hub, or it has a workspace of its own)".to_owned()),
            (_, None) => return self.fail(job, Why::Said(Code::InvalidJob), "the account no longer exists".to_owned()),
        };
        let (Ok(id), Ok(handle)) = (job.id.as_str().try_into(), job.handle.as_str().try_into()) else {
            return self.fail(job, Why::Said(Code::InvalidJob), "no provisioner takes its id or its handle".to_owned());
        };
        job.becomes(State::Sent, self.everyone.now());
        job.machine = Some(machine);
        if let Some(token) = &token {
            job.token = Some(secrets::hash(token.secret()));
        }
        self.keep(&job)?;
        let sent = Delivery { job: provisioning::Job { id, kind: job.kind, handle }, token };
        self.everyone.after(move || line.tell(&Event::new(Delivery::EVENT, &sent)));
        Ok(())
    }

    fn take(&mut self, mut job: Job, said: Report) -> Answer<()> {
        let conflict = |why: Conflict, message| Err(Refusal::conflict(why.as_str(), message));
        let now = self.everyone.now();
        let is_accepted = job.state == State::Accepted;
        let can_wait = job.kind.is_sleep();
        // Also of a job that is over for the hub: then it was held, and is not any more.
        if matches!(said, Report::Accepted { .. }) || can_wait && matches!(said, Report::Ended(_)) {
            self.pauses(&job, false);
        }
        if !job.is_open() {
            return conflict(Conflict::JobEnded, "this job is done or failed already");
        }
        match said {
            Report::Accepted { token } => {
                if !job.is_named_by(token.as_ref()) {
                    let why = "this is not the token the job was last written with (or a create named none): do not start it, a newer copy comes";
                    return conflict(Conflict::StaleToken, why);
                }
                // Said again, after an answer that was lost, it changes nothing.
                if !is_accepted {
                    job.becomes(State::Accepted, now);
                    job.step = Some("accepted".to_owned());
                }
            }
            Report::Held { .. } if is_accepted => {
                return conflict(Conflict::AlreadyAccepted, "the job is accepted already: its script runs, and it cannot be held now");
            }
            Report::Held { until } => {
                job.becomes(State::Held, now);
                job.until = until;
                if can_wait && until.is_none() {
                    self.pauses(&job, true);
                }
            }
            Report::Ended(End { code: Some(code), message, image, .. }) => {
                job.image = image.or(job.image);
                return self.fail(job, Why::Said(code), message);
            }
            _ if !is_accepted => {
                return conflict(Conflict::NotAccepted, "the job is not accepted: report accepted, with its token, before its steps and its good end");
            }
            Report::Step(step) => job.step = Some(step.to_string()),
            Report::Ended(End { code: None, message, image, .. }) => {
                job.becomes(State::Done, now);
                // Whether its runner comes this time, nobody knows yet.
                let code = if job.did_not_connect() { job.code.take() } else { None };
                (job.code, job.message, job.image) = (code, Some(message), image);
                // A provisioner makes no others than those with separate users.
                if job.kind == Kind::Create
                    && let Some(account) = self.everyone.called(&job.handle)?
                {
                    self.of.tokens.trust(self.everyone, &account.id)?;
                }
            }
        }
        self.keep(&job)?;
        if job.kind == Kind::Remove && job.state == State::Done { leaving::removed_after_all(&self.of.kit, self.everyone, &job) } else { Ok(()) }
    }

    /// Whether the machine of this job holds what it is given to start or to stop.
    fn pauses(&mut self, job: &Job, is_paused: bool) {
        if let Some(machine) = &job.machine {
            self.memory.machines.pauses(machine, is_paused);
        }
    }

    /// A job failed, for now or for good.
    fn fail(&mut self, mut job: Job, why: Why, message: String) -> Answer<()> {
        let account = self.everyone.called(&job.handle)?;
        let is_wanted = job.kind == Kind::Create && account.as_ref().is_some_and(|account| account.workspace_mode == WorkspaceMode::Provisioned);
        let waited = job.code.as_deref() == Some(Code::MemoryBudget.as_str());
        job.becomes(State::Queued, self.everyone.now());
        (job.code, job.message) = (Some(why.word().to_owned()), Some(message));
        match why {
            Why::Said(Code::Full | Code::MemoryBudget) if is_wanted && self.has_room_elsewhere(&job)? => (job.machine, job.step) = (None, None),
            // There is room again as soon as a workspace sleeps, so that it waits. Of many that wait, those who run the
            // server hear once.
            Why::Said(Code::MemoryBudget) if is_wanted => {
                if !waited && !Job::live(self.everyone)?.iter().any(Job::waits_for_room) {
                    self.of.post.report(self.everyone, &mails::Report::WorkspaceWaits { handle: &job.handle, message: job.message.as_deref().unwrap_or_default() })?;
                }
                (job.machine, job.step) = (None, None);
            }
            Why::Said(Code::DockerError | Code::PrepareFailed | Code::StartFailed) | Why::NoConnect | Why::Timeout
                if is_wanted && job.attempts == 0 && !Job::is_other(self.everyone, &job.handle, &job.id)? =>
            {
                (job.attempts, job.step, job.until) = (1, None, Some(self.everyone.now() + self.of.waits.again));
            }
            _ => {
                job.attempts += 1;
                job.state = State::Failed;
            }
        }
        if let Some(remembered) = self.memory.jobs.get_mut(&job.id) {
            remembered.on = None;
        }
        self.keep(&job)?;
        match job.kind {
            Kind::Create if job.state == State::Failed => self.not_made(&job, account.as_ref()),
            Kind::Remove => leaving::not_removed_either(&self.of.kit, self.everyone, &job),
            _ => Ok(()),
        }
    }

    /// Whether a machine is connected that was not asked yet. The one that has the job now had no room.
    fn has_room_elsewhere(&mut self, job: &Job) -> Answer<bool> {
        let Memory { machines, jobs, .. } = &mut *self.memory;
        let without = &mut jobs.entry(job.id.clone()).or_default().without;
        without.extend(job.machine.clone());
        let next = machines.of(self.everyone, Placed { machine: None, ..job.placed() }, without)?;
        Ok(next.is_some_and(|(name, _)| !without.contains(&name)))
    }

    /// A workspace could not be made, for good. Its person is told no more than that, and those who run the server all of it.
    fn not_made(&self, job: &Job, account: Option<&Profile>) -> Answer<()> {
        let [code, message] = [&job.code, &job.message].map(|text| text.as_deref().unwrap_or_default());
        self.of.post.report(self.everyone, &mails::Report::WorkspaceFailed { handle: &job.handle, code, message })?;
        let Some(account) = account else { return Ok(()) };
        if let Some(token) = &job.token {
            self.of.tokens.end(self.everyone, &account.id, token)?;
        }
        self.end_request(account, Ended::Failed)
    }

    /// The runner of a workspace that was made is there.
    fn ready(&self, mut job: Job) -> Answer<()> {
        let now = self.everyone.now();
        job.ready_at = Some(now);
        if job.state == State::Done {
            job.code = None;
        }
        self.keep(&job)?;
        let Some(account) = self.everyone.called(&job.handle)? else { return Ok(()) };
        self.everyone.end_request(&account.id)?;
        let jobs = Job::that_made(self.everyone, &account)?;
        let had_failed = jobs.iter().any(|other| other.id != job.id && other.state == State::Failed && other.ready_at.is_none());
        let was_long = jobs.first().is_some_and(|first| now >= first.created_at + LONG);
        if job.state == State::Done && (had_failed || was_long) {
            self.of.post.tell(self.everyone, &account.id, &Mail::WorkspaceReady { origin: self.of.kit.settings.origin.as_str() })?;
        }
        Ok(())
    }

    /// Ends the requests whose time is over while nobody has begun to make their workspace. One that is being made goes on
    /// to its own end.
    fn end_requests(&self) -> Answer<()> {
        for person in self.everyone.requests_over()? {
            let (Some(account), Some(request)) = (self.everyone.account(&person)?, self.everyone.requested(&person)?) else { continue };
            let last = Job::that_made(self.everyone, &account)?.pop().filter(|job| job.created_at >= request.requested_at);
            match last {
                Some(job) if job.ready_at.is_some() => _ = self.everyone.end_request(&person)?,
                Some(job) if matches!(job.state, State::Accepted | State::Done) => {}
                last => {
                    if let Some(mut job) = last.filter(Job::is_open) {
                        job.becomes(State::Failed, self.everyone.now());
                        let why = "the request for a managed workspace ended before the workspace could be made";
                        (job.code, job.message) = (Some("expired".to_owned()), Some(why.to_owned()));
                        self.keep(&job)?;
                        if let Some(token) = &job.token {
                            self.of.tokens.end(self.everyone, &person, token)?;
                        }
                    }
                    self.end_request(&account, Ended::Expired)?;
                }
            }
        }
        Ok(())
    }

    /// Whoever asked for a workspace gets none, and has their board on the hub again.
    fn end_request(&self, account: &Profile, why: Ended) -> Answer<()> {
        if let Some(moved) = self.everyone.give_up_request(&account.id)? {
            self.of.kit.log.info("provision.request-ended", &[("account", &format_args!("@{}", account.handle)), ("why", &why.word())]);
            let (kit, account): (_, Arc<str>) = (Arc::clone(&self.of.kit), account.id.as_str().into());
            self.everyone.after(move || {
                if let Some(back) = moved.back {
                    kit.tell(&MovedToHub { account: Arc::clone(&account), back });
                }
                kit.tell(&RequestEnded { account, why });
            });
        }
        self.changed(&account.handle)
    }

    /// Keeps what a job is now.
    fn keep(&self, job: &Job) -> Answer<()> {
        job.keep(self.everyone)?;
        let [step, code, machine] = [job.step.as_deref(), job.code.as_deref(), job.machine.as_deref()].map(Option::unwrap_or_default);
        let state = if job.ready_at.is_some() { "ready" } else { job.state.word() };
        let fields: [(&str, &dyn Display); 7] =
            [("job", &job.id), ("type", &job.kind), ("account", &format_args!("@{}", job.handle)), ("is", &state), ("step", &step), ("code", &code), ("machine", &machine)];
        self.of.kit.log.info("provision.job", &fields);
        if matches!(job.kind, Kind::Create | Kind::Remove) {
            return self.changed(&job.handle);
        }
        let (kit, handle) = (Arc::clone(&self.of.kit), job.handle.clone());
        self.everyone.after(move || kit.tell(&Moved { handle }));
        Ok(())
    }

    /// Tells everybody, once it is kept, that the workspace of an account may be somewhere else now.
    fn changed(&self, handle: &str) -> Answer<()> {
        // The account may be gone, and its workspace not yet.
        if let Some(account) = self.everyone.called(handle)? {
            let (kit, account) = (Arc::clone(&self.of.kit), account.id.into());
            self.everyone.after(move || {
                bell::made(&kit, &account);
                kit.tell(&SetupChanged { account });
            });
        }
        Ok(())
    }
}

const fn minutes(wait: Duration) -> u64 {
    wait.as_secs().div_ceil(60)
}

/// The line of a machine's provisioner is over when this is dropped.
struct Leaves {
    jobs: Jobs,
    machine: String,
    place: u64,
}

impl Drop for Leaves {
    fn drop(&mut self) {
        let (machine, place) = (std::mem::take(&mut self.machine), self.place);
        self.jobs.later(move |jobs, everyone| {
            if jobs.at(everyone).memory.machines.left(&machine, place) {
                jobs.0.kit.log.info("provision.disconnected", &[("machine", &machine)]);
            }
            Ok(())
        });
    }
}

//! What becomes of the workspaces, one thing after the other.

use std::collections::{BTreeSet, HashMap};
use std::sync::{Arc, MutexGuard};
use std::time::Duration;

use tilee_kit::{Answer, Everyone, Time};
use tilee_rules::mails::Report;
use tilee_rules::provisioning::Kind;

use super::kept::{Kept, count_wake};
use super::{Says, Sleep, SleepState, Sleeping, Trouble, Why};
use crate::jobs::{Job, State};
use crate::needs::{Needed, SOON};
use crate::stand::Status;
use crate::{Outcome, bell, holds};

/// A machine says now and then what runs on it. What it said while a job went on may come after that ended, so it is only
/// believed of a workspace that has been what it is for this long.
const SETTLED: Duration = Duration::from_secs(60);
/// A provisioner stops no workspace more often than this in an hour.
const STOPS: u32 = 6;
const HOUR: Duration = Duration::from_secs(60 * 60);
/// So much of what a runner says is told.
const REASON: usize = 200;

/// What is known of a workspace beside what is kept. A hub that starts knows none of it.
#[derive(Default)]
pub(super) struct Remembered {
    /// How many pages of its account are open.
    pages: usize,
    /// Since when its account needs it for nothing; `None` while it does. It goes on while the workspace sleeps, and also
    /// when it is woken for somebody else.
    idle_since: Option<Time>,
    connected_at: Option<Time>,
    /// The question whether it can be stopped, while its runner has not answered.
    asked: Option<u64>,
    /// Before this its runner is not asked again.
    not_before: Option<Time>,
    /// When it is late with what it does now.
    late: Option<Late>,
    /// What needs it, while it cannot be started: because it is being stopped, or because its machine does not start it.
    wanted: Option<Why>,
    /// It is put to sleep to make room for this one.
    makes_room_for: Option<Arc<str>>,
    /// Before this it is not woken again for what comes by itself, after it failed for its account, or for a refresh.
    again_at: Option<Time>,
    refresh_again_at: Option<Time>,
    /// Since when it slept before it was woken for a moment.
    slept_since: Option<Time>,
    /// Who waits until it is awake.
    for_awake: Vec<Says>,
    /// Who waits until it sleeps.
    for_asleep: Vec<Says>,
}

struct Late {
    turn: u64,
    at: Time,
}

/// What a runner said to the question whether its workspace can be stopped; no outcome when it was not there.
pub(super) struct Asked {
    pub question: u64,
    pub outcome: Option<Outcome>,
}

/// All workspaces in a change of what is between the accounts.
pub(super) struct Now<'a> {
    all: &'a Sleep,
    everyone: &'a Everyone<'a>,
    remembered: MutexGuard<'a, HashMap<Arc<str>, Remembered>>,
    /// Those of which something else was kept.
    changed: BTreeSet<Arc<str>>,
    /// What those hear who waited for it. They may ask at once how it stands, so they hear it when that is kept.
    answers: Vec<(Says, Result<(), String>)>,
}

impl<'a> Now<'a> {
    pub fn of(all: &'a Sleep, everyone: &'a Everyone<'a>, remembered: MutexGuard<'a, HashMap<Arc<str>, Remembered>>) -> Self {
        Self { all, everyone, remembered, changed: BTreeSet::new(), answers: Vec::new() }
    }

    /// Finds again what went on when the hub ended.
    pub fn begin(&mut self) -> Answer<()> {
        self.take_machines();
        for kept in Kept::all(self.everyone)? {
            self.memory(&kept.account).idle_since = Some(self.everyone.now());
            self.all.0.known.states().insert(Arc::clone(&kept.account), self.all.sleeping(&kept));
            let job = self.job(&kept)?;
            match (kept.state, job) {
                (SleepState::FallingAsleep, Some(job)) if !job.is_open() => self.job_over(kept, &job)?,
                (SleepState::Waking, Some(job)) if job.state == State::Failed => self.job_over(kept, &job)?,
                (SleepState::FallingAsleep, Some(job)) if job.state == State::Accepted => {}
                // The yes of its runner may be over by now.
                (SleepState::FallingAsleep, job) => {
                    if let Some(job) = job {
                        self.all.0.jobs.take_back(self.everyone, &job.id)?;
                    }
                    self.stays_awake(kept, "the hub restarted before the provisioner accepted its stop")?;
                }
                // Its runner may be on its way, and comes to this hub within seconds.
                (SleepState::Waking, _) => self.waits(&kept.account, self.all.0.times.wake),
                (SleepState::Awake | SleepState::Asleep, _) => {}
            }
        }
        Ok(())
    }

    /// Wakes those that are needed, asks those that are not whether they can stop, and makes up for what was missed.
    pub fn look(&mut self, needed: &Needed) -> Answer<()> {
        let (now, all) = (self.everyone.now(), Kept::all(self.everyone)?);
        let there: BTreeSet<_> = all.iter().map(|kept| Arc::clone(&kept.account)).collect();
        self.remembered.retain(|account, memory| memory.pages > 0 || there.contains(account));
        self.all.0.known.states().retain(|account, _| there.contains(account));
        self.take_machines();
        // Read once for all: there are few of them, and there may be very many workspaces.
        let jobs: HashMap<_, _> = Job::open_ones(self.everyone)?.into_iter().map(|job| (job.handle.clone(), job)).collect();
        let after = self.sleeps_after(jobs.values());
        for kept in all {
            let is_used = !self.uses_beside(&kept, needed, jobs.get(&kept.handle)).is_empty();
            let memory = self.memory(&kept.account);
            memory.idle_since = if is_used { None } else { memory.idle_since.or(Some(now)) };
            if memory.late.as_ref().is_some_and(|late| late.at <= now) {
                self.late(kept)?;
            } else if kept.state == SleepState::Asleep {
                if let Some(why) = self.due(&kept, needed) {
                    self.wake(&kept.account, why)?;
                }
            } else if kept.state == SleepState::Awake && !is_used && self.can_fall_asleep(&kept, needed, after)? {
                self.fall_asleep(kept)?;
            }
        }
        Ok(())
    }

    /// What comes by itself and wakes a workspace that sleeps, if it is time for that.
    fn due(&mut self, kept: &Kept, needed: &Needed) -> Option<Why> {
        let (now, times) = (self.everyone.now(), &self.all.0.times);
        if !self.has_machine(kept) {
            return None;
        }
        if times.after.is_zero() {
            return kept.failed.is_none().then_some(Why::Setting);
        }
        let wakes = needed.of(&kept.account).iter().filter_map(|need| need.wakes(kept.since, times.refresh));
        let why = wakes.filter(|(at, _)| *at <= now).map(|(_, why)| why).min_by_key(|why| why.is_quiet())?;
        Some(why).filter(|why| !self.failed_lately(kept, *why))
    }

    /// Whether it did not wake a while ago, so that what comes by itself waits before it is tried again. The account's own
    /// failure holds all of that back, that of a refresh only the next one.
    fn failed_lately(&mut self, kept: &Kept, why: Why) -> bool {
        let (now, again) = (self.everyone.now(), self.all.0.times.again);
        let memory = self.memory(&kept.account);
        let again_at = if kept.failed.is_some() {
            memory.again_at.or(kept.woke_at.map(|at| at + again))
        } else if why.is_quiet() {
            memory.refresh_again_at
        } else {
            None
        };
        again_at.is_some_and(|at| at > now)
    }

    /// How long a workspace is needed for nothing before it sleeps: less than otherwise while a new one waits for room.
    fn sleeps_after<'j>(&self, mut open: impl Iterator<Item = &'j Job>) -> Duration {
        let times = &self.all.0.times;
        if open.any(Job::waits_for_room) { times.after.min(times.young) } else { times.after }
    }

    /// Whether the workspace, which nothing uses, is asked whether it can stop now. `after`: as [`Self::sleeps_after`] says.
    fn can_fall_asleep(&mut self, kept: &Kept, needed: &Needed, after: Duration) -> Answer<bool> {
        let (now, times) = (self.everyone.now(), &self.all.0.times);
        let memory = self.memory(&kept.account);
        let is_idle = !after.is_zero() && memory.idle_since.is_some_and(|since| now >= since + after);
        let is_young = memory.connected_at.is_none_or(|at| now < at + times.young);
        if !is_idle || is_young || memory.not_before.is_some_and(|at| at > now) || !kept.may_sleep || !self.has_machine(kept) || !self.is_there(kept) {
            return Ok(false);
        }
        let is_woken_soon = needed.of(&kept.account).iter().filter_map(|need| need.wakes(now, times.refresh)).any(|(at, _)| at <= now + SOON);
        Ok(!is_woken_soon && self.held(kept).is_none() && Job::stops(self.everyone, &kept.handle, now - HOUR)? < STOPS && self.no_stop(kept)?.is_none())
    }

    /// What the account uses its workspace for now, in words.
    fn uses(&mut self, kept: &Kept, needed: &Needed) -> Answer<Vec<String>> {
        let job = Job::open(self.everyone, &kept.handle)?;
        Ok(self.uses_beside(kept, needed, job.as_ref()))
    }

    /// The same, with the job that goes on about the workspace.
    fn uses_beside(&mut self, kept: &Kept, needed: &Needed, job: Option<&Job>) -> Vec<String> {
        let page = (self.memory(&kept.account).pages > 0).then(|| "a page of the account is open".to_owned());
        // It is no use of a workspace that it is started; what it was started for is.
        let job = job.filter(|job| matches!(job.kind, Kind::Create | Kind::Remove));
        let job = job.map(|job| format!("a {} job of this workspace is open ({})", job.kind, job.id));
        let uses = needed.uses(&kept.account, self.everyone.now() + SOON).map(ToOwned::to_owned);
        page.into_iter().chain(uses).chain(job).collect()
    }

    // --- waking ---------------------------------------------------------------------------------------------------

    /// Something needs the workspace.
    pub fn wake(&mut self, account: &Arc<str>, why: Why) -> Answer<()> {
        let Some(mut kept) = Kept::of(self.everyone, account)? else { return Ok(()) };
        let now = self.everyone.now();
        if !why.is_quiet() {
            self.memory(account).idle_since = Some(now);
        }
        match kept.state {
            SleepState::Awake => Ok(()),
            SleepState::Asleep => self.start(kept, why),
            SleepState::FallingAsleep => {
                if let Some(job) = &kept.job
                    && !self.all.0.jobs.take_back(self.everyone, job)?
                {
                    self.memory(account).wanted = Some(why);
                    return Ok(());
                }
                // Whoever waits for it goes on to, if its runner went away after its yes.
                let waiting = std::mem::take(&mut self.memory(account).for_awake);
                self.is_awake(kept.clone(), &format!("it is needed ({})", why.word()))?;
                self.memory(account).for_awake = waiting;
                if self.is_there(&kept) {
                    self.hears_awake(account, &Ok(()));
                    return Ok(());
                }
                (kept.job, kept.state, kept.since) = (None, SleepState::Asleep, now);
                self.start(kept, why)
            }
            // The account's own failure stands until the account itself needs it.
            SleepState::Waking if why.is_quiet() => Ok(()),
            SleepState::Waking => {
                if kept.failed.take().is_some() {
                    self.waits(account, self.all.0.times.wake);
                } else if !kept.woke_for.is_some_and(Why::is_quiet) {
                    return Ok(());
                }
                kept.woke_for = Some(why);
                self.keep(&kept)
            }
        }
    }

    /// Has its machine start the workspace.
    fn start(&mut self, mut kept: Kept, why: Why) -> Answer<()> {
        let (now, account) = (self.everyone.now(), Arc::clone(&kept.account));
        if !self.has_machine(&kept) || self.held(&kept).is_some() {
            return self.cannot_start(kept, why);
        }
        let job = match self.all.0.jobs.queue(self.everyone, &kept.handle, Kind::Start)? {
            Ok(id) => id,
            Err(open) if open.kind == Kind::Start => open.id,
            Err(open) if open.kind == Kind::Stop => {
                self.memory(&account).wanted = Some(why);
                return self.keep(&kept);
            }
            Err(open) => return self.fails(kept, Trouble::Start, &format!("a {} job of this workspace is open ({})", open.kind, open.id), why),
        };
        let memory = self.memory(&account);
        memory.wanted = None;
        memory.slept_since = (why.is_quiet() && kept.state == SleepState::Asleep).then_some(kept.since);
        if !why.is_quiet() {
            kept.failed = None;
        }
        (kept.job, kept.woke_for, kept.woke_at) = (Some(job), Some(why), Some(now));
        kept.becomes(SleepState::Waking, now);
        self.keep(&kept)?;
        count_wake(self.everyone, &account, why)?;
        self.all.0.kit.log.info("sleep.wake", &[("account", &format_args!("@{account}")), ("for", &why.word())]);
        self.waits(&account, self.all.0.times.wake);
        Ok(())
    }

    /// Nobody starts it now: its machine does not say that it does, or somebody holds it. That may change, or its runner may
    /// come all the same, so it only failed when the time for waking is over.
    fn cannot_start(&mut self, mut kept: Kept, why: Why) -> Answer<()> {
        let account = Arc::clone(&kept.account);
        if self.memory(&account).wanted.replace(why).is_none() {
            self.all.0.kit.log.info("sleep.cannot-start", &[("account", &format_args!("@{account}")), ("for", &why.word())]);
            self.waits(&account, self.all.0.times.wake);
        }
        if !why.is_quiet() {
            kept.failed = None;
        }
        self.keep(&kept)
    }

    /// It did not wake. The one who waits hears why, its person only that, and those who run the server one mail until it
    /// wakes again.
    fn fails(&mut self, mut kept: Kept, trouble: Trouble, why: &str, woke_for: Why) -> Answer<()> {
        let (now, account) = (self.everyone.now(), Arc::clone(&kept.account));
        let was_waking = kept.state == SleepState::Waking;
        // The job goes on, and a runner that comes late is there all the same.
        let goes_on = self.job(&kept)?.is_some_and(|job| job.is_open());
        if !goes_on {
            kept.job = None;
        }
        let again_at = kept.woke_at.filter(|_| was_waking).unwrap_or(now) + self.all.0.times.again;
        let memory = self.memory(&account);
        (memory.late, memory.wanted) = (None, None);
        let slept_since = memory.slept_since.take().or(kept.woke_at).filter(|_| was_waking);
        match woke_for {
            Why::ScheduledRefresh => memory.refresh_again_at = Some(again_at),
            why if !why.is_quiet() => memory.again_at = Some(again_at),
            _ => {}
        }
        if woke_for.is_quiet() {
            // As if nothing had been.
            (kept.state, kept.since) = (SleepState::Asleep, slept_since.unwrap_or(kept.since));
        } else {
            kept.failed = Some(trouble);
            if !goes_on {
                kept.becomes(SleepState::Asleep, now);
            }
        }
        if kept.mailed_at.is_none() {
            kept.mailed_at = Some(now);
            let code = if trouble == Trouble::Full { "full" } else { "start_failed" };
            self.all.0.post.report(self.everyone, &Report::WorkspaceWakeFailed { handle: &kept.handle, code, message: why })?;
        }
        self.all.0.kit.log.info("sleep.wake-failed", &[("account", &format_args!("@{account}")), ("why", &why)]);
        self.keep(&kept)?;
        self.hears_awake(&account, &Err(why.to_owned()));
        Ok(())
    }

    /// Its runner is there.
    pub(crate) fn runner_came(&mut self, account: &Arc<str>) -> Answer<()> {
        let Some(mut kept) = Kept::of(self.everyone, account)? else { return Ok(()) };
        let now = self.everyone.now();
        let memory = self.memory(account);
        (memory.connected_at, memory.wanted, memory.slept_since) = (Some(now), None, None);
        (memory.again_at, memory.refresh_again_at) = (None, None);
        kept.mailed_at = None;
        if kept.state == SleepState::FallingAsleep
            && let Some(job) = &kept.job
            && !self.all.0.jobs.take_back(self.everyone, job)?
        {
            // It is stopped all the same, and started again if somebody needs it.
            let memory = self.memory(account);
            memory.wanted = (memory.pages > 0 || !memory.for_awake.is_empty()).then_some(Why::Retry);
            return self.keep(&kept);
        }
        self.is_awake(kept, "its runner connected again")
    }

    // --- making room ----------------------------------------------------------------------------------------------

    /// The machine of this one has no memory left for it. Of those there that nobody uses, the one is put to sleep whose
    /// last page closed first.
    pub fn make_room(&mut self, account: &Arc<str>, needed: &Needed) -> Answer<()> {
        let Some(kept) = Kept::of(self.everyone, account)?.filter(|kept| kept.state == SleepState::Waking && kept.job.is_none()) else { return Ok(()) };
        let machine = self.all.0.known.machines().get(account).cloned();
        let mut others = Kept::all(self.everyone)?;
        others.sort_by_key(|other| other.page_closed_at);
        for other in others {
            let is_beside = self.all.0.known.machines().get(&other.account) == machine.as_ref();
            let is_free = other.state == SleepState::Awake && other.may_sleep && is_beside && self.is_there(&other) && self.memory(&other.account).makes_room_for.is_none();
            if is_free && self.held(&other).is_none() && self.uses(&other, needed)?.is_empty() && self.no_stop(&other)?.is_none() {
                self.memory(&other.account).makes_room_for = Some(Arc::clone(account));
                let who: [(&str, &dyn std::fmt::Display); 2] = [("for", &format_args!("@{account}")), ("sleeps", &format_args!("@{}", other.account))];
                self.all.0.kit.log.info("sleep.making-room", &who);
                return self.fall_asleep(other);
            }
        }
        let why = kept.woke_for.unwrap_or(Why::Retry);
        self.fails(kept, Trouble::Full, "the running workspaces fill the memory budget, and none of them can sleep now", why)
    }

    // --- falling asleep -------------------------------------------------------------------------------------------

    /// Asks the runner whether its workspace can be stopped.
    fn fall_asleep(&mut self, mut kept: Kept) -> Answer<()> {
        let (all, account, question) = (self.all.clone(), Arc::clone(&kept.account), self.all.next());
        self.memory(&account).asked = Some(question);
        kept.job = None;
        kept.becomes(SleepState::FallingAsleep, self.everyone.now());
        self.keep(&kept)?;
        self.everyone.after(move || all.ask_runner(account, question));
        Ok(())
    }

    /// The runner said whether its workspace can be stopped.
    pub fn answered(&mut self, account: &Arc<str>, Asked { question, outcome }: Asked, needed: &Needed) -> Answer<()> {
        let Some(mut kept) = Kept::of(self.everyone, account)? else { return Ok(()) };
        // Something may have needed it meanwhile.
        if self.memory(account).asked.take_if(|asked| *asked == question).is_none() {
            return Ok(());
        }
        let no = match outcome {
            None => Some("its runner is not connected".to_owned()),
            Some(outcome) if outcome.timed_out => Some("the runner did not answer".to_owned()),
            Some(outcome) if !outcome.ok => {
                let why: String = outcome.message.text.chars().take(REASON).collect();
                Some(format!("the runner is busy ({})", if why.is_empty() { "no reason given" } else { &why }))
            }
            Some(_) => self.keeps_awake(&kept, needed)?,
        };
        if let Some(why) = no {
            return self.stays_awake(kept, &why);
        }
        match self.all.0.jobs.queue(self.everyone, &kept.handle, Kind::Stop)? {
            Ok(id) => {
                kept.job = Some(id);
                self.keep(&kept)?;
                self.waits(account, self.all.0.times.stop);
                Ok(())
            }
            Err(open) => self.stays_awake(kept, &format!("a {} job of this workspace is open ({})", open.kind, open.id)),
        }
    }

    /// Why the workspace is not stopped after all, once its runner said that it can be.
    fn keeps_awake(&mut self, kept: &Kept, needed: &Needed) -> Answer<Option<String>> {
        let uses = self.uses(kept, needed)?;
        if !uses.is_empty() {
            return Ok(Some(uses.join("; ")));
        }
        let (now, after) = (self.everyone.now(), self.sleeps_after(Job::open_ones(self.everyone)?.iter()));
        let memory = self.memory(&kept.account);
        // Somebody wants it to sleep, however long it was used for nothing.
        let is_wanted = memory.makes_room_for.is_some() || !memory.for_asleep.is_empty();
        if !is_wanted && memory.idle_since.is_none_or(|since| now < since + after) {
            return Ok(Some("it was used a moment ago".to_owned()));
        }
        if let Some(why) = self.held(kept) {
            return Ok(Some(why));
        }
        Ok(self.no_stop(kept)?.map(ToOwned::to_owned))
    }

    /// It does not stop after all, and is not asked again for a while.
    fn stays_awake(&mut self, kept: Kept, why: &str) -> Answer<()> {
        self.memory(&kept.account).not_before = Some(self.everyone.now() + self.all.0.times.again);
        self.is_awake(kept, why)
    }

    /// It is awake, and whoever wanted it to sleep hears why.
    fn is_awake(&mut self, mut kept: Kept, why: &str) -> Answer<()> {
        let account = Arc::clone(&kept.account);
        if kept.state == SleepState::FallingAsleep {
            self.all.0.kit.log.info("sleep.not-now", &[("account", &format_args!("@{account}")), ("why", &why)]);
        }
        (kept.job, kept.failed) = (None, None);
        kept.becomes(SleepState::Awake, self.everyone.now());
        self.keep(&kept)?;
        self.hears_asleep(&account, &Err(why.to_owned()));
        let memory = self.memory(&account);
        (memory.asked, memory.late) = (None, None);
        let waits_for_room = memory.makes_room_for.take();
        let is_there = if self.is_there(&kept) { Ok(()) } else { Err("its runner is not connected".to_owned()) };
        self.hears_awake(&account, &is_there);
        let Some(other) = waits_for_room else { return Ok(()) };
        let other = Kept::of(self.everyone, &other)?.filter(|other| other.state == SleepState::Waking && other.job.is_none());
        let Some(other) = other else { return Ok(()) };
        let woke_for = other.woke_for.unwrap_or(Why::Retry);
        self.fails(other, Trouble::Full, &format!("@{} could not be put to sleep to make room", kept.handle), woke_for)
    }

    // --- what its machine did -------------------------------------------------------------------------------------

    /// A job that starts or stops the workspace of `handle` went on.
    pub(crate) fn job_moved(&mut self, handle: &str) -> Answer<()> {
        let Some(kept) = Kept::called(self.everyone, handle)? else { return Ok(()) };
        match self.job(&kept)? {
            Some(job) if !job.is_open() => self.job_over(kept, &job),
            _ => Ok(()),
        }
    }

    fn job_over(&mut self, mut kept: Kept, job: &Job) -> Answer<()> {
        let (code, is_done) = (job.code.as_deref().unwrap_or("unknown"), job.state == State::Done);
        if job.kind == Kind::Stop {
            return if is_done { self.is_asleep(kept) } else { self.stays_awake(kept, &format!("the provisioner's stop failed ({code})")) };
        }
        if is_done && self.is_there(&kept) {
            return self.is_awake(kept, "its runner connected");
        }
        if is_done {
            return Ok(());
        }
        let account = Arc::clone(&kept.account);
        kept.job = None;
        if kept.state != SleepState::Waking {
            return self.keep(&kept);
        }
        let woke_for = kept.woke_for.unwrap_or(Why::Retry);
        if code != "memory_budget" {
            return self.fails(kept, Trouble::Start, &format!("the provisioner's start failed ({code})"), woke_for);
        }
        if woke_for.is_quiet() {
            let whose = match woke_for {
                Why::Viewer => "a viewer",
                Why::Publish => "a source's publish",
                Why::Push => "a push",
                _ => "a refresh",
            };
            return self.fails(kept, Trouble::Full, &format!("the running workspaces fill the memory budget, and a wake for {whose} makes no room"), woke_for);
        }
        let all = self.all.clone();
        self.everyone.after(move || all.look_for_room(account));
        self.keep(&kept)
    }

    /// Its machine stopped it.
    fn is_asleep(&mut self, mut kept: Kept) -> Answer<()> {
        let account = Arc::clone(&kept.account);
        (kept.job, kept.failed) = (None, None);
        kept.becomes(SleepState::Asleep, self.everyone.now());
        self.keep(&kept)?;
        self.hears_asleep(&account, &Ok(()));
        let memory = self.memory(&account);
        memory.late = None;
        let (waits_for_room, wanted) = (memory.makes_room_for.take(), memory.wanted.take());
        let is_needed = memory.pages > 0 || !memory.for_awake.is_empty();
        let other = waits_for_room.map(|other| Kept::of(self.everyone, &other)).transpose()?.flatten();
        if let Some(other) = other.filter(|other| other.state != SleepState::Awake) {
            let why = other.woke_for.unwrap_or(Why::Retry);
            self.start(other, why)?;
        }
        match wanted.or_else(|| is_needed.then_some(Why::Page)) {
            Some(why) => self.wake(&account, why),
            None => Ok(()),
        }
    }

    /// A machine said what runs on it, and whether it starts and stops that.
    pub fn listed(&mut self, machine: &str) -> Answer<()> {
        self.take_machines();
        let now = self.everyone.now();
        for place in self.all.0.jobs.workspaces(self.everyone).into_iter().filter(|place| place.machine == machine && place.can_sleep) {
            let Some(mut kept) = Kept::called(self.everyone, &place.handle)?.filter(|kept| !self.is_there(kept)) else { continue };
            let account = Arc::clone(&kept.account);
            if kept.state == SleepState::Asleep
                && let Some(why) = self.memory(&account).wanted
            {
                self.start(kept, why)?;
                continue;
            }
            if kept.job.is_some() || now < kept.since + SETTLED || place.is_running != (kept.state == SleepState::Asleep) {
                continue;
            }
            self.all.0.kit.log.info("sleep.corrected", &[("account", &format_args!("@{account}")), ("was", &kept.state.word()), ("runs", &place.is_running)]);
            if place.is_running {
                self.is_awake(kept, "it runs")?;
            } else {
                kept.becomes(SleepState::Asleep, now);
                self.is_asleep(kept)?;
            }
        }
        Ok(())
    }

    /// Which workspaces the machines start and stop, by what they said last.
    fn take_machines(&self) {
        let places = self.all.0.jobs.workspaces(self.everyone).into_iter().filter(|place| place.can_sleep);
        let account = |handle: &str| Kept::called(self.everyone, handle).ok().flatten().map(|kept| kept.account);
        let machines = places.filter_map(|place| Some((account(&place.handle)?, place.machine))).collect();
        *self.all.0.known.machines() = machines;
    }

    // --- being late -----------------------------------------------------------------------------------------------

    /// What the workspace does now has this long.
    fn waits(&mut self, account: &Arc<str>, wait: Duration) {
        let (all, of, turn, at) = (self.all.clone(), Arc::clone(account), self.all.next(), self.everyone.now() + wait);
        self.memory(account).late = Some(Late { turn, at });
        self.everyone.after(move || all.look_after(wait, of, turn));
    }

    pub fn is_late(&mut self, account: &Arc<str>, turn: u64) -> Answer<()> {
        if self.remembered.get(account).and_then(|memory| memory.late.as_ref()).is_none_or(|late| late.turn != turn) {
            return Ok(());
        }
        match Kept::of(self.everyone, account)? {
            Some(kept) => self.late(kept),
            None => Ok(()),
        }
    }

    fn late(&mut self, kept: Kept) -> Answer<()> {
        let memory = self.memory(&kept.account);
        memory.late = None;
        let (wanted, times) = (memory.wanted, &self.all.0.times);
        match (kept.state, wanted) {
            (SleepState::FallingAsleep, _) => {
                if let Some(job) = &kept.job
                    && self.all.0.jobs.take_back(self.everyone, job)?
                {
                    return self.stays_awake(kept, &format!("the provisioner did not accept its stop within {} seconds", seconds(times.stop)));
                }
                Ok(())
            }
            (SleepState::Waking, _) => {
                let woke_for = kept.woke_for.unwrap_or(Why::Retry);
                self.fails(kept, Trouble::Start, &format!("its runner did not connect within {} seconds", seconds(times.wake)), woke_for)
            }
            (SleepState::Asleep, Some(why)) => match self.held(&kept) {
                Some(hold) => self.fails(kept, Trouble::Start, &format!("the administrator holds it: {hold}"), why),
                None if self.has_machine(&kept) => self.start(kept, why),
                None => {
                    let message = "the provisioner does not start this workspace (PROVISION_SLEEP, forbid-sleep, or it is not in its inventory)";
                    self.fails(kept, Trouble::Start, message, why)
                }
            },
            (SleepState::Asleep | SleepState::Awake, _) => Ok(()),
        }
    }

    // --- who asks -------------------------------------------------------------------------------------------------

    pub(crate) fn page_opened(&mut self, account: &Arc<str>) -> Answer<()> {
        let memory = self.memory(account);
        (memory.pages, memory.idle_since) = (memory.pages + 1, None);
        self.wake(account, Why::Page)?;
        self.memory(account).idle_since = None;
        Ok(())
    }

    pub(crate) fn page_closed(&mut self, account: &Arc<str>) -> Answer<()> {
        let now = self.everyone.now();
        let memory = self.memory(account);
        memory.pages = memory.pages.saturating_sub(1);
        if memory.pages > 0 {
            return Ok(());
        }
        memory.idle_since = Some(now);
        let Some(mut kept) = Kept::of(self.everyone, account)? else { return Ok(()) };
        kept.page_closed_at = Some(now);
        self.keep(&kept)
    }

    /// Somebody needs the workspace, and waits for it.
    pub fn needed(&mut self, account: &Arc<str>, why: Why, says: Says) -> Answer<()> {
        let Some(mut kept) = Kept::of(self.everyone, account)? else { return Ok(()) };
        // What came due is still needed later, and wakes it then.
        let waits = why == Why::Routine && self.failed_lately(&kept, why);
        let stays = kept.state == SleepState::Asleep && (waits || !self.has_machine(&kept));
        if stays || !self.may_disturb(&mut kept, why)? {
            self.answers.push((says, Err("it sleeps, and is not woken for this now".to_owned())));
            return Ok(());
        }
        self.memory(account).for_awake.push(says);
        self.wake(account, why)?;
        // One that is awake after that, or failed at once, has told it.
        match Kept::of(self.everyone, account)? {
            Some(kept) if kept.state == SleepState::Awake => {
                let is_there = if self.is_there(&kept) { Ok(()) } else { Err("its runner is not connected".to_owned()) };
                self.hears_awake(account, &is_there);
            }
            _ => {}
        }
        Ok(())
    }

    /// Whether the workspace is woken for this now: for others than its account, only every so often.
    fn may_disturb(&self, kept: &mut Kept, why: Why) -> Answer<bool> {
        let (state, failed) = (kept.state, kept.failed);
        let Some(last) = kept.disturbed_at(why) else { return Ok(true) };
        match state {
            SleepState::Awake => return Ok(true),
            // One that is on its way costs nothing more.
            SleepState::Waking => return Ok(failed.is_none()),
            SleepState::Asleep | SleepState::FallingAsleep => {}
        }
        let now = self.everyone.now();
        if last.is_some_and(|last| now < last + self.all.0.times.others) {
            return Ok(false);
        }
        *last = Some(now);
        kept.keep(self.everyone)?;
        Ok(true)
    }

    /// The account lets its workspace sleep, or no longer.
    pub fn allow(&mut self, account: &Arc<str>, may_sleep: bool) -> Answer<()> {
        let Some(mut kept) = Kept::of(self.everyone, account)? else { return Ok(()) };
        kept.may_sleep = may_sleep;
        self.keep(&kept)?;
        self.memory(account).idle_since = Some(self.everyone.now());
        if !may_sleep && self.has_machine(&kept) { self.wake(account, Why::Setting) } else { Ok(()) }
    }

    /// An operator wants it to sleep, now that nobody needs it, or wants to know why it does not.
    pub(crate) fn put_to_sleep(&mut self, account: &Arc<str>, anyway: bool, needed: &Needed, says: Says) -> Answer<()> {
        let Some(kept) = Kept::of(self.everyone, account)? else { return Ok(()) };
        let uses = self.uses(&kept, needed)?;
        let now = self.everyone.now();
        let window = needed.of(account).iter().find(|need| need.is_open_window(now));
        let no = match kept.state {
            SleepState::Asleep => {
                self.answers.push((says, Ok(())));
                return Ok(());
            }
            SleepState::FallingAsleep => {
                self.memory(account).for_asleep.push(says);
                return Ok(());
            }
            SleepState::Waking => Some("it wakes now".to_owned()),
            SleepState::Awake if !self.has_machine(&kept) => Some("the provisioner does not stop this workspace (PROVISION_SLEEP, allow-sleep)".to_owned()),
            SleepState::Awake if !kept.may_sleep && !anyway => Some(format!("its account switched sleeping off (sleep {} --anyway puts it to sleep all the same)", kept.handle)),
            SleepState::Awake if !uses.is_empty() => Some(uses.join("; ")),
            SleepState::Awake if !self.is_there(&kept) => Some("its runner is not connected".to_owned()),
            // It would be woken again at once.
            SleepState::Awake if window.is_some() => window.map(|window| window.what.clone()),
            SleepState::Awake => match self.held(&kept) {
                Some(why) => Some(why),
                None => self.no_stop(&kept)?.map(ToOwned::to_owned),
            },
        };
        if let Some(why) = no {
            self.answers.push((says, Err(why)));
            return Ok(());
        }
        self.memory(account).for_asleep.push(says);
        self.fall_asleep(kept)
    }

    /// An operator wants it to be awake.
    pub(crate) fn wake_up(&mut self, account: &Arc<str>, says: Says) -> Answer<()> {
        let Some(kept) = Kept::of(self.everyone, account)? else { return Ok(()) };
        if kept.state == SleepState::Asleep {
            let no = if self.has_machine(&kept) { self.held(&kept) } else { Some("the provisioner does not start this workspace (PROVISION_SLEEP, allow-sleep)".to_owned()) };
            if let Some(why) = no {
                self.answers.push((says, Err(why)));
                return Ok(());
            }
        }
        self.needed(account, Why::Admin, says)
    }

    fn hears_awake(&mut self, account: &Arc<str>, how: &Result<(), String>) {
        let waited = std::mem::take(&mut self.memory(account).for_awake);
        self.answers.extend(waited.into_iter().map(|says| (says, how.clone())));
    }

    fn hears_asleep(&mut self, account: &Arc<str>, how: &Result<(), String>) {
        let waited = std::mem::take(&mut self.memory(account).for_asleep);
        self.answers.extend(waited.into_iter().map(|says| (says, how.clone())));
    }

    // --- what is so -----------------------------------------------------------------------------------------------

    fn memory(&mut self, account: &Arc<str>) -> &mut Remembered {
        self.remembered.entry(Arc::clone(account)).or_default()
    }

    fn is_there(&self, kept: &Kept) -> bool {
        self.all.0.lines.is_open(&kept.account)
    }

    /// Whether a machine starts and stops it.
    fn has_machine(&self, kept: &Kept) -> bool {
        self.all.0.known.machines().contains_key(&kept.account)
    }

    fn held(&self, kept: &Kept) -> Option<String> {
        holds::on(&self.all.0.kit.settings.data_dir, &kept.account, self.everyone.now()).map(|hold| hold.why())
    }

    fn no_stop(&self, kept: &Kept) -> Answer<Option<&'static str>> {
        self.all.0.jobs.no_stop(self.everyone, &kept.handle)
    }

    fn job(&self, kept: &Kept) -> Answer<Option<Job>> {
        kept.job.as_deref().map_or(Ok(None), |id| Job::with_id(self.everyone, id))
    }

    fn keep(&mut self, kept: &Kept) -> Answer<()> {
        self.changed.insert(Arc::clone(&kept.account));
        kept.keep(self.everyone)
    }

    /// Has everybody know what changed, once it is kept, and after that those who waited for it.
    pub fn tell(self) -> Answer<()> {
        for account in &self.changed {
            let Some(kept) = Kept::of(self.everyone, account)? else { continue };
            let is = self.all.sleeping(&kept);
            let status = Status::of(self.everyone, account, self.is_there(&kept), Some(is.clone()))?;
            let (all, account) = (self.all.clone(), Arc::clone(account));
            self.everyone.after(move || all.became(account, is, &status));
        }
        // Whoever gave up meanwhile hears nothing.
        self.everyone.after(move || self.answers.into_iter().for_each(|(says, how)| _ = says.send(how)));
        Ok(())
    }
}

impl Sleep {
    fn became(&self, account: Arc<str>, is: Sleeping, status: &Status) {
        let (state, shown) = (is.state, (is.state, is.failed, is.on));
        let was = self.0.known.states().insert(Arc::clone(&account), is).map_or((SleepState::Awake, None, true), |was| (was.state, was.failed, was.on));
        if was.0 != state {
            self.0.kit.log.info(&format!("sleep.{}", state.word()), &[("account", &format_args!("@{account}"))]);
        }
        if was != shown {
            bell::show(&self.0.kit, &account, status);
        }
    }
}

const fn seconds(wait: Duration) -> u64 {
    wait.as_secs()
}

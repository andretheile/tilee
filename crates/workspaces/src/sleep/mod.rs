//! A workspace that nobody needs is stopped, and started again as soon as somebody does.
//!
//! | It is | until | and is then |
//! |---|---|---|
//! | `awake` | its account needs it for nothing during `SLEEP_AFTER`, and its runner is asked whether it can stop | `falling_asleep` |
//! | `falling_asleep` | the runner says yes, its machine takes the job and has stopped it | `asleep` |
//! | | the runner says no, something needs it, or its machine does not take the job within 90 seconds | `awake` |
//! | `asleep` | something needs it, and its machine is told to start it | `waking` |
//! | `waking` | its runner connects | `awake` |
//! | | its machine cannot start it, or the runner does not come within 60 seconds | `asleep`, and `failed` |
//!
//! Nothing that goes on is ever ended by this: what the account needs is looked at before the runner is asked and again
//! after its yes, and a runner that is in the middle of something says no. A runner that connects is awake, whatever was
//! thought of it before. Whoever [wakes](Sleep::wake) it waits until it is there. A job that its machine accepted runs to
//! its end: a workspace that is needed while it is being stopped is started right after that.
//!
//! All of it is decided by [`Now`], on the directory's thread, so one thing after the other. It is kept as it was decided,
//! and what goes on across a restart of the hub is found again.

mod kept;
mod now;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::limits::Wait;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, Everyone, Kit, Time, moment};
use tilee_mail::Post;
use tilee_rules::triggers;
use tokio::sync::oneshot;
use tokio::time::{sleep, timeout};

use crate::jobs::{self, Jobs};
use crate::needs::{Needs, SOON};
use crate::{Lines, Reachable, Trigger};

pub use kept::{SleepState, Trouble, Why};
use now::{Asked, Now, Remembered};

/// How often it is looked who can sleep, and who is needed again.
const LOOKS: Duration = Duration::from_secs(15);

/// How the workspaces sleep. Clones are the same.
#[derive(Clone)]
pub(crate) struct Sleep(Arc<Inner>);

struct Inner {
    kit: Arc<Kit>,
    lines: Lines,
    jobs: Jobs,
    post: Post,
    needs: Needs,
    times: Times,
    /// Only used on the directory's thread, so that it changes in the same order as what is kept.
    memory: Mutex<HashMap<Arc<str>, Remembered>>,
    known: Arc<Known>,
    next: AtomicU64,
}

/// How long things take, or may take.
struct Times {
    /// How long a workspace is needed for nothing before it sleeps; none sleeps when this is 0.
    after: Duration,
    /// It is woken at most this often to refresh a tile.
    refresh: Duration,
    /// How long it may take to wake, and whoever needs it waits for it.
    wake: Duration,
    /// How long nobody is asked again who just said no, and nothing that is due wakes one that just did not wake.
    again: Duration,
    /// A runner that connected is not asked for this long, nor one that is needed for nothing while others wait for room.
    young: Duration,
    /// It is woken at most this often for others than its account.
    others: Duration,
    /// How long its machine has to take the job that stops it. A runner that said yes waits a little longer than this.
    stop: Duration,
}

/// What is asked so often that it waits for no thread. It is changed once what it says is kept.
#[derive(Default)]
struct Known {
    states: Mutex<HashMap<Arc<str>, Sleeping>>,
    /// The workspaces that their machines start and stop, and on which machine each is.
    machines: Mutex<HashMap<Arc<str>, String>>,
}

impl Known {
    fn states(&self) -> MutexGuard<'_, HashMap<Arc<str>, Sleeping>> {
        self.states.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn machines(&self) -> MutexGuard<'_, HashMap<Arc<str>, String>> {
        self.machines.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// How a workspace sleeps, for its account's pages.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "WorkspaceSleep")]
pub struct Sleeping {
    pub state: SleepState,
    pub since: Time,
    /// Why it did not wake, until it is tried again.
    pub failed: Option<Trouble>,
    /// Whether it can sleep at all: this server lets workspaces sleep, and the machine of this one starts and stops it.
    pub possible: bool,
    /// Its account lets it sleep.
    pub on: bool,
}

/// Says to whoever waits that it is awake or asleep, as they want it, or why it is not.
type Says = oneshot::Sender<Result<(), String>>;

impl Sleep {
    pub fn new(kit: &Arc<Kit>, env: &Env, lines: &Lines, jobs: &Jobs, post: &Post, needs: &Needs) -> Result<Self, Wrong> {
        let wait = |name, seconds| kit.tuning.wait(name, Duration::from_secs(seconds));
        let times = Times {
            after: env.minutes("SLEEP_AFTER", 0, 30)?,
            refresh: env.minutes("SLEEP_REFRESH_EVERY", 1, 60)?,
            wake: wait("sleep-wake", 60),
            again: wait("sleep-retry", 5 * 60),
            young: wait("sleep-young", 2 * 60),
            others: wait("sleep-viewer", 10 * 60),
            stop: wait("sleep-stop", 90),
        };
        let known = Arc::<Known>::default();
        for state in [SleepState::Awake, SleepState::FallingAsleep, SleepState::Asleep, SleepState::Waking] {
            let count = move |known: &Known| known.states().values().filter(|is| is.state == state).count() as f64;
            kit.numbers.of("state", state.word()).level("tilee_workspaces_state", "Workspaces that sleep and wake, by what they do now.", &known, count);
        }
        let inner = Inner {
            kit: Arc::clone(kit),
            lines: lines.clone(),
            jobs: jobs.clone(),
            post: post.clone(),
            needs: needs.clone(),
            times,
            memory: Mutex::default(),
            known,
            next: AtomicU64::new(0),
        };
        let all = Self(Arc::new(inner));
        all.later(|now| now.begin());
        let hears = all.clone();
        kit.on(move |jobs::Moved { handle }: &jobs::Moved| {
            let handle = handle.clone();
            hears.later(move |now| now.job_moved(&handle));
        });
        let hears = all.clone();
        kit.on(move |jobs::Listed { machine }: &jobs::Listed| {
            let machine = machine.clone();
            hears.later(move |now| now.listed(&machine));
        });
        let looks = all.clone();
        kit.work.every("sleep", LOOKS, move || {
            let all = looks.clone();
            async move {
                let needed = all.0.needs.ask(None, all.0.kit.clock.now() + SOON).await;
                all.change(move |now| now.look(&needed)).await
            }
        });
        Ok(all)
    }

    /// Wakes the workspace if it sleeps, and waits until it is there: as long as that may take, or until whoever waits gives
    /// up, and it goes on to wake then. The error is why it is not there, for those who run the server.
    pub async fn wake(&self, account: &str, why: Why) -> Result<(), String> {
        let said = self.is_needed(account, why).await?;
        timeout(self.0.times.wake, said).await.map_or_else(|_| away(), |said| said.unwrap_or_else(|_| away()))
    }

    /// Whether [`Self::wake`] would bring the workspace now.
    pub fn reachable(&self, everyone: &Everyone<'_>, account: &str, why: Why) -> Answer<Reachable> {
        const LEAST: Duration = Duration::from_secs(60);
        let Some(mut kept) = kept::Kept::of(everyone, account)? else { return Ok(Reachable::No) };
        let is_stuck = match kept.state {
            SleepState::Awake => return Ok(if self.0.lines.is_open(account) { Reachable::Now } else { Reachable::No }),
            SleepState::Waking => kept.failed.is_some(),
            SleepState::Asleep | SleepState::FallingAsleep => {
                let again = kept.disturbed_at(why).and_then(|last| *last).map(|last| last + self.0.times.others);
                if let Some(again) = again.filter(|again| *again > everyone.now()) {
                    let Wait(left) = Wait::until(again, everyone.now());
                    return Ok(Reachable::After(Wait(left.max(LEAST))));
                }
                kept.state == SleepState::Asleep && !self.0.known.machines().contains_key(account)
            }
        };
        Ok(if is_stuck { Reachable::After(Wait(LEAST)) } else { Reachable::Woken })
    }

    /// The same for whoever does not wait for it: whether it is there already, as one is that was about to sleep.
    pub async fn is_awake_for(&self, account: &str, why: Why) -> bool {
        self.is_needed(account, why).await.is_ok_and(|mut said| matches!(said.try_recv(), Ok(Ok(()))))
    }

    /// Something needs the workspace. What comes back hears once that it is there, or why it is not.
    async fn is_needed(&self, account: &str, why: Why) -> Result<oneshot::Receiver<Result<(), String>>, String> {
        let (says, said) = oneshot::channel();
        if self.0.known.states().get(account).is_none_or(|is| is.state == SleepState::Awake) {
            _ = says.send(if self.0.lines.is_open(account) { Ok(()) } else { away() });
        } else {
            let account = account.into();
            self.change(move |now| now.needed(&account, why, says)).await.map_err(|error| error.to_string())?;
        }
        Ok(said)
    }

    /// A page of the account is open until this is dropped. It wakes the workspace, which does not sleep meanwhile.
    pub fn page(&self, account: &Arc<str>) -> PageOpen {
        let opened = Arc::clone(account);
        self.later(move |now| now.page_opened(&opened));
        PageOpen { sleep: self.clone(), account: Arc::clone(account) }
    }

    /// Whether it is not awake, and there is a machine that can start it.
    pub(crate) fn is_asleep(&self, account: &str) -> bool {
        self.0.known.states().get(account).is_some_and(|is| is.state != SleepState::Awake) && self.0.known.machines().contains_key(account)
    }

    pub fn is_waking(&self, account: &str) -> bool {
        self.0.known.states().get(account).is_some_and(|is| matches!(is.state, SleepState::Waking | SleepState::FallingAsleep))
    }

    /// Whether it sleeps or is on its way there or back, on a machine that starts it.
    pub(crate) fn can_wake(&self, account: &str) -> bool {
        self.0.known.states().get(account).is_some_and(|is| is.state != SleepState::Awake) && self.0.known.machines().contains_key(account)
    }

    /// Whether this workspace sleeps at times, so that what it found out is worth keeping for when it does.
    pub(crate) fn is_possible(&self, account: &str) -> bool {
        !self.0.times.after.is_zero() && self.0.known.machines().contains_key(account)
    }

    /// The runner of the account's workspace connected.
    pub(crate) fn runner_came(&self, everyone: &Everyone<'_>, account: &Arc<str>) -> Answer<()> {
        self.with(everyone, |now| now.runner_came(account))
    }

    /// Wakes it for its person, who does not wait for it.
    pub(crate) fn try_again(&self, everyone: &Everyone<'_>, account: &Arc<str>) -> Answer<()> {
        self.with(everyone, |now| now.wake(account, Why::Retry))
    }

    /// The account lets its workspace sleep, or no longer.
    pub fn allow(&self, everyone: &Everyone<'_>, account: &Arc<str>, may_sleep: bool) -> Answer<()> {
        self.with(everyone, |now| now.allow(account, may_sleep))
    }

    pub fn status(&self, everyone: &Everyone<'_>, account: &str) -> Answer<Option<Sleeping>> {
        Ok(kept::Kept::of(everyone, account)?.map(|kept| self.sleeping(&kept)))
    }

    fn sleeping(&self, kept: &kept::Kept) -> Sleeping {
        Sleeping { state: kept.state, since: kept.since, failed: kept.failed, possible: self.is_possible(&kept.account), on: kept.may_sleep }
    }

    /// Puts the workspace to sleep for an operator, when it is needed for nothing. The error is why it does not sleep.
    /// `anyway`: also when its account does not let it.
    pub(crate) async fn put_to_sleep(&self, account: &Arc<str>, anyway: bool) -> Result<(), String> {
        let needed = self.0.needs.ask(Some(account), self.0.kit.clock.now() + SOON).await;
        let (says, said) = oneshot::channel();
        let account = Arc::clone(account);
        self.change(move |now| now.put_to_sleep(&account, anyway, &needed, says)).await.map_err(|error| error.to_string())?;
        said.await.unwrap_or_else(|_| Err("the hub ended meanwhile".to_owned()))
    }

    /// Wakes the workspace for an operator, and waits for it. The error is why it is not awake.
    pub(crate) async fn wake_up(&self, account: &Arc<str>) -> Result<(), String> {
        let (says, said) = oneshot::channel();
        let of = Arc::clone(account);
        self.change(move |now| now.wake_up(&of, says)).await.map_err(|error| error.to_string())?;
        said.await.unwrap_or_else(|_| Err("the hub ended meanwhile".to_owned()))
    }

    /// Asks the runner whether its workspace can be stopped now. `question`: which of the times that it is asked.
    fn ask_runner(&self, account: Arc<str>, question: u64) {
        let all = self.clone();
        self.0.kit.work.stay(async move {
            let outcome = match all.0.lines.ask(&account, Trigger::new(triggers::Sleep {})) {
                Some(asked) => Some(asked.outcome().await),
                None => None,
            };
            let _going = all.0.kit.work.going();
            let needed = all.0.needs.ask(Some(&account), all.0.kit.clock.now() + SOON).await;
            let answered = Asked { question, outcome };
            all.did(all.change(move |now| now.answered(&account, answered, &needed)).await);
        });
    }

    /// The machine of a workspace that is to wake has no room for it: somebody else there may sleep instead.
    fn look_for_room(&self, account: Arc<str>) {
        let all = self.clone();
        self.0.kit.work.begin(async move {
            let needed = all.0.needs.ask(None, all.0.kit.clock.now() + SOON).await;
            all.did(all.change(move |now| now.make_room(&account, &needed)).await);
        });
    }

    /// Looks at the workspace again after a while, unless it became something else until then.
    fn look_after(&self, wait: Duration, account: Arc<str>, turn: u64) {
        let all = self.clone();
        self.0.kit.work.stay(async move {
            sleep(wait).await;
            let _going = all.0.kit.work.going();
            all.did(all.change(move |now| now.is_late(&account, turn)).await);
        });
    }

    /// Decides something about the workspaces, in a change of what is between the accounts.
    fn with(&self, everyone: &Everyone<'_>, what: impl FnOnce(&mut Now<'_>) -> Answer<()>) -> Answer<()> {
        let remembered = self.0.memory.lock().unwrap_or_else(PoisonError::into_inner);
        let mut now = Now::of(self, everyone, remembered);
        what(&mut now)?;
        now.tell()
    }

    async fn change(&self, what: impl FnOnce(&mut Now<'_>) -> Answer<()> + Send + 'static) -> Answer<()> {
        let all = self.clone();
        self.0.kit.change_all(move |everyone| all.with(everyone, what)).await
    }

    /// Does it also when nobody waits for it.
    fn later(&self, what: impl FnOnce(&mut Now<'_>) -> Answer<()> + Send + 'static) {
        let all = self.clone();
        drop(self.0.kit.change_all(move |everyone| {
            let done = all.with(everyone, what);
            if let Err(error) = &done {
                all.0.kit.log.warn("sleep.broken", &[("error", error)]);
            }
            done
        }));
    }

    fn did(&self, done: Answer<()>) {
        if let Err(error) = done {
            self.0.kit.log.warn("sleep.broken", &[("error", &error)]);
        }
    }

    fn next(&self) -> u64 {
        self.0.next.fetch_add(1, Ordering::Relaxed)
    }
}

/// A page of an account that is open.
pub struct PageOpen {
    sleep: Sleep,
    account: Arc<str>,
}

impl Drop for PageOpen {
    fn drop(&mut self) {
        let account = Arc::clone(&self.account);
        self.sleep.later(move |now| now.page_closed(&account));
    }
}

fn away() -> Result<(), String> {
    Err("its runner is not connected".to_owned())
}

/// The account lets its workspace sleep, or no longer, on a server that has no machines now.
pub(crate) fn allow(everyone: &Everyone<'_>, account: &str, may_sleep: bool) -> Answer<()> {
    match kept::Kept::of(everyone, account)? {
        Some(kept) => kept::Kept { may_sleep, ..kept }.keep(everyone),
        None => Ok(()),
    }
}

pub(crate) fn state(everyone: &Everyone<'_>, account: &str) -> Answer<SleepState> {
    Ok(kept::Kept::of(everyone, account)?.map_or(SleepState::Awake, |kept| kept.state))
}

/// Every workspace that sleeps, or did, for an operator: a line each.
pub(crate) fn listed(everyone: &Everyone<'_>) -> Answer<Vec<String>> {
    let mut all = kept::Kept::all(everyone)?;
    all.sort_by(|a, b| a.handle.cmp(&b.handle));
    let time = |at: Option<Time>| moment(at.map(|at| at.to_string()).as_deref());
    let line = |kept: kept::Kept| {
        let woke = kept.woke_for.map_or_else(|| "never woken".to_owned(), |why| format!("woke for {} at {}", why.word(), time(kept.woke_at)));
        let count = kept::wakes_today(everyone, &kept.account)?;
        let wakes = if count == 1 { "wake" } else { "wakes" };
        let failed = kept.failed.map(|why| format!("last wake failed ({})", why.word()));
        let more: Vec<_> = failed.into_iter().chain((!kept.may_sleep).then(|| "sleeping switched off by its account".to_owned())).collect();
        let more = if more.is_empty() { String::new() } else { format!("; {}", more.join(", ")) };
        Ok(format!("{:<20} {:<15} since {}  {woke}; {count} {wakes} in the last day{more}", kept.handle, kept.state.word(), time(Some(kept.since))))
    };
    all.into_iter().map(line).collect()
}

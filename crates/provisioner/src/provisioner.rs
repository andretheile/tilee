//! The provisioner as it runs: it brings together the [desk](Desk), where things are decided, the [hub](Hub) and the
//! [machine](Machine), and does what the desk says.

use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use anyhow::{Context as _, Result};
use tilee_clock::Clock;
use tilee_log::Log;
use tilee_rules::provisioning::{Capacity, Code, Inventory, Job, Workspace, WorkspaceToken};
use tokio::sync::{Notify, watch};
use tokio::task::JoinSet;
use tokio::time::{sleep, timeout};

use crate::commands::{self, Asked};
use crate::desk::{Action, Desk, Failed};
use crate::hub::{Heard, Hub, read_token};
use crate::machine::Machine;
use crate::settings::Settings;
use crate::state::State;

/// So many lines a minute may a hub cause.
const HUBS_LINES: u32 = 60;
/// How often everything is looked at that time alone changes.
const BETWEEN_ROUNDS: Duration = Duration::from_secs(15);
/// How often the hub hears what the machine has when nothing here changed it.
const BETWEEN_INVENTORIES: Duration = Duration::from_secs(5 * 60);
/// How often there may be a command of the administrator's.
const BETWEEN_COMMANDS: Duration = Duration::from_millis(500);
/// How long what runs may take to end when the program stops. Docker kills it after 120 seconds.
const TO_END: Duration = Duration::from_secs(100);
/// And how long the hub is told of that.
const LAST_WORDS: Duration = Duration::from_secs(5);

pub(crate) struct Provisioner {
    pub settings: Arc<Settings>,
    pub clock: Clock,
    pub log: Log,
    pub machine: Machine,
    pub hub: Hub,
    desk: Mutex<Desk>,
    /// The scripts and calls of the jobs that run.
    runs: Mutex<JoinSet<()>>,
    /// The hub is to be shown what the machine has.
    inventory: Notify,
    /// Whoever makes a round has it, so that nothing is looked after twice at once.
    turn: tokio::sync::Mutex<()>,
}

/// A provisioner that runs, until it is stopped. Dropped, it ends as if it was killed.
pub struct Running {
    pub(crate) provisioner: Arc<Provisioner>,
    stopping: watch::Sender<bool>,
    connection: JoinSet<()>,
    rounds: JoinSet<()>,
    others: JoinSet<()>,
}

/// Starts a provisioner with what the last one in its state folder left. An error says why it cannot run.
pub fn start(settings: Settings, clock: Clock, log: Log) -> Result<Running> {
    let folder = commands::folder(&settings).with_context(|| format!("its state folder {} is not writable", settings.state_dir.display()))?;
    let settings = Arc::new(settings);
    let hub_log = log.limited(HUBS_LINES);
    let desk = Desk::open(settings.clone(), clock.clone(), log.clone(), hub_log.clone())?;
    say_what_starts(&settings, desk.state(), &log);
    let provisioner = Arc::new(Provisioner {
        hub: Hub::new(&settings, clock.clone(), hub_log),
        machine: Machine::new(settings.clone()),
        desk: Mutex::new(desk),
        runs: Mutex::default(),
        inventory: Notify::new(),
        turn: tokio::sync::Mutex::default(),
        settings,
        clock,
        log,
    });
    // What the desk has to say after the start.
    provisioner.desk(|_| ());

    let stopping = watch::Sender::new(false);
    let (mut connection, mut rounds, mut others) = (JoinSet::new(), JoinSet::new(), JoinSet::new());
    let this = provisioner.clone();
    connection.spawn(async move { this.hub.run(|heard| this.hears(heard)).await });
    let (this, mut stopped) = (provisioner.clone(), stopping.subscribe());
    rounds.spawn(async move {
        // A round that is under way is ended, also when the program stops.
        while !*stopped.borrow_and_update() {
            this.round().await;
            _ = timeout(BETWEEN_ROUNDS, stopped.changed()).await;
        }
    });
    let this = provisioner.clone();
    others.spawn(async move {
        loop {
            this.show_inventory().await;
            _ = timeout(BETWEEN_INVENTORIES, this.inventory.notified()).await;
        }
    });
    let this = provisioner.clone();
    others.spawn(async move {
        loop {
            if let Err(error) = this.obey_all(&folder).await {
                this.log.error("command.failed", &[("error", &format!("{error:#}"))]);
            }
            sleep(BETWEEN_COMMANDS).await;
        }
    });
    Ok(Running { provisioner, stopping, connection, rounds, others })
}

impl Running {
    /// Comes back only when a part of it has failed and it cannot go on.
    pub async fn failed(&mut self) {
        tokio::select! {
            _ = self.connection.join_next() => {}
            _ = self.rounds.join_next() => {}
            _ = self.others.join_next() => {}
        }
    }

    /// Takes no more jobs, lets what runs end, and tells the hub what it can.
    pub async fn stop(mut self) {
        let provisioner = &self.provisioner;
        provisioner.desk(Desk::stop);
        self.stopping.send_replace(true);
        let mut runs = std::mem::take(&mut *provisioner.runs.lock().unwrap_or_else(PoisonError::into_inner));
        let ended = async {
            while runs.join_next().await.is_some() {}
            // A deletion that a round began is finished and written down.
            self.rounds.join_next().await;
        };
        // What does not end in time is told as interrupted at the next start.
        _ = timeout(TO_END, ended).await;
        provisioner.hub.close();
        _ = timeout(LAST_WORDS, self.connection.join_next()).await;
        provisioner.desk(|desk| _ = desk.save());
        provisioner.log.info("provisioner.stopped", &[]);
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        // They have the provisioner, which has them.
        self.provisioner.runs.lock().unwrap_or_else(PoisonError::into_inner).abort_all();
    }
}

fn say_what_starts(settings: &Settings, state: &State, log: &Log) {
    log.info(
        "provisioner.started",
        &[
            ("machine", &settings.machine),
            ("image", &settings.image),
            ("memory", &settings.memory),
            ("cpus", &settings.cpus),
            ("pids", &settings.pids),
            ("allowance", &settings.allowance),
            ("maxWorkspaces", &settings.max_workspaces),
            ("memoryBudget", &settings.memory_budget),
            ("createsPerDay", &settings.creates_per_day),
            ("removesPerDay", &settings.removes_per_day),
            ("graceDays", &settings.grace_days),
            ("sleep", &settings.sleeps),
            ("paused", &state.paused),
            ("held", &state.held.len()),
            ("pendingDeletions", &state.deletions.len()),
        ],
    );
    if settings.is_test_build {
        let message = "THIS PROVISIONER WAS BUILT FOR TESTS (BOARD_TEST_BUILD): never run it on a server; its bounds on stopping a workspace may be weakened here";
        log.warn("provisioner.test-build", &[("message", &message), ("youngSeconds", &settings.young_seconds), ("stopsPerHour", &settings.stops_per_hour)]);
    }
    if !settings.not_obeyed.is_empty() {
        let reason = "this provisioner was not built for tests: it keeps no stop within 2 minutes of a start and at most 6 stops an hour";
        log.warn("provisioner.test-settings-ignored", &[("names", &settings.not_obeyed.join(",")), ("reason", &reason)]);
    }
    if let Err(error) = read_token(&settings.token_file) {
        // It is read again for every connection.
        log.warn("provisioner.no-token", &[("reason", &format!("{error:#}"))]);
    }
}

impl Provisioner {
    /// Asks the desk something or tells it something, and does what follows from it before anybody else is there. So the
    /// hub hears everything in the order in which it was decided. The desk is never kept while anything is waited for.
    pub fn desk<T>(self: &Arc<Self>, at_the_desk: impl FnOnce(&mut Desk) -> T) -> T {
        let mut desk = self.desk.lock().unwrap_or_else(PoisonError::into_inner);
        let answer = at_the_desk(&mut desk);
        for action in desk.settle() {
            match action {
                Action::Tell(job, report) => self.hub.tell(job, report),
                Action::Forget(job) => self.hub.forget(&job),
                Action::Work(job, token) => self.begin(job, token),
                Action::ShowInventory => self.inventory.notify_one(),
                Action::ConnectAnew(reason) => self.hub.connect_anew(&reason),
            }
        }
        answer
    }

    /// Carries out the administrator's commands that wait, one after the other.
    async fn obey_all(self: &Arc<Self>, folder: &Path) -> Result<()> {
        while let Some(asked) = Asked::next(folder)? {
            let said = self.obey(asked.command.clone()).await;
            asked.answer(&said)?;
        }
        Ok(())
    }

    fn hears(self: &Arc<Self>, heard: Heard) {
        self.desk(|desk| match heard {
            Heard::Connected => desk.connected(),
            Heard::Job(delivered) => desk.deliver(delivered),
            Heard::Answer(job, report, answer) => desk.answered(&job, &report, &answer),
        });
    }

    fn begin(self: &Arc<Self>, job: Job, token: Option<WorkspaceToken>) {
        let (this, id) = (self.clone(), job.id.clone());
        let mut runs = self.runs.lock().unwrap_or_else(PoisonError::into_inner);
        while runs.try_join_next().is_some() {}
        runs.spawn(async move {
            let mut work = JoinSet::new();
            let worker = this.clone();
            work.spawn(async move { worker.work(&job, token).await });
            // A panic ends this one job.
            let outcome = work.join_next().await.and_then(Result::ok);
            let outcome = outcome.unwrap_or_else(|| Err(Failed::new(Code::DockerError, "The provisioner itself failed at this job; its log on the machine says where.")));
            this.desk(|desk| desk.end(&id, outcome));
        });
    }

    /// Looks at everything that changes without anybody saying so. A Docker that cannot be asked about one of them stops
    /// none of the others.
    pub async fn round(self: &Arc<Self>) {
        let _turn = self.turn.lock().await;
        self.desk(Desk::tick);
        if let Err(error) = self.look_after_what_was_cut_off().await {
            self.log.warn("workspace.not-looked-at", &[("reason", &format!("what an interrupted removal took could not be looked at: {error:#}"))]);
        }
        self.delete_volumes().await;
        if let Err(error) = self.look_after_adoptions().await {
            self.log.warn("workspace.not-looked-at", &[("reason", &format!("the adoptions could not be checked: {error:#}"))]);
        }
    }

    async fn show_inventory(self: &Arc<Self>) {
        if self.hub.connected_since().is_some() {
            self.hub.show(self.inventory().await).await;
        }
    }

    /// What this machine has: every workspace, whoever made it, and those whose volumes are left.
    pub async fn inventory(self: &Arc<Self>) -> Result<Inventory> {
        let (settings, census) = (&*self.settings, self.machine.census(false).await?);
        Ok(self.desk(|desk| {
            let state = desk.state();
            let delete_at = |handle| state.deletion(handle).map(|deletion| deletion.delete_at);
            let there = census.workspaces.iter().map(|(handle, container)| Workspace {
                handle: handle.clone(),
                running: container.running,
                managed: state.manages(handle, container.made_here) || state.adopted(handle) == Some(&container.id),
                memory: container.memory,
                delete_at: delete_at(handle),
                sleep: settings.sleeps.then(|| state.may_sleep(handle, container.made_here)),
            });
            let removed = state.deletions.iter().filter(|deletion| census.workspaces.iter().all(|(handle, _)| *handle != deletion.handle));
            let removed = removed.map(|deletion| Workspace {
                handle: deletion.handle.clone(),
                running: false,
                managed: true,
                memory: 0,
                delete_at: Some(deletion.delete_at),
                sleep: settings.sleeps.then_some(false),
            });
            Inventory {
                machine: settings.machine.clone(),
                workspaces: there.chain(removed).collect(),
                capacity: Capacity {
                    max_workspaces: settings.max_workspaces,
                    workspaces: census.workspaces.len(),
                    memory_budget: settings.memory_budget.bytes,
                    memory_committed: census.counted(settings, None).1,
                },
            }
        }))
    }
}

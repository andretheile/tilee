//! The room of a project: its folder, its user and its way out.
//!
//! Whatever runs as a project's user can look at everything else that does. So one thing at a time has the room, a
//! script, a job or a step of the runner's own, and nothing of it is left there when the next one comes.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde::de::DeserializeOwned;
use tilee_rules::projects::Host;
use tilee_workspace::projects::{Ask, FOLDERS};
use tilee_workspace::refusal::Refusal;
use tilee_workspace::request::Failure;
use tilee_workspace::size::Size;
use tokio::runtime::Handle;
use tokio::sync::mpsc::UnboundedSender;
use tokio::sync::watch;
use tokio::time::{Instant, timeout_at};

use super::place::SEARCH_PATH;
use super::proxy::Gate;
use crate::allowance::Allowance;
use crate::users::{Command, Slot, User, Users};

const HELPER: &str = "/opt/board/runner/exec/board-project";
/// So long a step of the runner waits for a script of the project.
const FOR_A_SCRIPT: Duration = Duration::from_secs(120);
/// And everybody for the end of what had the room before.
const FOR_AN_END: Duration = Duration::from_secs(30);
/// After a script the folder is measured no more often than this. A step and a job change more.
const MEASURED: Duration = Duration::from_secs(10 * 60);

/// Who has a room.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum By {
    Script,
    Job,
    Step,
    /// Nobody any more, but all that runs as its user is still being ended.
    Ending,
}

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Room(Arc<Inner>);

struct Inner {
    slot: Slot,
    gate: Gate,
    by: watch::Sender<Option<By>>,
    measured: Mutex<Option<Instant>>,
    with: With,
}

/// What every room is made with.
#[derive(Clone)]
pub struct With {
    pub users: Users,
    pub allowance: Allowance,
    /// Hears of a room in which something is left that could not be ended.
    pub left: UnboundedSender<(Slot, Refusal)>,
}

impl Room {
    pub fn new(slot: Slot, with: With) -> Self {
        Self(Arc::new(Inner { slot, gate: Gate::default(), by: watch::Sender::new(None), measured: Mutex::default(), with }))
    }

    pub fn slot(&self) -> Slot {
        self.0.slot
    }

    pub fn gate(&self) -> &Gate {
        &self.0.gate
    }

    pub fn folder(&self) -> PathBuf {
        Path::new(FOLDERS).join(User::Project(self.0.slot).name())
    }

    pub fn is_free(&self) -> bool {
        self.0.by.borrow().is_none()
    }

    /// Whether the runner does something here itself.
    pub fn is_in_step(&self) -> bool {
        *self.0.by.borrow() == Some(By::Step)
    }

    /// Gives it to a script or a job. Nothing: something else has it.
    pub async fn enter(&self, by: By) -> Option<Turn> {
        self.take(by, FOR_AN_END, |by| by == By::Ending).await.ok()
    }

    /// Gives it to the runner itself, once a script that has it is over; or says why not now.
    pub async fn step(&self) -> Result<Step, Failure> {
        let turn = self.take(By::Step, FOR_A_SCRIPT, |by| by != By::Job).await;
        self.begin(turn.map_err(|by| if by == By::Job { "a job of this project runs; try again when it has ended" } else { "the project is busy; try again in a minute" })).await
    }

    /// The same, when nothing has it now.
    pub async fn step_now(&self) -> Option<Result<Step, Failure>> {
        let turn = self.take(By::Step, Duration::ZERO, |_| false).await.ok()?;
        Some(self.begin(Ok(turn)).await)
    }

    async fn begin(&self, turn: Result<Turn, &str>) -> Result<Step, Failure> {
        let turn = turn.map_err(|why| Failure::from(Refusal::new("busy", why)))?;
        // Until it asks for something, nothing goes out.
        self.0.gate.only(Vec::new(), 0);
        let step = Step(turn);
        // Nothing may run beside it: git has the person's secret in its environment.
        self.0.with.users.end_all(User::Project(self.0.slot)).await?;
        Ok(step)
    }

    /// Takes it, or says who has it: one for whom nobody waits, or it took too long.
    async fn take(&self, by: By, patience: Duration, waits_for: impl Fn(By) -> bool) -> Result<Turn, By> {
        let (until, mut changes) = (Instant::now() + patience, self.0.by.subscribe());
        loop {
            if self.0.by.send_if_modified(|now| now.is_none() && now.replace(by).is_none()) {
                return Ok(Turn { room: self.clone(), by });
            }
            let Some(now) = *changes.borrow_and_update() else { continue };
            if !waits_for(now) || timeout_at(until, changes.changed()).await.is_err() {
                return Err(now);
            }
        }
    }

    /// Ends what `by` left, and looks how large the folder is now.
    async fn settle(self, by: By) {
        let Inner { slot, with: With { users, allowance, left, .. }, .. } = &*self.0;
        match users.end_all(User::Project(*slot)).await {
            Ok(_) if by != By::Script || self.is_measured_long_ago() => {
                if let Ok(Size { bytes, .. }) = self.ask(&Ask::Size).await {
                    allowance.is_taken_by_project(*slot, bytes);
                }
            }
            Ok(_) => {}
            Err(refusal) => _ = left.send((*slot, refusal)),
        }
        self.0.by.send_replace(None);
    }

    fn is_measured_long_ago(&self) -> bool {
        let mut measured = self.0.measured.lock().unwrap_or_else(PoisonError::into_inner);
        let is_long_ago = measured.is_none_or(|at| at.elapsed() >= MEASURED);
        if is_long_ago {
            *measured = Some(Instant::now());
        }
        is_long_ago
    }

    async fn ask<T: DeserializeOwned>(&self, ask: &Ask) -> Result<T, Failure> {
        let users = &self.0.with.users;
        let env = BTreeMap::from([("PATH".to_owned(), SEARCH_PATH.to_owned()), ("LANG".to_owned(), "C.UTF-8".to_owned())]);
        let command = Command { program: HELPER.to_owned(), args: Vec::new(), env, folder: self.folder() };
        users.ask_helper(User::Project(self.0.slot), command, ask, ask.within()).await
    }
}

/// The room is somebody's until this is dropped. Then everything that runs as its user is ended.
pub struct Turn {
    room: Room,
    by: By,
}

impl Drop for Turn {
    fn drop(&mut self) {
        self.room.0.by.send_replace(Some(By::Ending));
        // When the runner itself ends, the container does too.
        if let Ok(runtime) = Handle::try_current() {
            runtime.spawn(self.room.clone().settle(self.by));
        }
    }
}

/// The runner does something in the room itself, through the helper that runs as the project's user.
pub struct Step(Turn);

impl Step {
    pub fn slot(&self) -> Slot {
        self.0.room.slot()
    }

    /// Has the helper do one thing, for which it reaches these hosts alone and moves at most so many bytes.
    pub async fn ask<T: DeserializeOwned>(&self, ask: &Ask, hosts: Vec<Host>, bytes: u64) -> Result<T, Failure> {
        let room = &self.0.room;
        room.0.gate.only(hosts, bytes);
        let answer = room.ask(ask).await;
        room.0.gate.only(Vec::new(), 0);
        answer
    }

    /// The same for something that reaches nothing.
    pub async fn ask_inside<T: DeserializeOwned>(&self, ask: &Ask) -> Result<T, Failure> {
        self.0.room.ask(ask).await
    }
}

impl Drop for Step {
    fn drop(&mut self) {
        self.0.room.0.gate.as_agreed();
    }
}

#[cfg(test)]
pub mod tests {
    use tokio::sync::mpsc::unbounded_channel;

    use super::*;

    /// Without users apart nothing in it can be ended or measured.
    pub async fn room(slot: u8) -> Room {
        let (_web, hub) = crate::hub::tests::hub(|_| std::future::ready(tilee_stand_ins::Reply::ok("{}".to_owned()))).await;
        let (users, allowance, left) = (Users::together(), crate::allowance::tests::of_nothing(&hub), unbounded_channel().0);
        Room::new(slot.try_into().unwrap(), With { users, allowance, left })
    }

    #[tokio::test(start_paused = true)]
    async fn one_thing_at_a_time_has_a_room() {
        let room = room(1).await;
        assert!(room.is_free());
        let script = room.enter(By::Script).await.unwrap();
        assert!(!room.is_free() && room.enter(By::Script).await.is_none() && room.enter(By::Job).await.is_none() && room.step_now().await.is_none());
        // A step waits for a script, and what comes meanwhile does not.
        let step = tokio::spawn({
            let room = room.clone();
            async move { room.step().await }
        });
        tokio::time::sleep(Duration::from_secs(60)).await;
        assert!(!step.is_finished() && !room.is_in_step());
        drop(script);
        let step = step.await.unwrap().unwrap();
        assert!(room.is_in_step() && room.enter(By::Job).await.is_none());
        drop(step);
        // Whoever comes while it is being emptied has it then.
        let job = room.enter(By::Job).await.unwrap();
        assert_eq!(room.step().await.err().unwrap().message, "a job of this project runs; try again when it has ended");
        drop(job);
        let _script = room.enter(By::Script).await.unwrap();
        assert_eq!(room.step().await.err().unwrap().message, "the project is busy; try again in a minute");
    }
}

//! Whose the programs are that speak with the runner through `bin/board`. None of them has a token: a caller is known by
//! the process that it is, which the kernel names and no program can choose.
//!
//! The runner knows the programs that it started: whatever comes from one of them is that one's. The commands of an agent's
//! run may go as a user of their own instead, and only one run at a time has that user.

use std::fmt;
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{Arc, Weak};

use rustix::process::Pid;
use serde::Serialize;
use tilee_rules::agents::RunToken;
use tilee_rules::names::TileName;
use tilee_rules::run_paths::RunKind;
use tilee_workspace::processes;
use tilee_workspace::refusal::Result;
use tokio::sync::{Mutex, RwLock};
use tokio::time::Instant;

use crate::hub::{Id, Passed};
use crate::users::{Running, User};

/// What a tile's script does.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Does {
    Refresh,
    Connect,
    Job,
}

impl Does {
    /// As whom it runs when it is in no project: a job as somebody else, so that the other scripts go on meanwhile.
    pub const fn user(self) -> User {
        match self {
            Self::Refresh | Self::Connect => User::Script,
            Self::Job => User::Job,
        }
    }
}

/// Whose a program is.
pub enum Caller {
    Script(Script),
    Run(Run),
}

/// A tile's script that runs.
pub struct Script {
    pub tile: TileName,
    pub does: Does,
    /// As whom it runs.
    pub user: User,
    /// The last answer to its asking for a routine, and until when that holds. Locked while it waits for one.
    pub asked: Mutex<Option<(Passed, Instant)>>,
}

/// An agent's run that goes.
pub struct Run {
    pub id: Id,
    pub kind: RunKind,
    /// What it shows to the hub. Its programs never see it.
    pub token: RunToken,
    /// What its person wrote, word for word.
    pub message: String,
    /// Its agent's own web tools open pages: what the run reads could leave in an address.
    pub opens_pages: bool,
}

impl Script {
    pub fn new(tile: TileName, does: Does, user: User) -> Self {
        Self { tile, does, user, asked: Mutex::default() }
    }
}

impl fmt::Display for Caller {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Script(Script { tile, does: Does::Refresh, .. }) => write!(f, "a refresh script of {tile}"),
            Self::Script(Script { tile, does: Does::Connect, .. }) => write!(f, "a connect script of {tile}"),
            Self::Script(Script { tile, does: Does::Job, .. }) => write!(f, "a job of {tile}"),
            Self::Run(run) => run.fmt(f),
        }
    }
}

impl fmt::Display for Run {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(if self.kind == RunKind::Builder { "a builder's run" } else { "an assistant's or routine's run" })
    }
}

/// Where a process belongs, as it was when it connected.
#[derive(Clone, Debug)]
pub struct Place {
    user: u32,
    above: Vec<i32>,
}

impl Place {
    pub fn of(user: u32, process: i32) -> Self {
        Self { user, above: processes::above(process) }
    }
}

/// Who may ask. A copy of it is the same one.
#[derive(Clone, Default)]
pub struct Callers(Arc<RwLock<Vec<Known>>>);

struct Known {
    /// The first of its processes, or 0 while it has none.
    leader: Arc<AtomicI32>,
    /// Whose processes are all its own.
    user: Option<u32>,
    caller: Weak<Caller>,
}

/// Somebody who is known for as long as this is held.
pub struct Going {
    leader: Arc<AtomicI32>,
    _caller: Arc<Caller>,
}

impl Going {
    /// This is the first of its processes now.
    pub fn has_started(&self, leader: Pid) {
        self.leader.store(leader.as_raw_pid(), Ordering::Relaxed);
    }
}

impl Known {
    fn has(&self, place: &Place) -> bool {
        self.user == Some(place.user) || place.above.contains(&self.leader.load(Ordering::Relaxed))
    }
}

impl Callers {
    /// Starts a script. It is known from its very first moment: whoever asks meanwhile waits until it is.
    pub async fn start(&self, script: Script, start: impl Future<Output = Result<Running>>) -> Result<(Running, Going)> {
        let mut callers = self.0.write().await;
        let running = start.await?;
        let going = Self::know(&mut callers, None, Caller::Script(script));
        going.has_started(running.program.session());
        Ok((running, going))
    }

    /// A run begins, whose commands all go as `user`, if that is one that nothing else runs as.
    pub async fn begin(&self, run: Run, user: Option<u32>) -> Going {
        Self::know(&mut *self.0.write().await, user, Caller::Run(run))
    }

    fn know(callers: &mut Vec<Known>, user: Option<u32>, caller: Caller) -> Going {
        let (leader, caller) = (Arc::default(), Arc::new(caller));
        callers.retain(|known| known.caller.strong_count() > 0);
        callers.push(Known { leader: Arc::clone(&leader), user, caller: Arc::downgrade(&caller) });
        Going { leader, _caller: caller }
    }

    /// Whose a process is.
    pub async fn at(&self, place: &Place) -> Option<Arc<Caller>> {
        self.0.read().await.iter().filter(|known| known.has(place)).find_map(|known| known.caller.upgrade())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_run_is_known_by_its_user_or_its_cli() {
        let callers = Callers::default();
        let run = |id: &str, kind| Run {
            id: id.to_owned().try_into().unwrap(),
            kind,
            token: format!("br_{}", "x".repeat(43)).try_into().unwrap(),
            message: String::new(),
            opens_pages: false,
        };
        let id = |caller: Option<Arc<Caller>>| caller.map(|caller| if let Caller::Run(run) = &*caller { run.id.to_string() } else { String::new() });
        let builder = callers.begin(run("b", RunKind::Builder), Some(4)).await;
        let assistant = callers.begin(run("a", RunKind::Assistant), None).await;
        let me = Place::of(7, std::process::id().try_into().unwrap());
        let of_user = Place { user: 4, above: Vec::new() };
        assert_eq!((id(callers.at(&of_user).await), id(callers.at(&me).await)), (Some("b".into()), None));
        assistant.has_started(rustix::process::getppid().unwrap());
        assert_eq!(id(callers.at(&me).await), Some("a".into()));
        drop((builder, assistant));
        assert!(callers.at(&of_user).await.is_none() && callers.at(&me).await.is_none());
    }
}

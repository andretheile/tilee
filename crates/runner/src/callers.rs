//! Whose the programs are that speak with the runner through `bin/board`. None of them has a token: a caller is known by
//! the process that it is, which the kernel names and no program can choose.
//!
//! The runner knows the programs that it started, and each leads a session of its own that all it starts is in.

use std::fmt;
use std::sync::{Arc, Weak};

use serde::Serialize;
use tilee_rules::names::TileName;
use tilee_workspace::processes;
use tilee_workspace::refusal::Result;
use tokio::sync::{Mutex, RwLock};
use tokio::time::Instant;

use crate::hub::Passed;
use crate::users::Running;

/// What a tile's script does.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Does {
    Refresh,
    Connect,
}

/// A script that runs.
pub struct Caller {
    /// The first of its processes.
    leader: i32,
    pub tile: TileName,
    pub does: Does,
    /// The last answer to its asking for a routine, and until when that holds. Locked while it waits for one.
    pub asked: Mutex<Option<(Passed, Instant)>>,
}

impl Caller {
    pub fn new(leader: i32, tile: TileName, does: Does) -> Self {
        Self { leader, tile, does, asked: Mutex::default() }
    }
}

impl fmt::Display for Caller {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let does = match self.does {
            Does::Refresh => "refresh",
            Does::Connect => "connect",
        };
        write!(f, "a {does} script of {}", self.tile)
    }
}

/// Where a process belongs, as it was when it connected: who leads its session and its group. Without users of their own,
/// as in tests, a program leads only a group.
#[derive(Clone, Copy, Debug, Default)]
pub struct Place(Option<[i32; 2]>);

impl Place {
    pub fn of(process: i32) -> Self {
        Self(processes::leaders(process))
    }
}

/// The scripts that run. A copy of it is the same one.
#[derive(Clone, Default)]
pub struct Callers(Arc<RwLock<Vec<Weak<Caller>>>>);

impl Callers {
    /// Starts a script. It is known for as long as what stands for it is held, and from its very first moment: whoever asks
    /// meanwhile waits until it is.
    pub async fn start(&self, tile: TileName, does: Does, start: impl Future<Output = Result<Running>>) -> Result<(Running, Arc<Caller>)> {
        let mut callers = self.0.write().await;
        let running = start.await?;
        let caller = Arc::new(Caller::new(running.program.session().as_raw_pid(), tile, does));
        callers.retain(|caller| caller.strong_count() > 0);
        callers.push(Arc::downgrade(&caller));
        Ok((running, caller))
    }

    /// The script that a process belongs to.
    pub async fn at(&self, place: Place) -> Option<Arc<Caller>> {
        let leaders = place.0?;
        self.0.read().await.iter().filter_map(Weak::upgrade).find(|caller| leaders.contains(&caller.leader))
    }
}

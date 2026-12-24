//! The end of every process of a user, with one signal at once.
//!
//! `kill(-1)` reaches every process that the caller may signal, which for a user without rights is every
//! process of its own; one that forks at that moment does not get away.

use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::process::ExitCode;
use std::time::{Duration, Instant};

use nix::errno::Errno;
use nix::sys::signal::{Signal, kill};
use nix::unistd::{Pid, geteuid};
use serde::{Deserialize, Serialize};

use crate::ids::Ids;
use crate::processes;
use crate::refusal::Result;
use crate::step::{self, Step};
use crate::wire;

/// How long it may take before it is said what is left.
const LIMIT: Duration = Duration::from_secs(10);

/// What an end came to.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Ended {
    /// How many processes there were.
    pub ended: usize,
    /// How many are still there.
    pub left: usize,
    /// How often a security module kept the signal from one of them, such as Docker's from a process that
    /// `docker exec` is about to start. It is tried again.
    pub refused: usize,
}

/// Ends every process of the user that this process works for, but this one and its keeper's.
pub(super) fn every_process(ids: Ids) -> Result<Ended> {
    let ended = processes::of_user(ids.user).len();
    let until = Instant::now() + LIMIT;
    let done = match ids.keeper {
        None => until_none_is_left(ids.user, until),
        Some(_) => apart(ids.user, until),
    };
    Ok(Ended { ended, ..done })
}

fn until_none_is_left(uid: u32, until: Instant) -> Ended {
    let mut refused = 0;
    loop {
        // Whatever it answers, the others got the signal, and what is left is looked at next.
        if kill(Pid::from_raw(-1), Signal::SIGKILL) == Err(Errno::EACCES) {
            refused += 1;
        }
        let left = processes::of_user(uid).len();
        if left == 0 || Instant::now() > until {
            return Ended { ended: 0, left, refused };
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// A process with a keeper would reach its keeper's others too, which share its real id. So one that is the
/// user alone sends the signal. The user's processes can end or stop that one before it does: it is watched,
/// and another one is tried until the time is up.
fn apart(uid: u32, until: Instant) -> Ended {
    while Instant::now() < until {
        if let Some(done) = one_try(until) {
            return done;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    Ended { left: processes::of_user(uid).len(), ..Ended::default() }
}

fn one_try(until: Instant) -> Option<Ended> {
    let left = until.saturating_duration_since(Instant::now());
    let mut one = step::start(&EndUser { millis: u64::try_from(left.as_millis()).ok()? }, "", &[]).ok()?;
    let pid = i32::try_from(one.child.id()).ok()?;
    one.socket.set_read_timeout(Some(Duration::from_millis(20))).ok()?;
    let mut answer = wire::Incoming::default();
    let done = loop {
        match answer.take(&one.socket) {
            Ok(true) => break answer.read().0.ok(),
            Ok(false) => {}
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                if processes::is_stopped(pid) || Instant::now() > until {
                    break None;
                }
            }
            // It ended without a word.
            Err(_) => break None,
        }
    };
    let _ = one.child.kill();
    let _ = one.child.wait();
    done
}

/// The process that sends the signal.
#[derive(Serialize, Deserialize)]
pub(crate) struct EndUser {
    millis: u64,
}

impl Step for EndUser {
    const NAME: &'static str = "end-every-process";

    fn run(self, _files: Vec<OwnedFd>, starter: UnixStream) -> ExitCode {
        if let Err(refusal) = Ids::user_alone() {
            eprintln!("tilee-workspace {}: {refusal}", Self::NAME);
            return ExitCode::FAILURE;
        }
        let done = until_none_is_left(geteuid().as_raw(), Instant::now() + Duration::from_millis(self.millis));
        // Whoever asked may have given up on it.
        let _ = wire::send(&starter, &done, &[]);
        ExitCode::SUCCESS
    }
}

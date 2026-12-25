//! The end of every process of a user, with one signal at once.
//!
//! `kill(-1)` reaches every process that the caller may signal, which for a user without rights is every
//! process of its own; one that forks at that moment does not get away.

use std::io;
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
use crate::refusal::{Refusal, Result};
use crate::step::{self, Started, Step};
use crate::wire;

/// How long it may take before it is said what is left.
const LIMIT: Duration = Duration::from_secs(10);
/// An ender that nothing keeps from its start is ready long before.
const START: Duration = Duration::from_secs(10);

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

/// Ends every other process of this process's user, which is this process's only id.
pub(super) fn every_other_of_mine() -> Ended {
    let uid = geteuid().as_raw();
    let ended = processes::of_user(uid).len();
    Ended { ended, ..until_none_is_left(uid, Instant::now() + LIMIT, || Ok(kill(Pid::from_raw(-1), Signal::SIGKILL))).unwrap_or_default() }
}

/// Sends the signal until it is said to stop, or no process is left. An error is the sender's own.
fn until_none_is_left(uid: u32, until: Instant, send: impl Fn() -> Result<nix::Result<()>>) -> Result<Ended> {
    let mut refused = 0;
    loop {
        // Whatever it answers, the others got the signal, and what is left is looked at next.
        if send()? == Err(Errno::EACCES) {
            refused += 1;
        }
        let left = processes::of_user(uid).len();
        if left == 0 || Instant::now() > until {
            return Ok(Ended { ended: 0, left, refused });
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Ends the processes of a user for its service.
///
/// A service with a keeper would reach its keeper's others too, which share its real id. So another process sends the
/// signal, and it stays beside the service, ready since before the first program of the user ran: a process that starts
/// can be reached by the user's until it has taken its ids, and one of theirs that sends signals without a pause would
/// keep every new one from ever ending it.
pub(super) struct Ender {
    ids: Ids,
    beside: Option<Started>,
}

impl Ender {
    pub fn new(ids: Ids) -> Self {
        Self { ids, beside: None }
    }

    /// Whoever sends the signal is there and out of the user's reach. Without it, nothing of the user's is started.
    pub fn make_ready(&mut self) -> Result<()> {
        if self.ids.keeper.is_some() && self.beside.is_none() {
            self.beside = self.start(Instant::now() + START);
            if self.beside.is_none() {
                return Err(Refusal::new("EAGAIN", "what ends its processes could not be started"));
            }
        }
        Ok(())
    }

    /// Ends every process of the user, but the service and its keeper's others.
    pub fn end_all(&mut self) -> Ended {
        if self.ids.keeper.is_none() {
            return every_other_of_mine();
        }
        let user = self.ids.user;
        let ended = processes::of_user(user).len();
        if ended == 0 && self.beside.is_none() {
            return Ended::default();
        }
        let until = Instant::now() + LIMIT;
        while Instant::now() < until {
            if let Some(beside) = self.beside.take().or_else(|| self.start(until)) {
                let left = until.saturating_duration_since(Instant::now());
                if wire::send(&beside.socket, &left, &[]).is_ok()
                    && let Some(done) = answer(&beside, until + START)
                {
                    self.beside = Some(beside);
                    return Ended { ended, ..done };
                }
                put_away(beside);
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        Ended { ended, left: processes::of_user(user).len(), ..Ended::default() }
    }

    fn start(&self, until: Instant) -> Option<Started> {
        let started = step::start(&EndUser(self.ids), "", &[]).ok()?;
        match answer::<()>(&started, until) {
            Some(()) => Some(started),
            None => {
                put_away(started);
                None
            }
        }
    }
}

/// What the process says next. None when it was ended or stopped, or the time is up.
fn answer<T: serde::de::DeserializeOwned>(of: &Started, until: Instant) -> Option<T> {
    let pid = i32::try_from(of.child.id()).ok()?;
    of.socket.set_read_timeout(Some(Duration::from_millis(20))).ok()?;
    let mut answer = wire::Incoming::default();
    loop {
        match answer.take(&of.socket) {
            Ok(true) => return answer.read().0.ok(),
            Ok(false) => {}
            Err(error) if error.kind() == io::ErrorKind::WouldBlock && !processes::is_stopped(pid) && Instant::now() < until => {}
            Err(_) => return None,
        }
    }
}

fn put_away(mut started: Started) {
    let _ = started.child.kill();
    let _ = started.child.wait();
}

/// The process that sends the signal, each time it is told how long that may take.
#[derive(Serialize, Deserialize)]
pub(crate) struct EndUser(Ids);

impl Step for EndUser {
    const NAME: &'static str = "end-every-process";

    fn run(self, _files: Vec<OwnedFd>, starter: UnixStream) -> ExitCode {
        // Not the first thread of the process does it: a signal to everybody goes by the ids of the first one, which
        // are never the user's alone.
        let done = std::thread::scope(|scope| scope.spawn(|| self.serve(&starter)).join());
        if let Ok(Err(refusal)) = done {
            eprintln!("tilee-workspace {}: {refusal}", Self::NAME);
        }
        ExitCode::FAILURE
    }
}

impl EndUser {
    /// Returns only when it cannot go on, or the service is gone.
    fn serve(&self, starter: &UnixStream) -> Result<()> {
        let Self(ids) = self;
        ids.take()?;
        wire::send(starter, &(), &[])?;
        while let Ok((limit, _)) = wire::receive::<Duration>(starter) {
            let send = || ids.as_the_user_alone(|| kill(Pid::from_raw(-1), Signal::SIGKILL));
            wire::send(starter, &until_none_is_left(ids.user, Instant::now() + limit, send)?, &[])?;
        }
        Ok(())
    }
}

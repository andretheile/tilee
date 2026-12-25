//! The end of every process of a user, with one signal at once.
//!
//! `kill(-1)` reaches every process that the caller may signal, which for a user without rights is every
//! process of its own; one that forks at that moment does not get away.

use std::io;
use std::os::unix::net::UnixStream;
use std::time::{Duration, Instant};

use nix::errno::Errno;
use nix::sys::signal::{Signal, kill};
use nix::unistd::{Pid, geteuid};
use serde::{Deserialize, Serialize};

use crate::ids::Ids;
use crate::processes;
use crate::refusal::{About as _, Refusal, Result};
use crate::step::{self, Split};
use crate::wire;

/// How long it may take before it is said what is left.
const LIMIT: Duration = Duration::from_secs(10);
/// What sends the signal answers so long after its time at the latest, or something keeps it from that.
const LATE: Duration = Duration::from_secs(10);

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
/// signal, and it stays beside the service, there since before the first program of the user ran: the user's processes
/// may be as many as the container can have, and then there is no room for one that ends them.
pub(super) struct Ender {
    ids: Ids,
    beside: Option<Split>,
}

impl Ender {
    pub fn new(ids: Ids) -> Self {
        Self { ids, beside: None }
    }

    /// Whoever sends the signal is there. Without it, nothing of the user's is started.
    pub fn make_ready(&mut self) -> Result<()> {
        if self.ids.keeper.is_some() && self.beside.is_none() {
            self.beside = Some(self.start().about("what ends its processes could not be started")?);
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
            if let Some(beside) = self.beside.take().or_else(|| self.start().ok()) {
                let left = until.saturating_duration_since(Instant::now());
                if wire::send(&beside.socket, &left, &[]).is_ok()
                    && let Some(done) = answer(&beside, until + LATE)
                {
                    self.beside = Some(beside);
                    return Ended { ended, ..done };
                }
                beside.end();
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        Ended { ended, left: processes::of_user(user).len(), ..Ended::default() }
    }

    fn start(&self) -> io::Result<Split> {
        let ids = self.ids;
        step::split(c"tilee-end", &[], |_, service| {
            // Not the first thread of the process does it: a signal to everybody goes by the ids of the first one, which
            // are never the user's alone.
            let done = std::thread::scope(|scope| scope.spawn(|| send_when_told(ids, &service)).join());
            done.unwrap_or_else(|_| Err(Refusal::new("EIO", "it ended in the middle of its work")))
        })
    }
}

/// What it says the end came to. None when a process of the user has ended or stopped it, which reaches it for as long
/// as it sends the signal, or the time is up.
fn answer(of: &Split, until: Instant) -> Option<Ended> {
    of.socket.set_read_timeout(Some(Duration::from_millis(20))).ok()?;
    let mut answer = wire::Incoming::default();
    loop {
        match answer.take(&of.socket) {
            Ok(true) => return answer.read().0.ok(),
            Ok(false) => {}
            Err(error) if error.kind() == io::ErrorKind::WouldBlock && !processes::is_stopped(of.pid.as_raw_nonzero().get()) && Instant::now() < until => {}
            Err(_) => return None,
        }
    }
}

/// Sends the signal each time it is told how long that may take. Returns only when it cannot go on, or the service is
/// gone.
fn send_when_told(ids: Ids, service: &UnixStream) -> Result<()> {
    while let Ok((limit, _)) = wire::receive::<Duration>(service) {
        let send = || ids.as_the_user_alone(|| kill(Pid::from_raw(-1), Signal::SIGKILL));
        wire::send(service, &until_none_is_left(ids.user, Instant::now() + limit, send)?, &[])?;
    }
    Ok(())
}

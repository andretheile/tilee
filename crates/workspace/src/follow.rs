//! A program that this one started, followed until its end or the end of its time.

use std::io::{PipeReader, Read as _};
use std::os::fd::{AsFd as _, BorrowedFd};
use std::process::{Child, ExitStatus};
use std::time::{Duration, Instant};

use rustix::event::{PollFd, PollFlags, Timespec, poll};
use rustix::process::{Pid, PidfdFlags, Resource, Rlimit, pidfd_open, setrlimit};

use crate::refusal::{Refusal, Result};

/// How much of the end of its errors is kept.
const ERRORS: usize = 8 * 1024;
/// After the program's own end, what it printed last is read for this long at most.
const DRAIN: Duration = Duration::from_secs(1);

pub struct Followed {
    pub status: ExitStatus,
    pub timed_out: bool,
    pub printed: Printed,
}

/// What a program has printed.
pub struct Printed {
    pub out: Vec<u8>,
    /// It printed more than it may, which is not in `out`.
    pub is_cut: bool,
    /// The end of its errors.
    pub err: Vec<u8>,
    most: usize,
    /// None once it is closed.
    stdout: Option<PipeReader>,
    stderr: Option<PipeReader>,
}

/// Follows a program that prints into these two pipes until it ends or it is `until`, and keeps at most `most` bytes of
/// what it prints. Then `end` ends what is left of it, which may hold the pipes still.
pub fn follow(child: &mut Child, (stdout, stderr): (PipeReader, PipeReader), until: Instant, most: usize, end: impl FnOnce()) -> Result<Followed> {
    let mut printed = Printed { out: Vec::new(), is_cut: false, err: Vec::new(), most, stdout: Some(stdout), stderr: Some(stderr) };
    let pid = i32::try_from(child.id()).ok().and_then(Pid::from_raw).ok_or_else(|| Refusal::new("ESRCH", "the program has no number"))?;
    let process = pidfd_open(pid, PidfdFlags::empty())?;
    let read = printed.read(until, Some(process.as_fd()));
    end();
    let timed_out = !read?;
    printed.read(Instant::now() + DRAIN, None)?;
    Ok(Followed { status: child.wait()?, timed_out, printed })
}

/// Holds this process, and what it starts from here on, to these limits for good.
pub fn limit(limits: impl IntoIterator<Item = (Resource, u64)>) -> Result<()> {
    for (what, most) in limits {
        setrlimit(what, Rlimit { current: Some(most), maximum: Some(most) })?;
    }
    Ok(())
}

impl Printed {
    /// Reads until `program` ends, or without one until nothing more can come. False when the time is up before.
    fn read(&mut self, until: Instant, program: Option<BorrowedFd<'_>>) -> Result<bool> {
        loop {
            let mut looks: Vec<PollFd<'_>> = Vec::new();
            for file in program.into_iter().chain([&self.stdout, &self.stderr].into_iter().flatten().map(|pipe| pipe.as_fd())) {
                looks.push(PollFd::from_borrowed_fd(file, PollFlags::IN));
            }
            if looks.is_empty() {
                return Ok(true);
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(false);
            }
            let patience = Timespec::try_from(left).unwrap_or(Timespec { tv_sec: 1, tv_nsec: 0 });
            rustix::io::retry_on_intr(|| poll(&mut looks, Some(&patience)))?;
            let mut ready = looks.iter().map(|look| !look.revents().is_empty()).collect::<Vec<_>>().into_iter();
            if program.is_some() && ready.next() == Some(true) {
                return Ok(true);
            }
            let (out, err) = (self.stdout.is_some() && ready.next() == Some(true), self.stderr.is_some() && ready.next() == Some(true));
            if out {
                let chunk = piece(&mut self.stdout)?;
                let room = self.most - self.out.len();
                self.is_cut |= chunk.len() > room;
                self.out.extend(chunk.into_iter().take(room));
            }
            if err {
                self.err.extend(piece(&mut self.stderr)?);
                self.err.drain(..self.err.len().saturating_sub(ERRORS));
            }
        }
    }
}

/// What a pipe has now; one that has ended is gone then.
fn piece(pipe: &mut Option<PipeReader>) -> Result<Vec<u8>> {
    let mut chunk = vec![0; 64 * 1024];
    let read = pipe.as_mut().map_or(Ok(0), |pipe| pipe.read(&mut chunk))?;
    if read == 0 {
        *pipe = None;
    }
    chunk.truncate(read);
    Ok(chunk)
}

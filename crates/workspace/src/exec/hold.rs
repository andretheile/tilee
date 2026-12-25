//! One program, from its start to the end of the last process it left behind.

use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt as _;
use std::process::{Command, Stdio};
use std::str::FromStr as _;

use command_fds::{CommandFdExt as _, FdMapping};
use nix::sys::signal::Signal;
use rustix::event::{PollFd, PollFlags, Timespec, poll};
use rustix::process::{Pid, PidfdFlags, WaitOptions, WaitStatus, pidfd_open, wait};

use super::{Answer, MAX_NUMBER, Pass, Program};
use crate::ids::Ids;
use crate::processes;
use crate::refusal::{About as _, Refusal, Result};
use crate::step;
use crate::wire::{self, borrowed};

/// Holds one program for a service, in a process of its own: starts it, passes on signals, and sees to it that whatever
/// it started ends with it. For that, every process that loses its parent below this one becomes this one's.
///
/// The files are the connection to whoever asked, the mark of the service's [`super::service::Stretch`], and those of
/// the program. The service gets one letter when the program runs, and its socket is closed when the program and all it
/// left are gone.
pub(super) fn hold(program: Program, mut files: Vec<OwnedFd>, service: &UnixStream) -> Result<()> {
    if files.is_empty() {
        return Err(Refusal::new("EINVAL", "nobody asked for the program"));
    }
    let caller = UnixStream::from(files.remove(0));
    let started = (|| {
        rustix::process::set_child_subreaper(Some(Pid::INIT))?;
        let program = start(program, files)?;
        rustix::io::write(service, b"r")?;
        Ok::<_, Refusal>(program)
    })();
    let program = match started {
        Ok(program) => program,
        Err(Refusal { code, message }) => {
            let _ = wire::send(&caller, &Answer::Failed { error: code, message }, &[]);
            return Ok(());
        }
    };
    let _ = wire::send(&caller, &Answer::Started { pid: program.as_raw_nonzero().get() }, &[]);
    let exit = stay_with(program, &caller);
    // The service hears of the end first: what is asked for next begins after it.
    let _ = service.shutdown(std::net::Shutdown::Both);
    if let Some(exit) = exit {
        let _ = wire::send(&caller, &Answer::Ended { exit }, &[]);
    }
    Ok(())
}

fn start(program: Program, files: Vec<OwnedFd>) -> Result<Pid> {
    let started = step::split(c"tilee-program", &borrowed(&files), |files, holder| program.run(files, holder)).about("start")?;
    match wire::receive::<Refusal>(&started.socket) {
        Ok((refusal, _)) => {
            let _ = started.wait();
            Err(refusal)
        }
        // Its side closed without a word: it became the program.
        Err(_) => Ok(started.pid),
    }
}

/// Waits until the program ends or whoever asked goes away, and then ends all that is left. None when nobody
/// is there to hear how it ended.
fn stay_with(program: Pid, caller: &UnixStream) -> Option<i32> {
    let mut status = None;
    let mut heard = Heard::default();
    let ended = pidfd_open(program, PidfdFlags::empty());
    let mut is_there = true;
    while status.is_none() && is_there {
        let mut waits = vec![PollFd::new(caller, PollFlags::IN)];
        waits.extend(ended.as_ref().map(|ended| PollFd::new(ended, PollFlags::IN)));
        // What detached itself and ended is collected within the second.
        let second = Timespec { tv_sec: 1, tv_nsec: 0 };
        let _ = poll(&mut waits, Some(&second));
        if !waits[0].revents().is_empty() {
            is_there = heard.pass_on(caller);
        }
        collect(program, &mut status);
    }
    processes::end_below_me();
    collect(program, &mut status);
    is_there.then(|| status.map_or(0, exit_of))
}

/// Collects what has ended, the program too.
fn collect(program: Pid, status: &mut Option<WaitStatus>) {
    while let Ok(Some((pid, its))) = wait(WaitOptions::NOHANG) {
        if pid == program {
            *status = Some(its);
        }
    }
}

fn exit_of(status: WaitStatus) -> i32 {
    status.exit_status().or(status.terminating_signal().map(|signal| -signal)).unwrap_or(0)
}

/// What came from whoever asked and is no whole line yet.
#[derive(Default)]
struct Heard(Vec<u8>);

impl Heard {
    /// Passes the signals on that have come. False when the other side is gone.
    fn pass_on(&mut self, caller: &UnixStream) -> bool {
        let mut data = [0; 4096];
        let got = match rustix::io::read(caller, &mut data) {
            Err(rustix::io::Errno::INTR) => return true,
            Err(_) | Ok(0) => return false,
            Ok(got) => got,
        };
        self.0.extend_from_slice(&data[..got]);
        while let Some(end) = self.0.iter().position(|&byte| byte == b'\n') {
            let line: Vec<u8> = self.0.drain(..=end).collect();
            if let Some(signal) = serde_json::from_slice::<Pass>(&line).ok().and_then(|pass| Signal::from_str(&pass.signal).ok()) {
                processes::signal_below_me(signal);
            }
        }
        // Nobody speaks so long without an end.
        self.0.len() < wire::MAX_LINE
    }
}

impl Program {
    /// Becomes the program: the user alone, in a session of its own, with the files of the request under their numbers
    /// and nothing else open. The first file is the mark of the service's stretch. `holder` hears why it did not.
    fn run(self, files: Vec<OwnedFd>, holder: UnixStream) -> Result<()> {
        // Out of the way of the numbers that the program's files get. The program does not get it: it closes then.
        let above = self.fds.iter().max().map_or(3, |highest| highest + 1);
        let moved = rustix::io::fcntl_dupfd_cloexec(&holder, above.clamp(3, MAX_NUMBER + 1));
        let (holder, refusal) = match moved {
            Err(error) => (holder, Refusal::from(error).about("start")),
            Ok(moved) => {
                drop(holder);
                (moved.into(), self.take_over(files))
            }
        };
        Ok(wire::send(&holder, &refusal, &[])?)
    }

    /// Returns only when it cannot be started.
    fn take_over(self, files: Vec<OwnedFd>) -> Refusal {
        match self.prepare(files) {
            Ok(mut command) => Refusal::from(command.exec()).about("exec"),
            Err(refusal) => refusal,
        }
    }

    fn prepare(self, mut files: Vec<OwnedFd>) -> Result<Command> {
        Ids::user_alone().about("setresuid")?;
        if files.len() != self.fds.len() + 1 {
            return Err(Refusal::new("EINVAL", "start: the files do not fit their numbers"));
        }
        // Only now, as the user alone, whom an end reaches: one that comes after this look ends the program, and
        // one that came before has left its mark.
        let mark = files.remove(0);
        let mut look = [PollFd::new(&mark, PollFlags::IN)];
        if poll(&mut look, Some(&Timespec::default())).about("start")? != 0 {
            return Err(Refusal::new("ECANCELED", "start: every process of the user was ended meanwhile"));
        }
        rustix::process::setsid().about("start")?;
        rustix::process::umask(rustix::fs::Mode::from_raw_mode(0o002));
        std::env::set_current_dir(&self.cwd.0).about("chdir")?;
        let mut argv = self.argv.into_iter();
        let mut command = Command::new(argv.next().unwrap_or_default());
        // Where the request has no file for one of the first three, it is nothing, never what this process has there.
        command.args(argv).env_clear().envs(self.env).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        let mappings = files.into_iter().zip(self.fds).map(|(parent_fd, child_fd)| FdMapping { parent_fd, child_fd }).collect();
        command.fd_mappings(mappings).map_err(|error| Refusal::new("EINVAL", format!("start: {error}")))?;
        Ok(command)
    }
}

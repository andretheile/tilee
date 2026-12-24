//! One program, from its start to the end of the last process it left behind.

use std::io;
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt as _;
use std::process::{Command, ExitCode, Stdio};
use std::str::FromStr as _;

use command_fds::{CommandFdExt as _, FdMapping};
use nix::sys::signal::Signal;
use rustix::event::{PollFd, PollFlags, Timespec, poll};
use rustix::process::{Pid, PidfdFlags, WaitOptions, WaitStatus, pidfd_open, wait};
use serde::{Deserialize, Serialize};

use super::{Answer, MAX_NUMBER, Pass, Program};
use crate::ids::Ids;
use crate::processes;
use crate::refusal::{About as _, Refusal, Result};
use crate::step::{self, Step};
use crate::wire::{self, borrowed};

/// Holds one program for a service: starts it, passes on signals, and sees to it that whatever it started ends
/// with it. For that, every process that loses its parent below this one becomes this one's.
///
/// Its files are the connection to whoever asked, the mark of the service's [`super::service::Stretch`], and
/// those of the program. To the service it says one letter when it has its ids, one when the program runs, and
/// closes its side when the program and all it left are gone.
#[derive(Serialize, Deserialize)]
pub(crate) struct Hold {
    pub ids: Ids,
    pub program: Program,
}

/// It has its ids: no process of the user reaches it any more.
pub(super) const READY: u8 = b'r';
/// The program runs.
pub(super) const RUNS: u8 = b'p';

impl Step for Hold {
    const NAME: &'static str = "hold";

    fn run(self, mut files: Vec<OwnedFd>, service: UnixStream) -> ExitCode {
        if files.is_empty() {
            return ExitCode::FAILURE;
        }
        let caller = UnixStream::from(files.remove(0));
        let mark = |letter: u8| Ok::<_, Refusal>(rustix::io::write(&service, &[letter]).map(drop)?);
        let started = (|| {
            self.ids.take()?;
            mark(READY)?;
            rustix::process::set_child_subreaper(Some(Pid::INIT))?;
            let program = start(self.program, files)?;
            mark(RUNS)?;
            Ok::<_, Refusal>(program)
        })();
        let program = match started {
            Ok(program) => program,
            Err(Refusal { code, message }) => {
                let _ = wire::send(&caller, &Answer::Failed { error: code, message }, &[]);
                return ExitCode::SUCCESS;
            }
        };
        let _ = wire::send(&caller, &Answer::Started { pid: program.as_raw_nonzero().get() }, &[]);
        let exit = stay_with(program, &caller);
        // The service hears of the end first: what is asked for next begins after it.
        let _ = service.shutdown(std::net::Shutdown::Both);
        if let Some(exit) = exit {
            let _ = wire::send(&caller, &Answer::Ended { exit }, &[]);
        }
        ExitCode::SUCCESS
    }
}

fn start(program: Program, files: Vec<OwnedFd>) -> Result<Pid> {
    let argv0 = program.argv.first().map(|argv0| argv0.0.to_string_lossy().into_owned()).unwrap_or_default();
    let started = step::start(&Become(program), &argv0, &borrowed(&files)).map_err(|error| match error.kind() {
        // It went before it had taken its work, as when every process of the user is ended.
        io::ErrorKind::BrokenPipe | io::ErrorKind::ConnectionReset => Refusal::new("ECANCELED", "start: it was ended before it began"),
        _ => Refusal::from(error).about("start"),
    })?;
    let pid = Pid::from_child(&started.child);
    match wire::receive::<Refusal>(&started.socket) {
        Ok((refusal, _)) => {
            let _ = rustix::process::waitpid(Some(pid), WaitOptions::empty());
            Err(refusal)
        }
        // Its side closed without a word: it became the program.
        Err(_) => Ok(pid),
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

/// The process that becomes the program: the user alone, in a session of its own, with the files of the request
/// under their numbers and nothing else open. Its first file is the mark of the service's stretch.
#[derive(Serialize, Deserialize)]
pub(crate) struct Become(Program);

impl Step for Become {
    const NAME: &'static str = "become";

    fn run(self, files: Vec<OwnedFd>, starter: UnixStream) -> ExitCode {
        // Out of the way of the numbers that the program's files get. The program does not get it: it closes then.
        let above = self.0.fds.iter().max().map_or(3, |highest| highest + 1);
        let refusal = match rustix::io::fcntl_dupfd_cloexec(&starter, above.clamp(3, MAX_NUMBER + 1)) {
            Err(error) => {
                let _ = wire::send(&starter, &Refusal::from(error).about("start"), &[]);
                return ExitCode::FAILURE;
            }
            Ok(moved) => {
                drop(starter);
                let refusal = self.0.take_over(files);
                let _ = wire::send(&UnixStream::from(moved), &refusal, &[]);
                refusal
            }
        };
        ExitCode::from(if refusal.is("ENOENT") { 127 } else { 126 })
    }
}

impl Program {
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

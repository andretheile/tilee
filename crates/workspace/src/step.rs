//! A piece of this program's work that needs a process of its own, such as one with other ids.
//!
//! There are two ways to one. [`start`] starts the program again and hands over what is to be done as one message,
//! with the open files it takes, on a socket that is the new process's standard input. Nothing of it is on a command
//! line or in an environment, where others could read it. [`split`] goes on in a copy of this process. A process that
//! acts as one user and is another's ([`crate::ids::Ids`]) has only this second way: before Linux 6.16, whoever has
//! given up the right to gain others, as everything in a workspace has, loses the one it acts as when it starts a
//! program.

use std::ffi::CStr;
use std::io;
use std::os::fd::{AsFd as _, AsRawFd as _, BorrowedFd, OwnedFd, RawFd};
use std::os::unix::net::UnixStream;
use std::os::unix::process::{CommandExt as _, ExitStatusExt as _};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::process::{Child, Command, ExitCode, ExitStatus};
use std::time::Duration;

use fork::{Fork, fork};
use rustix::process::{Pid, Signal, WaitOptions, geteuid, getuid, kill_process, waitpid};
use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::refusal::Result;
use crate::wire;

/// A new process takes its work at once, or something keeps it from that.
const HANDED_OVER: Duration = Duration::from_secs(5);

pub trait Step: Serialize + DeserializeOwned {
    /// What the process is called: `tilee-workspace <name> <of whom>`.
    const NAME: &'static str;

    /// The work, in the new process. `starter` is the other end of [`Started::socket`].
    fn run(self, files: Vec<OwnedFd>, starter: UnixStream) -> ExitCode;
}

pub struct Started {
    pub child: Child,
    /// It closes when the process ends or becomes another program.
    pub socket: UnixStream,
}

/// Starts a process for the step. `of_whom` is for whoever looks at a list of processes.
pub fn start<S: Step>(step: &S, of_whom: &str, files: &[BorrowedFd<'_>]) -> io::Result<Started> {
    if getuid() != geteuid() {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "a process that acts as another user than its own starts no program"));
    }
    let (socket, theirs) = UnixStream::pair()?;
    let mut child = Command::new("/proc/self/exe")
        .arg0("tilee-workspace")
        .args([S::NAME, of_whom])
        .env_clear()
        .envs([("PATH", "/usr/local/bin:/usr/bin:/bin"), ("LANG", "C.UTF-8")])
        .stdin(OwnedFd::from(theirs))
        .spawn()?;
    let handed_over = socket.set_write_timeout(Some(HANDED_OVER)).and_then(|()| wire::send(&socket, step, files));
    if let Err(error) = handed_over {
        // Nothing is known of what it took; it goes.
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    Ok(Started { child, socket })
}

/// Does the step that this process was started for.
pub fn run<S: Step>() -> ExitCode {
    // It is `exe` otherwise, by what it was started from.
    let _ = rustix::thread::set_name(c"tilee-workspace");
    let taken = io::stdin().as_fd().try_clone_to_owned().and_then(|socket| {
        let socket = UnixStream::from(socket);
        let (step, files) = wire::receive::<S>(&socket)?;
        // What it starts gets no way to the starter, and the starter sees when the last end is closed.
        rustix::stdio::dup2_stdin(std::fs::File::open("/dev/null")?)?;
        Ok((step, files, socket))
    });
    match taken {
        Ok((step, files, socket)) => step.run(files, socket),
        Err(error) => {
            eprintln!("tilee-workspace {}: it was started without its work: {error}", S::NAME);
            ExitCode::FAILURE
        }
    }
}

/// The other process of a [`split`]. Whoever lets go of it leaves it to run.
pub struct Split {
    pub pid: Pid,
    /// It closes when the process ends or becomes another program.
    pub socket: UnixStream,
}

/// Goes on in a second process, which is a copy of this one: it has these ids, no user's process reaches it that does
/// not reach this one, and nothing is started for it. It does the work and ends. The work gets copies of the files and
/// the other end of [`Split::socket`]; besides standard input, output and errors nothing else stays open there. `name`
/// is for whoever looks at a list of processes, which shows the command line of this one for both.
///
/// Only one thread goes on in a copy, so this is refused where there are more.
pub fn split(name: &'static CStr, files: &[BorrowedFd<'_>], work: impl FnOnce(Vec<OwnedFd>, UnixStream) -> Result<()>) -> io::Result<Split> {
    if std::fs::read_dir("/proc/self/task")?.count() != 1 {
        return Err(io::Error::new(io::ErrorKind::Unsupported, "a process with several threads cannot be copied"));
    }
    let (socket, theirs) = UnixStream::pair()?;
    let files = files.iter().map(BorrowedFd::try_clone_to_owned).collect::<io::Result<Vec<_>>>()?;
    match fork()? {
        Fork::Parent(pid) => Pid::from_raw(pid).map(|pid| Split { pid, socket }).ok_or_else(|| io::ErrorKind::InvalidData.into()),
        Fork::Child => {
            let _ = rustix::thread::set_name(name);
            let kept: Vec<RawFd> = files.iter().map(OwnedFd::as_raw_fd).chain([theirs.as_raw_fd()]).collect();
            // What it was in the middle of is the other process's: it never returns there, whatever happens.
            let done = catch_unwind(AssertUnwindSafe(|| {
                close_all_but(&kept)?;
                work(files, theirs)
            }));
            std::process::exit(match done {
                Ok(Ok(())) => 0,
                Ok(Err(refusal)) => {
                    eprintln!("{}: {refusal}", name.to_string_lossy());
                    1
                }
                Err(_) => 101,
            })
        }
    }
}

/// Closes what a copy has open of the process it was made from, but for standard input, output and errors.
fn close_all_but(kept: &[RawFd]) -> io::Result<()> {
    let open: Vec<RawFd> = std::fs::read_dir("/proc/self/fd")?.filter_map(|entry| entry.ok()?.file_name().to_str()?.parse().ok()).collect();
    for file in open.into_iter().filter(|file| *file > 2 && !kept.contains(file)) {
        // The one that the list was read from is closed already.
        let _ = nix::unistd::close(file);
    }
    Ok(())
}

impl Split {
    /// Whether it has ended. One that has is gone for good with that.
    pub fn has_ended(&self) -> bool {
        !matches!(waitpid(Some(self.pid), WaitOptions::NOHANG), Ok(None))
    }

    /// Waits until it has ended.
    pub fn wait(&self) -> io::Result<ExitStatus> {
        let ended = rustix::io::retry_on_intr(|| waitpid(Some(self.pid), WaitOptions::empty()))?;
        ended.map(|(_, status)| ExitStatus::from_raw(status.as_raw())).ok_or_else(|| io::ErrorKind::NotFound.into())
    }

    /// Ends it at once.
    pub fn end(self) {
        let _ = kill_process(self.pid, Signal::KILL);
        let _ = self.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_process_with_several_threads_is_not_copied() {
        let ends = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            scope.spawn(|| ends.wait());
            let refused = split(c"never", &[], |_, _| Ok(())).map(|split| split.pid).unwrap_err();
            assert_eq!(refused.kind(), io::ErrorKind::Unsupported);
            ends.wait();
        });
    }
}

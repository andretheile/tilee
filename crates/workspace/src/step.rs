//! A piece of this program's work that needs a process of its own, such as one with other ids.
//!
//! The program starts itself again and hands over what is to be done as one message, with the open files it
//! takes, on a socket that is the new process's standard input. Nothing of it is on a command line or in an
//! environment, where others could read it.

use std::io;
use std::os::fd::{AsFd as _, BorrowedFd, OwnedFd};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt as _;
use std::process::{Child, Command, ExitCode};
use std::time::Duration;

use serde::Serialize;
use serde::de::DeserializeOwned;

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

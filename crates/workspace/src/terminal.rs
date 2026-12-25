//! A program in a terminal of its own, for the runner, which has only pipes to it. The program of an agent signs a person
//! in on a screen: without a terminal it shows no link and asks for no code.

use std::convert::Infallible;
use std::ffi::OsString;
use std::fs::File;
use std::io::{self, Read as _, Write as _};
use std::os::fd::{AsFd as _, OwnedFd};
use std::os::unix::net::UnixStream;
use std::os::unix::process::{CommandExt as _, ExitStatusExt as _};
use std::process::{Command, ExitCode};

use rustix::event::{PollFd, PollFlags, poll};
use rustix::io::Errno;
use rustix::process::{ioctl_tiocsctty, setsid};
use rustix::pty::{OpenptFlags, grantpt, ioctl_tiocgptpeer, openpt, unlockpt};
use rustix::termios::{LocalModes, OptionalActions, Winsize, tcgetattr, tcsetattr, tcsetwinsize};
use serde::{Deserialize, Serialize};

use crate::exec::Bytes;
use crate::refusal::Result;
use crate::step::{self, Step};

/// Runs a program in a terminal of this size, and is between it and this process's own input and output until nobody uses
/// the terminal any more. What is typed does not show. Its exit code, or 128 and the signal that ended it.
pub(crate) fn run(columns: u16, rows: u16, argv: &[OsString]) -> Result<u8> {
    let flags = OpenptFlags::RDWR | OpenptFlags::NOCTTY | OpenptFlags::CLOEXEC;
    let ours = openpt(flags)?;
    grantpt(&ours)?;
    unlockpt(&ours)?;
    let theirs = ioctl_tiocgptpeer(&ours, flags)?;
    tcsetwinsize(&theirs, Winsize { ws_col: columns, ws_row: rows, ws_xpixel: 0, ws_ypixel: 0 })?;
    let mut mode = tcgetattr(&theirs)?;
    mode.local_modes.remove(LocalModes::ECHO);
    tcsetattr(&theirs, OptionalActions::Now, &mode)?;

    let env = std::env::vars_os().map(|(name, value)| (name.into(), value.into())).collect();
    let within = Within { argv: argv.iter().cloned().map(Bytes::from).collect(), env };
    let mut program = step::start(&within, &argv.first().map(|name| name.to_string_lossy()).unwrap_or_default(), &[theirs.as_fd()])?.child;
    drop(theirs);
    pass_on(ours.into())?;
    let status = program.wait()?;
    Ok(status.code().or(status.signal().map(|signal| 128 + signal)).and_then(|code| code.try_into().ok()).unwrap_or(1))
}

/// Between the terminal and this process's input and output, until nobody uses the terminal any more.
fn pass_on(mut terminal: File) -> io::Result<()> {
    let (mut typed, mut shown) = (File::from(io::stdin().as_fd().try_clone_to_owned()?), File::from(io::stdout().as_fd().try_clone_to_owned()?));
    let (mut piece, mut is_typed) = ([0; 16 * 1024], true);
    loop {
        let mut waits = [PollFd::new(&terminal, PollFlags::IN), PollFd::new(&typed, PollFlags::IN)];
        match poll(if is_typed { &mut waits } else { &mut waits[..1] }, None) {
            Err(Errno::INTR) => continue,
            done => done?,
        };
        let [says, types] = waits.map(|wait| !wait.revents().is_empty());
        if types {
            is_typed = matches!(typed.read(&mut piece), Ok(got @ 1..) if terminal.write_all(&piece[..got]).is_ok());
        }
        if says {
            // That nobody is on the other side any more is an error here.
            let Ok(got @ 1..) = terminal.read(&mut piece) else { return Ok(()) };
            shown.write_all(&piece[..got])?;
        }
    }
}

/// The process that becomes the program: only one that leads a session can have a terminal as its own.
#[derive(Serialize, Deserialize)]
pub(crate) struct Within {
    argv: Vec<Bytes>,
    env: Vec<(Bytes, Bytes)>,
}

impl Step for Within {
    const NAME: &'static str = "within-terminal";

    fn run(self, files: Vec<OwnedFd>, _: UnixStream) -> ExitCode {
        let name = self.argv.first().cloned().unwrap_or_default();
        // The terminal takes its place before it is known whether the program starts.
        let errors = io::stderr().as_fd().try_clone_to_owned();
        let Err(error) = self.become_it(files);
        let _ = errors.and_then(|errors| writeln!(File::from(errors), "{}: {error}", name.0.display()));
        ExitCode::FAILURE
    }
}

impl Within {
    fn become_it(self, mut files: Vec<OwnedFd>) -> io::Result<Infallible> {
        let terminal = files.pop().ok_or(Errno::BADF)?;
        setsid()?;
        ioctl_tiocsctty(&terminal)?;
        let mut argv = self.argv.into_iter();
        let mut command = Command::new(argv.next().unwrap_or_default());
        command.args(argv).env_clear().envs(self.env).stdin(terminal.try_clone()?).stdout(terminal.try_clone()?).stderr(terminal);
        Err(command.exec())
    }
}

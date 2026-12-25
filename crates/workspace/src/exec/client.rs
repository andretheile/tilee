//! The way to a service, for a process that stands in for the program it asks for.

use std::fs::File;
use std::io::{self, Read as _};
use std::net::Shutdown;
use std::os::fd::{AsFd, AsRawFd as _, BorrowedFd};
use std::os::unix::fs::MetadataExt as _;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::process::ExitCode;
use std::time::Duration;

use nix::sys::signal::{SigSet, Signal, raise};
use nix::sys::signalfd::{SfdFlags, SignalFd};
use rustix::event::{PollFd, PollFlags, poll};
use rustix::net::sockopt::socket_peercred;
use rustix::process::Resource;

use super::{Answer, Control, DIR, Pass, Program, Reason};
use crate::follow::limit;
use crate::refusal::{Refusal, Result};
use crate::wire;

/// What came of a program that a service was asked for.
pub(super) enum Outcome {
    /// Its exit code, or the signal that ended it as a negative number.
    Ended(i32),
    NotStarted {
        why: Refusal,
        reason: Option<Reason>,
    },
    /// There is no service, or it went away.
    NoService(String),
}

/// Connects to a socket, and to nothing that somebody put in its place: whoever listens must be the owner of
/// the folder it is in, which is the start program for every service, and the server for the database.
pub(crate) fn connect(socket: &Path) -> Result<UnixStream> {
    let stream = UnixStream::connect(socket)?;
    let owner = std::fs::metadata(socket.parent().unwrap_or(Path::new("/")))?.uid();
    let listener = socket_peercred(&stream)?.uid.as_raw();
    if listener != owner {
        return Err(Refusal::new("EPERM", format!("the listener of {} was not set up by the start program (it belongs to uid {listener})", socket.display())));
    }
    Ok(stream)
}

/// Asks a service to start a program with these files. What becomes of it comes on the connection, an [`Answer`] on each
/// line. The program ends when the connection does.
pub fn ask(service: &str, program: &Program, files: &[impl AsFd]) -> Result<UnixStream> {
    let stream = to_service(service)?;
    wire::send(&stream, program, &wire::borrowed(files))?;
    Ok(stream)
}

/// Asks a service for something that is no program. One [`Answer`] comes on the connection.
pub fn control(service: &str, asked: &Control) -> Result<UnixStream> {
    let stream = to_service(service)?;
    wire::send(&stream, asked, &[])?;
    Ok(stream)
}

fn to_service(service: &str) -> Result<UnixStream> {
    connect(&Path::new(DIR).join(service).join("exec.sock"))
}

/// The signals that this process gets for the program it stands in for.
const PASSED_ON: [Signal; 7] = [Signal::SIGINT, Signal::SIGTERM, Signal::SIGHUP, Signal::SIGQUIT, Signal::SIGUSR1, Signal::SIGUSR2, Signal::SIGWINCH];

/// Has a service start a program with these files, passes this process's signals on to it, and waits for its end.
pub(super) fn stand_in(service: &str, program: &Program, files: &[BorrowedFd<'_>]) -> Outcome {
    let went_away = || Outcome::NoService(format!("the {service} service went away"));
    let signals: SigSet = PASSED_ON.into_iter().collect();
    let asked = to_service(service).and_then(|stream| {
        signals.thread_block()?;
        let heard = SignalFd::with_flags(&signals, SfdFlags::SFD_CLOEXEC)?;
        wire::send(&stream, program, files)?;
        Ok((stream, heard))
    });
    let (mut stream, heard) = match asked {
        Ok(asked) => asked,
        Err(refusal) => return Outcome::NoService(format!("the {service} service cannot be reached ({})", if refusal.is("EPERM") { &refusal.message } else { &refusal.code })),
    };
    let (mut said, mut data) = (Vec::new(), [0; 4096]);
    loop {
        let mut waits = [PollFd::new(&stream, PollFlags::IN), PollFd::new(&heard, PollFlags::IN)];
        if poll(&mut waits, None).is_err() {
            continue;
        }
        let [from_service, signal] = waits.map(|wait| !wait.revents().is_empty());
        if signal && let Ok(Some(got)) = heard.read_signal() {
            let name = i32::try_from(got.ssi_signo).ok().and_then(|number| Signal::try_from(number).ok()).map(Signal::as_str);
            let _ = wire::send(&stream, &Pass { signal: name.unwrap_or_default().to_owned() }, &[]);
        }
        if !from_service {
            continue;
        }
        match stream.read(&mut data) {
            Ok(got @ 1..) => said.extend_from_slice(&data[..got]),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Ok(0) | Err(_) => return went_away(),
        }
        while let Some(end) = said.iter().position(|&byte| byte == b'\n') {
            let line: Vec<u8> = said.drain(..=end).collect();
            match serde_json::from_slice(&line) {
                Ok(Answer::Ended { exit }) => return Outcome::Ended(exit),
                Ok(Answer::Failed { error, message }) => return Outcome::NotStarted { why: Refusal::new(&error, message), reason: None },
                Ok(Answer::Refused { refused, reason }) => return Outcome::NotStarted { why: Refusal::new("EACCES", refused), reason },
                _ => {}
            }
        }
    }
}

/// Ends this process as the program ended, so that whoever started this one sees the same.
pub(super) fn end_as(exit: i32) -> ExitCode {
    let Ok(signal) = Signal::try_from(exit.saturating_neg()) else { return ExitCode::from(u8::try_from(exit).unwrap_or(u8::MAX)) };
    // Nothing is to be learned from a picture of this process.
    let _ = limit([(Resource::Core, 0)]);
    let _ = SigSet::all().thread_unblock();
    let _ = raise(signal);
    // One that does not end it, as none that is ignored does.
    ExitCode::from(u8::try_from(128 - exit).unwrap_or(u8::MAX))
}

/// `bin/board`'s way to the runner's socket: this process's input goes there, and what it answers comes out.
///
/// The runner may answer before it was told everything. `bin/board` writes on until it has read that answer, so its
/// input is read to its end: a write that fails would be all it hears of.
pub(crate) fn pipe(socket: &Path) -> ExitCode {
    /// An answer may take its time, but not this long without a word.
    const SILENCE: Duration = Duration::from_secs(300);

    let mut stream = match connect(socket) {
        Ok(stream) => stream,
        Err(refusal) => {
            eprintln!("board-pipe: {refusal}");
            return ExitCode::from(3);
        }
    };
    let copied = stream.set_read_timeout(Some(SILENCE)).and_then(|()| stream.try_clone()).and_then(|mut there| {
        // Every word goes out as it comes, and the answer has its end when this does, not with this process.
        let mut out = File::from(io::stdout().as_fd().try_clone_to_owned()?);
        rustix::stdio::dup2_stdout(File::open("/dev/null")?)?;
        let input = std::thread::spawn(move || {
            let mut input = io::stdin().lock();
            if io::copy(&mut input, &mut there).is_err() {
                let _ = io::copy(&mut input, &mut io::sink());
            }
            let _ = there.shutdown(Shutdown::Write);
        });
        let answered = io::copy(&mut stream, &mut out);
        let _ = stream.shutdown(Shutdown::Both);
        drop(out);
        let _ = input.join();
        answered
    });
    if copied.is_ok() { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}

/// Every file that this process has open, each with its number.
pub(super) fn own_files() -> Result<Vec<(i32, std::os::fd::OwnedFd)>> {
    use nix::sys::socket::{ControlMessage, MsgFlags, sendmsg};

    let (here, there) = UnixStream::pair()?;
    let mut numbers: Vec<i32> = std::fs::read_dir("/proc/self/fd")?.filter_map(|entry| entry.ok()?.file_name().to_str()?.parse().ok()).collect();
    // The folder just read had a number too, which the first file that comes back may get.
    numbers.retain(|number| std::fs::symlink_metadata(format!("/proc/self/fd/{number}")).is_ok());
    numbers.sort_unstable();
    let mut files = Vec::new();
    for number in numbers.into_iter().filter(|&number| number != here.as_raw_fd() && number != there.as_raw_fd()) {
        // It sends itself each one, and gets it back as one of its own.
        let sent = sendmsg::<()>(here.as_raw_fd(), &[io::IoSlice::new(b"0\n")], &[ControlMessage::ScmRights(&[number])], MsgFlags::empty(), None);
        if sent.is_ok() {
            files.extend(wire::receive::<u8>(&there)?.1.into_iter().map(|file| (number, file)));
        }
    }
    Ok(files)
}

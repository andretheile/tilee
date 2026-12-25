//! Programs that run as a user of their own, for one call of the runner's each: a project's command ([`command`]),
//! a tile's own reader of a file ([`intake`]), and the browser in which a builder sees a tile ([`see`]).
//!
//! What they reach is little: their users have no network (`start`), no secret and no shell. Here a program is
//! held to its time and its limits, what it prints is read up to a bound, and nothing of it is left when it has
//! ended: no process, and no file but what its user could write elsewhere.

mod command;
mod fence;
mod intake;
mod see;

use std::collections::BTreeMap;
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::os::unix::process::{CommandExt as _, ExitStatusExt as _};
use std::path::Path;
use std::process::{Command, ExitCode};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use command_fds::{CommandFdExt as _, FdMapping};
use nix::sys::signal::Signal;
use nix::unistd::{User, getuid};
use regex::Regex;
use rustix::process::{Resource, Rlimit, setrlimit};
use serde::{Deserialize, Serialize};
use tilee_rules::text::is_hidden;

use crate::exec::{clear_user, end_user};
use crate::folder::Folder;
use crate::follow::{Followed, follow, limit};
use crate::refusal::{About as _, Refusal, Result};
use crate::step::{self, Started, Step};
use crate::wire;

pub use command::Request;
pub(crate) use command::command;
pub use intake::Reading;
pub(crate) use intake::intake;
pub(crate) use see::see;
pub use see::{Around, Colours, Fault, FaultAt, FaultKind, Load, Loaded, ScriptError, Seen, Showing, Shows, View};

const MIB: u64 = 1024 * 1024;
/// What each program may take, beside its time. Its memory is what it writes to: Node sets a large part of its
/// addresses aside and never uses it.
const LIMITS: [(Resource, u64); 4] = [(Resource::Fsize, 64 * MIB), (Resource::Nofile, 256), (Resource::Data, 1024 * MIB), (Resource::Core, 0)];
/// How many processes and threads one may have, where it says no other number.
const PROCESSES: u64 = 64;
/// The longest that any of them may run, in seconds.
const LONGEST: u64 = 60;

/// A program and what it gets. It is all it gets: nothing of this process's comes on top.
struct Fenced<'a> {
    argv: Vec<String>,
    env: BTreeMap<String, String>,
    /// Its user's own folder, in which it runs and may write. It is emptied before and after.
    folder: &'a str,
    seconds: u64,
    /// How many processes and threads it may have.
    processes: u64,
    /// With it the program reaches these files and folders, to read and to run, beside the system's programs and
    /// its own folder, and no others.
    reaches: Option<Vec<OwnedFd>>,
}

/// How it ended, as the runner reads it.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ended {
    pub exit: Option<i32>,
    pub signal: Option<String>,
    pub timed_out: bool,
    pub ms: u64,
    pub stdout: String,
    /// It printed more than it may, which is not in `stdout`.
    pub cut: bool,
    pub stderr_tail: String,
    /// How many processes of its user could not be ended.
    pub left: usize,
}

impl Fenced<'_> {
    /// Runs it to its end. It may print `most` bytes, and reads nothing without an `input`.
    fn run(self, input: Option<OwnedFd>, most: usize) -> Result<Ended> {
        let folder = self.folder;
        clear(folder).about("what ran before could not be cleared away")?;
        let (begun, seconds) = (Instant::now(), self.seconds);
        let ((stdout, out), (stderr, err)) = (std::io::pipe()?, std::io::pipe()?);
        let input = input.map_or_else(nothing, Ok)?;
        let mut program = self.start(vec![input, out.into(), err.into()])?;
        // It closes when the process has become the program.
        let refused = wire::receive::<Refusal>(&program.socket).ok();

        // Also what detached itself from the program, and may hold the pipes still.
        let mut left = 0;
        let followed = follow(&mut program.child, (stdout, stderr), begun + Duration::from_secs(seconds), most, || left = end_user())?;
        let ms = millis_since(begun);
        // Whatever is still there keeps the next program from starting.
        let _ = clear(folder);
        if let Some((refusal, _)) = refused {
            return Err(refusal);
        }
        let Followed { status, timed_out, printed } = followed;
        let signal = status.signal().and_then(|signal| Signal::try_from(signal).ok()).map(|signal| signal.to_string());
        Ok(Ended {
            exit: status.code(),
            signal,
            timed_out,
            ms,
            stdout: String::from_utf8_lossy(&printed.out).into_owned(),
            cut: printed.is_cut,
            stderr_tail: shown(&String::from_utf8_lossy(&printed.err)),
            left,
        })
    }

    /// Starts it with these files, which have the numbers from 0 on in it and are its alone from here on.
    fn start(self, mut files: Vec<OwnedFd>) -> Result<Started> {
        let becoming = Becoming {
            argv: self.argv,
            env: self.env,
            folder: self.folder.to_owned(),
            seconds: self.seconds,
            processes: self.processes,
            files: files.len(),
            is_fenced: self.reaches.is_some(),
        };
        files.extend(self.reaches.into_iter().flatten());
        Ok(step::start(&becoming, "", &wire::borrowed(&files))?)
    }
}

/// Ends whatever else runs as this process's user, and empties that user's folder.
fn clear(folder: &str) -> Result<()> {
    clear_user(Path::new(folder), getuid().as_raw())
}

/// A file that has nothing in it and forgets what is written to it.
fn nothing() -> Result<OwnedFd> {
    Ok(std::fs::File::options().read(true).write(true).open("/dev/null")?.into())
}

fn millis_since(begun: Instant) -> u64 {
    begun.elapsed().as_millis().try_into().unwrap_or(u64::MAX)
}

/// A program's text for the runner: without what steers a terminal, and without any character that does not show but
/// a line feed and a tab.
fn shown(printed: &str) -> String {
    static STEERS: LazyLock<Option<Regex>> = LazyLock::new(|| Regex::new(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[@-Z\\-_])").ok());
    let is_private = |c| matches!(c, '\u{e000}'..='\u{f8ff}' | '\u{f0000}'..);
    let text = STEERS.as_ref().map_or(printed.into(), |steers| steers.replace_all(printed, ""));
    text.chars().filter(|&c| matches!(c, '\n' | '\t') || !(is_hidden(c) || is_private(c))).collect()
}

/// The process that becomes the program, in a session of its own. Its files are the program's, and then what a fenced
/// one reaches.
#[derive(Serialize, Deserialize)]
pub(crate) struct Becoming {
    argv: Vec<String>,
    env: BTreeMap<String, String>,
    folder: String,
    seconds: u64,
    processes: u64,
    /// How many files are the program's.
    files: usize,
    is_fenced: bool,
}

impl Step for Becoming {
    const NAME: &'static str = "become-fenced";

    fn run(self, files: Vec<OwnedFd>, starter: UnixStream) -> ExitCode {
        let Err(refusal) = self.become_it(files);
        let _ = wire::send(&starter, &refusal, &[]);
        ExitCode::FAILURE
    }
}

impl Becoming {
    fn become_it(self, mut files: Vec<OwnedFd>) -> Result<std::convert::Infallible> {
        if files.len() < self.files {
            return Err(Refusal::new("EINVAL", "it was started without its files"));
        }
        let reaches = files.split_off(self.files);
        rustix::process::setsid()?;
        limit(LIMITS.into_iter().chain([(Resource::Nproc, self.processes)]))?;
        // The time of a processor, too: a program that keeps the clock waiting is ended by the kernel.
        setrlimit(Resource::Cpu, Rlimit { current: Some(self.seconds), maximum: Some(self.seconds + 1) })?;
        rustix::process::umask(rustix::fs::Mode::from_raw_mode(0o077));
        std::env::set_current_dir(&self.folder)?;
        let mut argv = self.argv.into_iter();
        let mut command = Command::new(argv.next().unwrap_or_default());
        let mapped = (0..).zip(files).map(|(child_fd, parent_fd)| FdMapping { parent_fd, child_fd }).collect();
        command.args(argv).env_clear().envs(self.env).fd_mappings(mapped).map_err(|error| Refusal::new("EINVAL", error.to_string()))?;
        if self.is_fenced {
            fence::close(&reaches, Path::new(&self.folder))?;
        }
        Err(command.exec().into())
    }
}

/// The name of this process's user.
fn my_name() -> Result<String> {
    Ok(User::from_uid(getuid())?.map(|user| user.name).unwrap_or_default())
}

fn check_seconds(seconds: u64) -> Result<()> {
    if (1..=LONGEST).contains(&seconds) { Ok(()) } else { Err(Refusal::new("bad_request", format!("\"timeout_s\" is a whole number of seconds from 1 to {LONGEST}"))) }
}

/// A folder of that user, on a way that others may have changed.
fn own_folder(folder: Result<Folder, rustix::io::Errno>, path: &str, uid: u32) -> Result<Folder> {
    match folder {
        Ok(folder) if folder.entry()?.uid() == uid => Ok(folder),
        Ok(_) => Err(Refusal::new("bad_slot", format!("{path} is not a folder of uid {uid}"))),
        Err(error) => Err(Refusal::new("bad_slot", format!("{path} cannot be opened ({})", Refusal::from(error)))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_program_says_is_shown_without_what_steers_a_terminal() {
        let printed = "\u{1b}[1;31mred\u{1b}[0m\u{1b}]0;title\u{7} a\u{202e}b\u{e000}\u{200b}\tc\r\n".as_bytes();
        assert_eq!(shown(&String::from_utf8_lossy(&[printed, b"\xff"].concat())), "red ab\tc\n\u{fffd}");
    }
}

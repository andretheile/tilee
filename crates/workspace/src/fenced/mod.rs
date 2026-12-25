//! Programs that run as a user of their own, for one call of the runner's each: a project's command ([`command`])
//! and a tile's own reader of a file ([`intake`]).
//!
//! What they reach is little: their users have no network (`start`), no secret and no shell. Here a program is
//! held to its time and its limits, what it prints is read up to a bound, and nothing of it is left when it has
//! ended: no process, and no file but what its user could write elsewhere.

mod command;
mod fence;
mod intake;

use std::collections::BTreeMap;
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::os::unix::process::{CommandExt as _, ExitStatusExt as _};
use std::path::Path;
use std::process::{Command, ExitCode, Stdio};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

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
use crate::step::{self, Step};
use crate::wire;

pub use command::Request;
pub(crate) use command::command;
pub use intake::Reading;
pub(crate) use intake::intake;

const MIB: u64 = 1024 * 1024;
/// What each program may take, beside its time. Its memory is what it writes to: Node sets a large part of its
/// addresses aside and never uses it.
const LIMITS: [(Resource, u64); 5] = [(Resource::Fsize, 64 * MIB), (Resource::Nofile, 256), (Resource::Data, 1024 * MIB), (Resource::Nproc, 64), (Resource::Core, 0)];
/// The longest that any of them may run, in seconds.
const LONGEST: u64 = 60;

/// A program and what it gets. It is all it gets: nothing of this process's comes on top.
struct Fenced<'a> {
    argv: Vec<String>,
    env: BTreeMap<String, String>,
    /// Its user's own folder, in which it runs and may write. It is emptied before and after.
    folder: &'a str,
    seconds: u64,
    /// How many bytes it may print.
    most: usize,
    /// Its input; nothing without one.
    input: Option<OwnedFd>,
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
    fn run(self) -> Result<Ended> {
        let me = getuid().as_raw();
        let clear = || clear_user(Path::new(self.folder), me);
        clear().about("what ran before could not be cleared away")?;
        let started = Instant::now();
        let ((stdout, out), (stderr, err)) = (std::io::pipe()?, std::io::pipe()?);
        let input = match self.input {
            Some(input) => input,
            None => std::fs::File::open("/dev/null")?.into(),
        };
        let is_fenced = self.reaches.is_some();
        let files: Vec<OwnedFd> = [input, out.into(), err.into()].into_iter().chain(self.reaches.into_iter().flatten()).collect();
        let becoming = Becoming { argv: self.argv, env: self.env, folder: self.folder.to_owned(), seconds: self.seconds, is_fenced };
        let mut program = step::start(&becoming, "", &wire::borrowed(&files))?;
        // Its ends of the pipes are the program's alone from here on.
        drop(files);
        // It closes when the process has become the program.
        let refused = wire::receive::<Refusal>(&program.socket).ok();

        // Also what detached itself from the program, and may hold the pipes still.
        let mut left = 0;
        let followed = follow(&mut program.child, (stdout, stderr), started + Duration::from_secs(self.seconds), self.most, || left = end_user())?;
        let ms = started.elapsed().as_millis().try_into().unwrap_or(u64::MAX);
        // Whatever is still there keeps the next program from starting.
        let _ = clear();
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
}

/// A program's text for the runner: without what steers a terminal, and without any character that does not show but
/// a line feed and a tab.
fn shown(printed: &str) -> String {
    static STEERS: LazyLock<Option<Regex>> = LazyLock::new(|| Regex::new(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[@-Z\\-_])").ok());
    let is_private = |c| matches!(c, '\u{e000}'..='\u{f8ff}' | '\u{f0000}'..);
    let text = STEERS.as_ref().map_or(printed.into(), |steers| steers.replace_all(printed, ""));
    text.chars().filter(|&c| matches!(c, '\n' | '\t') || !(is_hidden(c) || is_private(c))).collect()
}

/// The process that becomes the program, in a session of its own. Its files are the program's first three, and then
/// what a fenced one reaches.
#[derive(Serialize, Deserialize)]
pub(crate) struct Becoming {
    argv: Vec<String>,
    env: BTreeMap<String, String>,
    folder: String,
    seconds: u64,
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
    fn become_it(self, files: Vec<OwnedFd>) -> Result<std::convert::Infallible> {
        let mut files = files.into_iter();
        let (Some(stdin), Some(stdout), Some(stderr)) = (files.next(), files.next(), files.next()) else {
            return Err(Refusal::new("EINVAL", "it was started without its files"));
        };
        rustix::process::setsid()?;
        limit(LIMITS)?;
        // The time of a processor, too: a program that keeps the clock waiting is ended by the kernel.
        setrlimit(Resource::Cpu, Rlimit { current: Some(self.seconds), maximum: Some(self.seconds + 1) })?;
        rustix::process::umask(rustix::fs::Mode::from_raw_mode(0o077));
        std::env::set_current_dir(&self.folder)?;
        let mut argv = self.argv.into_iter();
        let mut command = Command::new(argv.next().unwrap_or_default());
        command.args(argv).env_clear().envs(self.env).stdin(Stdio::from(stdin)).stdout(Stdio::from(stdout)).stderr(Stdio::from(stderr));
        if self.is_fenced {
            fence::close(&files.collect::<Vec<_>>(), Path::new(&self.folder))?;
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

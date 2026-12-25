//! One run of a tile's script: what it gets, and what it leaves.
//!
//! A script runs as a user of its own that can read the repository and nothing of the runner's. It gets its tile's folder,
//! the environment of every program here, where and in which language its person is, and the secrets that it declares.

use std::collections::BTreeMap;
use std::fmt;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use rustix::process::Signal;
use tilee_rules::manifest::{Refreshing, Script};
use tilee_rules::names::TileName;
use tilee_rules::own_script::PRINTED_MAX;
use tilee_rules::said::Sentence;
use tokio::net::unix::pipe::Receiver;
use tokio::task::JoinHandle;
use tokio::time::timeout;

use super::schedule::{Ran, told};
use crate::callers::{Caller, Callers, Does};
use crate::person::Person;
use crate::repo::Repository;
use crate::said::say;
use crate::secrets::{Given, Secrets};
use crate::users::{Command, Running, User, Users, last_of};

/// A refresh script may run so long.
const LIMIT: Duration = Duration::from_secs(60);
/// So much is kept of what a script says is wrong: its end, and more than anybody is told of it.
const ERRORS: usize = 16 * 1024;
/// And of what it prints, for a tile that shows it. A letter has at most four bytes.
const PRINTED: usize = 4 * PRINTED_MAX + 8 * 1024;
/// What a program said is there when it has ended, unless something that it started goes on and holds its end of a pipe.
const REST: Duration = Duration::from_secs(1);

/// What every script of a tile is started with.
pub struct Starter {
    pub repository: Arc<Repository>,
    pub users: Users,
    pub callers: Callers,
    pub secrets: Secrets,
    pub person: Person,
    /// What it gets of the environment beside its secrets.
    pub env: BTreeMap<String, String>,
    /// Where a script can write to a file that is made for it.
    pub writable: PathBuf,
}

/// A script that runs, for as long as this is held.
pub struct Started {
    pub running: Running,
    pub given: Given,
    pub caller: Arc<Caller>,
}

/// Why a script did not start.
pub enum NotStarted {
    NotExecutable,
    NotFound,
    NoFirstLine,
    Other(String),
}

impl fmt::Display for NotStarted {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::NotExecutable => "the script is not executable (chmod +x)",
            Self::NotFound => "the script or its interpreter (#! line) was not found",
            Self::NoFirstLine => "the script has no #! line",
            Self::Other(why) => why,
        })
    }
}

impl Starter {
    pub async fn start(&self, tile: &TileName, does: Does, script: &Script) -> Result<Started, NotStarted> {
        let given = self.secrets.give(&script.secrets, &self.writable);
        let given = given.map_err(|error| NotStarted::Other(format!("its secrets could not be prepared ({error})")))?;
        let env = self.env.clone().into_iter().chain(self.person.variables()).chain(given.env.clone()).collect();
        let command = Command { program: script.program.to_string_lossy().into_owned(), args: script.args.clone(), env, folder: self.repository.tile(tile) };
        let started = self.callers.start(tile.clone(), does, self.users.start(User::Script, command)).await;
        let (running, caller) = started.map_err(|refusal| match refusal.code.as_str() {
            "EACCES" => NotStarted::NotExecutable,
            "ENOENT" => NotStarted::NotFound,
            "ENOEXEC" => NotStarted::NoFirstLine,
            _ => NotStarted::Other(refusal.message),
        })?;
        Ok(Started { running, given, caller })
    }

    /// Runs the script that fetches a tile's contents to its end, or until its time is over, or `stop`.
    pub async fn refresh(&self, tile: &TileName, script: &Refreshing, stop: impl Future<Output = ()>) -> Ran {
        let Started { running: Running { input, out, errors, mut program }, mut given, caller: _caller } = match self.start(tile, Does::Refresh, &script.script).await {
            Ok(started) => started,
            Err(why) => return Ran { failure: Some(say!("refresh.could_not_start", error = why.to_string())), printed: None, missing: Vec::new() },
        };
        // It is asked nothing.
        drop(input);
        let printed = tokio::spawn(last_of(out, if script.is_shown { PRINTED } else { 0 }));
        let errors = errors_of(errors);
        let is_over_time = tokio::select! {
            _ = program.end() => false,
            () = tokio::time::sleep(LIMIT) => true,
            () = stop => false,
        };
        let exit = program.stop().await;
        // Also from one that failed or was stopped: what a service gave it in the place of a token holds all the same.
        given.keep(true, tile);
        let said = |bytes: Vec<u8>| given.taken_out_of(&String::from_utf8_lossy(&bytes));
        let errors = said(rest(errors).await);
        let errors = told(&errors);
        let failure = match (exit, is_over_time) {
            (Ok(0), false) => None,
            (_, true) if errors.is_empty() => Some(say!("refresh.time_limit", n = LIMIT.as_secs())),
            (_, true) => Some(Sentence::plain(format!("{errors}\n({})", say!("refresh.time_limit", n = LIMIT.as_secs()).text))),
            (Err(error), false) => Some(Sentence::plain(error.to_string())),
            (Ok(_), false) if !errors.is_empty() => Some(Sentence::plain(errors)),
            (Ok(exit @ ..0), false) => Some(say!("refresh.signal", signal = signal(exit))),
            (Ok(exit), false) => Some(say!("refresh.exit", code = exit.to_string())),
        };
        Ran { failure, printed: Some(said(rest(printed).await)), missing: given.missing.clone() }
    }
}

/// What a program said, once it has ended.
pub async fn rest(said: JoinHandle<Vec<u8>>) -> Vec<u8> {
    let cut = said.abort_handle();
    let said = timeout(REST, said).await;
    cut.abort();
    said.ok().and_then(Result::ok).unwrap_or_default()
}

/// What a program says is wrong, from now on.
pub fn errors_of(errors: Receiver) -> JoinHandle<Vec<u8>> {
    tokio::spawn(last_of(errors, ERRORS))
}

/// The name of the signal that ended a program, from its exit code as [`crate::users`] has it.
pub fn signal(exit: i32) -> String {
    let names = [
        (Signal::HUP, "SIGHUP"),
        (Signal::INT, "SIGINT"),
        (Signal::QUIT, "SIGQUIT"),
        (Signal::ILL, "SIGILL"),
        (Signal::TRAP, "SIGTRAP"),
        (Signal::ABORT, "SIGABRT"),
        (Signal::BUS, "SIGBUS"),
        (Signal::FPE, "SIGFPE"),
        (Signal::KILL, "SIGKILL"),
        (Signal::USR1, "SIGUSR1"),
        (Signal::SEGV, "SIGSEGV"),
        (Signal::USR2, "SIGUSR2"),
        (Signal::PIPE, "SIGPIPE"),
        (Signal::ALARM, "SIGALRM"),
        (Signal::TERM, "SIGTERM"),
        (Signal::XCPU, "SIGXCPU"),
        (Signal::XFSZ, "SIGXFSZ"),
        (Signal::SYS, "SIGSYS"),
    ];
    let name = names.iter().find(|(signal, _)| signal.as_raw() == -exit);
    name.map_or_else(|| format!("signal {}", -exit), |(_, name)| (*name).to_owned())
}

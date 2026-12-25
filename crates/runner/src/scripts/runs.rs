//! One run of a tile's script: what it gets, and what it leaves.
//!
//! A script runs as a user of its own that can read the repository and nothing of the runner's. It gets its tile's folder,
//! the environment of every program here, where and in which language its person is, and the secrets that it declares.

use std::collections::BTreeMap;
use std::fmt;
use std::mem::take;
use std::path::PathBuf;
use std::pin::pin;
use std::sync::Arc;
use std::time::Duration;

use tilee_rules::manifest::{Refreshing, Script};
use tilee_rules::names::TileName;
use tilee_rules::own_script::PRINTED_MAX;
use tilee_rules::said::Sentence;
use tilee_rules::text::{last_units, trim};
use tokio::net::unix::pipe::Receiver;
use tokio::task::JoinHandle;
use tokio::time::timeout;

use super::schedule::{Came, Ran, told};
use crate::allowance::Allowance;
use crate::callers::{self, Callers, Does, Going};
use crate::database::Database;
use crate::person::Person;
use crate::projects::{By, NoPlace, Place, Projects};
use crate::repo::Repository;
use crate::said::say;
use crate::secrets::{Given, Secrets};
use crate::users::{Command, Running, Users, last_of, signal};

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
    pub database: Database,
    pub allowance: Allowance,
    pub projects: Projects,
    pub person: Person,
    /// What it gets of the environment beside its secrets.
    pub env: BTreeMap<String, String>,
    /// The folder with one for each user whose scripts can write there to a file that is made for them.
    pub writable: PathBuf,
}

/// A script that runs, for as long as this is held.
pub struct Started {
    pub running: Running,
    pub given: Given,
    pub known: Going,
    /// In the project that its tile names.
    pub place: Option<Place>,
}

/// Why a script did not start.
pub enum NotStarted {
    NotExecutable,
    NotFound,
    NoFirstLine,
    NoPlace(NoPlace),
    Other(String),
}

impl fmt::Display for NotStarted {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::NotExecutable => "the script is not executable (chmod +x)",
            Self::NotFound => "the script or its interpreter (#! line) was not found",
            Self::NoFirstLine => "the script has no #! line",
            Self::NoPlace(NoPlace::Waits(why)) => &why.text,
            Self::NoPlace(NoPlace::No(why)) | Self::Other(why) => why,
        })
    }
}

impl Starter {
    /// `more` is what this one alone gets in its environment.
    pub async fn start(&self, tile: &TileName, does: Does, script: &Script, more: impl IntoIterator<Item = (&'static str, String)>) -> Result<Started, NotStarted> {
        let mut place = match &script.project {
            Some(project) => Some(self.projects.enter(project, if does == Does::Job { By::Job } else { By::Script }, &script.secrets).await.map_err(NotStarted::NoPlace)?),
            None => None,
        };
        let user = place.as_ref().map_or(does.user(), |place| place.user);
        let (settings, of_project) = place.as_mut().map(|place| (take(&mut place.settings), take(&mut place.env))).unwrap_or_default();
        let secrets: Vec<_> = script.secrets.iter().filter(|secret| !self.projects.is_fetch_secret(secret)).cloned().collect();
        let given = self.secrets.give(&secrets, &self.writable.join(format!("{}-out", user.name())));
        let given = given.map_err(|error| NotStarted::Other(format!("its secrets could not be prepared ({error})")))?;
        let more = more.into_iter().map(|(name, value)| (name.to_owned(), value));
        // Of two that have the same name the later one counts.
        let every = self.env.clone().into_iter().chain(self.person.variables()).chain(self.allowance.variables());
        let env = settings.into_iter().chain(every).chain(given.env.clone()).chain(more).chain(of_project).collect();
        self.allowance.was_written();
        let command = Command { program: script.program.to_string_lossy().into_owned(), args: script.args.clone(), env, folder: self.repository.tile(tile) };
        let started = self.callers.start(callers::Script::new(tile.clone(), does, user), self.users.start(user, command)).await;
        let (running, known) = started.map_err(|refusal| match refusal.code.as_str() {
            "EACCES" => NotStarted::NotExecutable,
            "ENOENT" => NotStarted::NotFound,
            "ENOEXEC" => NotStarted::NoFirstLine,
            _ => NotStarted::Other(refusal.message),
        })?;
        Ok(Started { running, given, known, place })
    }

    /// Runs the script that fetches a tile's contents to its end, or until its time is over, or `stop`.
    pub async fn refresh(&self, tile: &TileName, script: &Refreshing, stop: impl Future<Output = ()>) -> Ran {
        let not_started = |came| Ran { came, printed: None, missing: Vec::new() };
        let could_not = |why: String| not_started(Came::Failed(say!("refresh.could_not_start", error = why)));
        if let Some(full) = self.allowance.refusal().filter(|_| script.writes_files) {
            return not_started(Came::Held(say!("refresh.not_started", reason = full)));
        }
        let mut stop = pin!(stop);
        if script.script.uses_database {
            let made = tokio::select! {
                made = self.database.ensure() => made,
                () = &mut stop => Err("the runner is shutting down".to_owned()),
            };
            if let Err(why) = made {
                return could_not(why);
            }
        }
        let Started { running: Running { input, out, errors, mut program }, mut given, known: _known, place: _place } =
            match self.start(tile, Does::Refresh, &script.script, []).await {
                Ok(started) => started,
                Err(NotStarted::NoPlace(NoPlace::Waits(why))) => return not_started(Came::Waits(say!("refresh.not_started", reason = why))),
                Err(why) => return could_not(why.to_string()),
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
        let came = match (exit, is_over_time) {
            (Ok(0), false) => Came::Well,
            (_, true) if errors.is_empty() => Came::Failed(say!("refresh.time_limit", n = LIMIT.as_secs())),
            (_, true) => Came::Failed(Sentence::plain(format!("{errors}\n({})", say!("refresh.time_limit", n = LIMIT.as_secs()).text))),
            (Err(error), false) => Came::Failed(Sentence::plain(error.to_string())),
            (Ok(_), false) if !errors.is_empty() => Came::Failed(Sentence::plain(errors)),
            (Ok(exit @ ..0), false) => Came::Failed(say!("refresh.signal", signal = signal(exit))),
            (Ok(exit), false) => Came::Failed(say!("refresh.exit", code = exit.to_string())),
        };
        Ran { came, printed: Some(said(rest(printed).await)), missing: given.missing.clone() }
    }
}

/// What a program said, once it has ended.
pub async fn rest<T: Default>(said: JoinHandle<T>) -> T {
    let cut = said.abort_handle();
    let said = timeout(REST, said).await;
    cut.abort();
    said.ok().and_then(Result::ok).unwrap_or_default()
}

/// The end of what a script said is wrong, in one line.
pub fn last_lines(errors: &str) -> String {
    let lines: Vec<_> = trim(errors).split('\n').collect();
    last_units(&lines[lines.len().saturating_sub(3)..].join(" "), 300).to_owned()
}

/// What a program says is wrong, from now on.
pub fn errors_of(errors: Receiver) -> JoinHandle<Vec<u8>> {
    tokio::spawn(last_of(errors, ERRORS))
}

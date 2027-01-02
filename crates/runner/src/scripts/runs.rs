//! One run of a tile's script: what it gets, and what it leaves.
//!
//! A script runs as a user of its own that can read the repository and nothing of the runner's. It gets its tile's folder,
//! the environment of every program here, where and in which language its person is, and the secrets that it declares.

use std::collections::BTreeMap;
use std::fmt;
use std::io;
use std::mem::take;
use std::path::{Path, PathBuf};
use std::pin::pin;
use std::sync::Arc;
use std::time::Duration;

use tilee_rules::manifest::{Refreshing, Script};
use tilee_rules::names::TileName;
use tilee_rules::own_script::PRINTED_MAX;
use tilee_rules::said::Sentence;
use tilee_rules::secrets::SecretName;
use tilee_rules::text::{last_units, trim};
use tokio::io::AsyncWriteExt as _;
use tokio::net::unix::pipe::Receiver;
use tokio::task::JoinHandle;
use tokio::time::timeout;

use super::internet::Internet;
use super::schedule::{Came, Ran, told};
use crate::allowance::Allowance;
use crate::callers::{self, Callers, Does, Going};
use crate::database::Database;
use crate::person::Person;
use crate::projects::{By, NoPlace, Place, Projects};
use crate::repo::Repository;
use crate::said::say;
use crate::secrets::{Given, Secrets};
use crate::users::{Command, Running, User, Users, last_of, signal};

/// A refresh script may run so long.
const LIMIT: Duration = Duration::from_secs(60);
/// So much is kept of what a script says is wrong: its end, and more than anybody is told of it.
const ERRORS: usize = 16 * 1024;
/// And of what it prints, for a tile that shows it. A letter has at most four bytes.
const PRINTED: usize = 4 * PRINTED_MAX + 8 * 1024;
/// What a program said is there when it has ended, unless something that it started goes on and holds its end of a pipe.
const REST: Duration = Duration::from_secs(1);

/// What a workspace starts the scripts of its tiles with.
pub struct Starter {
    pub launcher: Launcher,
    pub repository: Arc<Repository>,
    pub database: Database,
    pub allowance: Allowance,
    pub projects: Projects,
    pub internet: Internet,
}

/// What a script of a tile is started with wherever it runs.
pub struct Launcher {
    pub users: Users,
    pub callers: Callers,
    pub secrets: Secrets,
    pub person: Person,
    /// What it gets of the environment beside its secrets.
    pub env: BTreeMap<String, String>,
    pub writable: Writable,
}

/// A script that is to run.
pub struct Launch<'a> {
    pub tile: &'a TileName,
    /// By which `bin/board` knows it. Without, it answers it nothing.
    pub does: Option<Does>,
    pub user: User,
    pub script: &'a Script,
    /// The secrets that it gets.
    pub secrets: Vec<SecretName>,
    pub folder: PathBuf,
    /// What this one alone gets in its environment: what counts less than everything else there, and what counts more.
    pub settings: BTreeMap<String, String>,
    pub more: BTreeMap<String, String>,
}

/// The folders in which the scripts of a user can write to a file that the runner makes for them.
pub struct Writable(PathBuf);

/// A script that runs, for as long as this is held.
pub struct Started {
    pub running: Running,
    pub given: Given,
    pub known: Option<Going>,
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

impl Writable {
    /// The start of the container made one for each user. Without users of their own the runner makes them for `users`, in
    /// a folder of its own.
    pub fn open(users: &Users, own: &Path, of: impl IntoIterator<Item = User>) -> io::Result<Self> {
        if users.are_apart() {
            return Ok(Self("/run/board".into()));
        }
        let these = Self(own.to_owned());
        of.into_iter().try_for_each(|user| std::fs::create_dir_all(these.of(user)))?;
        Ok(these)
    }

    fn of(&self, user: User) -> PathBuf {
        self.0.join(if let User::Home(home) = user { format!("home-out/{}", home.name()) } else { format!("{}-out", user.name()) })
    }
}

impl Launcher {
    pub async fn start(&self, Launch { tile, does, user, script, secrets, folder, settings, more }: Launch<'_>) -> Result<Started, NotStarted> {
        let given = self.secrets.give(&secrets, &self.writable.of(user));
        let given = given.map_err(|error| NotStarted::Other(format!("its secrets could not be prepared ({error})")))?;
        // Of two that have the same name the later one counts.
        let env = settings.into_iter().chain(self.env.clone()).chain(self.person.variables()).chain(given.env.clone()).chain(more).collect();
        let command = Command { program: script.program.to_string_lossy().into_owned(), args: script.args.clone(), env, folder };
        let starts = self.users.start(user, command);
        let started = match does {
            Some(does) => self.callers.start(callers::Script::new(tile.clone(), does, user), starts).await.map(|(running, known)| (running, Some(known))),
            None => starts.await.map(|running| (running, None)),
        };
        let (running, known) = started.map_err(|refusal| match refusal.code.as_str() {
            "EACCES" => NotStarted::NotExecutable,
            "ENOENT" => NotStarted::NotFound,
            "ENOEXEC" => NotStarted::NoFirstLine,
            _ => NotStarted::Other(refusal.message),
        })?;
        Ok(Started { running, given, known, place: None })
    }
}

impl Starter {
    /// `more` is what this one alone gets in its environment.
    pub async fn start(&self, tile: &TileName, does: Does, script: &Script, more: impl IntoIterator<Item = (&'static str, String)>) -> Result<Started, NotStarted> {
        let mut place = match &script.project {
            Some(project) => Some(self.projects.enter(project, if does == Does::Job { By::Job } else { By::Script }, &script.secrets).await.map_err(NotStarted::NoPlace)?),
            None => None,
        };
        let (settings, of_project) = place.as_mut().map(|place| (take(&mut place.settings), take(&mut place.env))).unwrap_or_default();
        self.allowance.was_written();
        let more = more.into_iter().map(|(name, value)| (name.to_owned(), value));
        let launch = Launch {
            tile,
            does: Some(does),
            user: place.as_ref().map_or(does.user(), |place| place.user),
            script,
            secrets: script.secrets.iter().filter(|secret| !self.projects.is_fetch_secret(secret)).cloned().collect(),
            folder: self.repository.tile(tile),
            settings,
            more: self.allowance.variables().into_iter().chain(more).chain(of_project).collect(),
        };
        Ok(Started { place, ..self.launcher.start(launch).await? })
    }

    /// Runs the script that fetches a tile's contents to its end, or until its time is over, or `stop`. What was `sent` to
    /// the tile it reads from its standard input, and it knows by `BOARD_RECEIVED` that there is something.
    pub async fn refresh(&self, tile: &TileName, script: &Refreshing, sent: Option<String>, stop: impl Future<Output = ()>) -> Ran {
        if let Some(full) = self.allowance.refusal().filter(|_| script.writes_files) {
            return Ran::without(Came::Held(say!("refresh.not_started", reason = full)));
        }
        let mut stop = pin!(stop);
        if script.script.uses_database {
            let made = tokio::select! {
                made = self.database.ensure() => made,
                () = &mut stop => Err("the runner is shutting down".to_owned()),
            };
            if let Err(why) = made {
                return NotStarted::Other(why).into();
            }
        }
        let received = sent.as_ref().map(|_| ("BOARD_RECEIVED", "1".to_owned()));
        match self.start(tile, Does::Refresh, &script.script, received).await {
            Ok(started) => self.internet.explains(started.until_its_end(tile, script.is_shown, sent, stop).await).await,
            Err(why) => why.into(),
        }
    }
}

impl From<NotStarted> for Ran {
    fn from(why: NotStarted) -> Self {
        Self::without(match why {
            NotStarted::NoPlace(NoPlace::Waits(why)) => Came::Waits(say!("refresh.not_started", reason = why)),
            why => Came::Failed(say!("refresh.could_not_start", error = why.to_string())),
        })
    }
}

impl Started {
    /// Waits for the end of a script that fetches a tile's contents, or until its time is over, or `stop`. It is given what
    /// was `sent` to the tile, and is asked nothing.
    pub async fn until_its_end(self, tile: &TileName, is_shown: bool, sent: Option<String>, stop: impl Future<Output = ()>) -> Ran {
        let Self { running: Running { mut input, out, errors, mut program }, mut given, known: _known, place: _place } = self;
        // Beside the wait for its end: it may read nothing of it.
        let gives = tokio::spawn(async move {
            if let Some(sent) = sent {
                _ = input.write_all(sent.as_bytes()).await
            }
        });
        let printed = tokio::spawn(last_of(out, if is_shown { PRINTED } else { 0 }));
        let errors = errors_of(errors);
        let is_over_time = tokio::select! {
            _ = program.end() => false,
            () = tokio::time::sleep(LIMIT) => true,
            () = stop => false,
        };
        let exit = program.stop().await;
        gives.abort();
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

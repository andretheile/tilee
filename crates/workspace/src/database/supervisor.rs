//! The process that has the server: it makes the database at its first need, starts it, watches over it and stops
//! it, one thing after another. The runner talks to it over a socket that the start hands to both.

use std::collections::VecDeque;
use std::fs;
use std::io::{BufRead as _, BufReader};
use std::os::fd::OwnedFd;
use std::os::unix::fs::PermissionsExt as _;
use std::os::unix::net::{UnixListener, UnixStream};
use std::process::ExitCode;
use std::sync::Arc;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::time::{Duration, Instant};

use nix::sys::signal::{SigSet, Signal};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_clock::Clock;

use super::contents::{self, Bound, Granted};
use super::server::{Reach, Server};
use super::watch::{Sessions, Watch};
use super::{SOCKETS, say, spaced, volume};
use crate::folder::{Folder, Writing};
use crate::ids::Account;
use crate::refusal::{About as _, Refusal, Result};
use crate::step::Step;
use crate::wire;
use tilee_rules::triggers::Grant;

pub const NONE_YET: &str = "no database yet";
/// Who may be `db`, such as a script of the administrator's, asks here for a database or for its removal.
const BY_HAND: &str = ".control.sock";
/// A start that failed is tried again at most this often, whoever asks.
const RETRY: Duration = Duration::from_secs(60);

/// How the database is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    /// Nothing has needed a database yet.
    Absent,
    Starting,
    Ready,
    /// There is none for now, and the message says why. The next need tries again.
    Failed,
    /// The server has stopped, and this process ends.
    Ended,
}

impl State {
    pub fn name(self) -> &'static str {
        match self {
            Self::Absent => "absent",
            Self::Starting => "starting",
            Self::Ready => "ready",
            Self::Failed => "failed",
            Self::Ended => "ended",
        }
    }
}

/// What is asked of it.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Ask {
    /// Something needs a database: `{"created"}`.
    Ensure,
    /// Removes a database that holds nothing: `{"dropped", "message"}`.
    DropEmpty,
    /// Ends every session of a role: `{"ended", "left"}`.
    End(String),
    /// Makes a project's schema, or puts it right.
    Schema(String),
    /// Binds a project's slot to its schema, or to none: `{"bound", "moved", "reason"}`.
    Bind { slot: u8, schema: Option<String> },
    /// Lets the assistant change these tables and no others: what came of each.
    Grant(Vec<Grant>),
    /// What a table is that the assistant might change.
    Table(String),
    /// Stops the server, before the container ends.
    Stop,
}

/// A line to the supervisor.
#[derive(Serialize, Deserialize)]
pub struct Asked {
    /// The answer has it too.
    pub id: u64,
    pub ask: Ask,
}

/// A line of the supervisor's.
#[derive(Serialize, Deserialize)]
#[serde(untagged)]
pub enum Said {
    Answer {
        id: u64,
        answer: Result<Value>,
    },
    /// The state is another one now.
    Now {
        state: State,
        /// Why, for a person.
        message: String,
    },
}

/// Who asked, and where the answer goes.
type Asker = (Arc<UnixStream>, u64);

/// The start's step: the supervisor as `db`, whose starter is the runner in the end.
#[derive(Serialize, Deserialize)]
pub(crate) struct Supervise;

impl Step for Supervise {
    const NAME: &'static str = "supervise";

    fn run(self, _files: Vec<OwnedFd>, starter: UnixStream) -> ExitCode {
        if let Err(refusal) = Account::of("db").and_then(|account| account.enter(None)) {
            eprintln!("board-db: {refusal}");
            return ExitCode::FAILURE;
        }
        run(Some(starter))
    }
}

/// Runs until it is told to stop, or the server ends.
pub fn run(runner: Option<UnixStream>) -> ExitCode {
    let server = Arc::new(Server::default());
    if let Err(refusal) = stop_when_told(&server) {
        eprintln!("board-db: {refusal}");
        return ExitCode::FAILURE;
    }
    let (heard, asks) = channel();
    let runner = runner.map(Arc::new);
    if let Some(runner) = runner.clone() {
        let heard = heard.clone();
        // It reads what it is told, or goes without.
        let _ = runner.set_write_timeout(Some(Duration::from_secs(5)));
        std::thread::spawn(move || hear_the_runner(&runner, &heard));
    }
    match listen() {
        Ok(listener) => drop(std::thread::spawn(move || hear_by_hand(&listener, &heard))),
        Err(refusal) => say("control-socket-failed", &[("error", &refusal)]),
    }
    let (state, message, since) = (State::Starting, String::new(), Instant::now());
    Supervisor { server, runner, asks, waiting: VecDeque::new(), watch: Watch::default(), lock: None, state, message, since }.serve()
}

/// The container that this is alone in ends with a signal.
fn stop_when_told(server: &Arc<Server>) -> Result<()> {
    let told: SigSet = [Signal::SIGTERM].into_iter().collect();
    told.thread_block()?;
    let server = Arc::clone(server);
    std::thread::spawn(move || {
        if told.wait().is_ok() {
            let _stopped = server.stopped();
            leave(0);
        }
    });
    Ok(())
}

fn leave(code: i32) -> ! {
    let _ = Folder::open(SOCKETS).and_then(|folder| folder.unlink(BY_HAND));
    std::process::exit(code)
}

fn listen() -> Result<UnixListener> {
    let folder = Folder::open(SOCKETS)?;
    folder.remove(BY_HAND)?;
    let path = format!("{SOCKETS}/{BY_HAND}");
    // `db` alone may ask, from the first moment.
    let before = rustix::process::umask(rustix::fs::Mode::from_raw_mode(0o177));
    let listener = UnixListener::bind(&path);
    rustix::process::umask(before);
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
    Ok(listener?)
}

fn hear_the_runner(runner: &Arc<UnixStream>, heard: &Sender<(Asker, Ask)>) {
    for line in BufReader::new(&**runner).lines().map_while(std::result::Result::ok) {
        match serde_json::from_str(&line) {
            Ok(Asked { id, ask }) => drop(heard.send(((Arc::clone(runner), id), ask))),
            Err(error) => say("not-understood", &[("error", &error)]),
        }
    }
}

fn hear_by_hand(listener: &UnixListener, heard: &Sender<(Asker, Ask)>) {
    for stream in listener.incoming().filter_map(std::result::Result::ok) {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let Ok((Asked { id, ask }, _)) = wire::receive(&stream) else { continue };
        let asker = (Arc::new(stream), id);
        // Whatever else there is to ask is the runner's to ask.
        if matches!(ask, Ask::Ensure | Ask::DropEmpty) {
            let _ = heard.send((asker, ask));
        } else {
            answer(&asker, Err::<(), _>(Refusal::new("EPERM", "a database is made or removed here, and nothing else")));
        }
    }
}

fn answer(asker: &Asker, answer: Result<impl Serialize>) {
    let answer = answer.and_then(|answer| serde_json::to_value(answer).map_err(|error| Refusal::new("EIO", error.to_string())));
    // Whoever asked may be gone.
    let _ = wire::send(&asker.0, &Said::Answer { id: asker.1, answer }, &[]);
}

/// Asks the supervisor of the running workspace, as `db`.
pub fn ask(ask: Ask) -> Result<Value> {
    let out_of_reach = "cannot reach the database supervisor";
    let stream = UnixStream::connect(format!("{SOCKETS}/{BY_HAND}")).about(out_of_reach)?;
    stream.set_read_timeout(Some(Duration::from_secs(300)))?;
    wire::send(&stream, &Asked { id: 0, ask }, &[]).about(out_of_reach)?;
    match wire::receive(&stream).about(out_of_reach)?.0 {
        Said::Answer { answer, .. } => answer,
        Said::Now { .. } => Err(Refusal::new("EPROTO", "the database supervisor answered something else")),
    }
}

struct Supervisor {
    server: Arc<Server>,
    runner: Option<Arc<UnixStream>>,
    asks: Receiver<(Asker, Ask)>,
    /// What came while something else was done.
    waiting: VecDeque<(Asker, Ask)>,
    watch: Watch,
    /// The volume, from the first start of a server on it.
    lock: Option<OwnedFd>,
    state: State,
    message: String,
    /// When the state became this one.
    since: Instant,
}

#[derive(Serialize)]
struct Ensured {
    created: bool,
}

#[derive(Serialize)]
struct Dropped {
    dropped: bool,
    message: &'static str,
}

impl Supervisor {
    fn serve(mut self) -> ! {
        // A volume without a database stays without one until something needs it.
        let _ = volume::tidy();
        let _ = self.open(false);
        loop {
            let patience = if self.state == State::Ready { Duration::from_secs(1) } else { Duration::from_secs(3600) };
            let next = match self.waiting.pop_front() {
                Some(waiting) => Ok(waiting),
                None => self.asks.recv_timeout(patience),
            };
            match next {
                Ok((asker, ask)) => self.take(&asker, ask),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => std::thread::sleep(patience),
            }
            if self.state != State::Ready {
                continue;
            }
            if !self.server.runs() {
                self.set(State::Ended, &format!("the database server ended: {}", self.server.last_words()));
                leave(1);
            }
            self.watch.look();
        }
    }

    /// Says how things stand: to the runner, and to everybody who may connect.
    fn set(&mut self, state: State, message: &str) {
        (self.state, self.since) = (state, Instant::now());
        message.clone_into(&mut self.message);
        if let Some(runner) = &self.runner {
            let _ = wire::send(runner, &Said::Now { state, message: message.to_owned() }, &[]);
        }
        let now = Clock::new().now().to_string();
        let file = spaced(&[("state", state.name()), ("message", message), ("at", &now)]);
        let written =
            Folder::open(SOCKETS).map_err(Refusal::from).and_then(|folder| folder.write("state.json", file.as_bytes(), Writing { mode: 0o640, synced: false, over_folder: false }));
        if let Err(refusal) = written {
            say("state-file-failed", &[("error", &refusal)]);
        }
        say("state", &[("state", &state.name()), ("message", &message)]);
    }

    /// Opens the workspace's database to it. With `make`, a volume without one gets one.
    fn open(&mut self, make: bool) -> Result<()> {
        let opened = self.start(make);
        match &opened {
            Ok(true) => self.set(State::Ready, ""),
            Ok(false) => self.set(State::Absent, NONE_YET),
            Err(refusal) => {
                self.server.stop();
                self.set(State::Failed, &refusal.message);
            }
        }
        opened.map(|_| ())
    }

    /// False when there is no database.
    fn start(&mut self, make: bool) -> Result<bool> {
        let is_there = volume::has_one()?;
        if !is_there && !make {
            return Ok(false);
        }
        self.set(State::Starting, "");
        if !is_there {
            volume::make()?;
        }
        if self.lock.is_none() {
            let in_use = "another program runs a server on this database volume (an archive of the workspace being written); \
                          the workspace runs without its database until it is restarted";
            self.lock = Some(volume::lock()?.ok_or_else(|| Refusal::new("EBUSY", in_use))?);
        }
        self.server.start(Reach::Itself)?;
        contents::set_up(Reach::Itself).about("the database could not be set up")?;
        self.server.stop();
        self.server.start(Reach::Workspace)?;
        Ok(true)
    }

    fn take(&mut self, asker: &Asker, ask: Ask) {
        let no_database = || Refusal::new("ENOENT", "there is no database in this start");
        match ask {
            Ask::Ensure => {
                let ensured = self.ensure();
                if matches!(ensured, Ok(Ensured { created: true })) {
                    self.refuse_the_drops_that_waited();
                }
                answer(asker, ensured);
            }
            Ask::DropEmpty => answer(asker, self.drop_empty()),
            Ask::Stop => {
                self.watch.forget();
                self.server.stop();
                self.set(State::Ended, "stopped with the workspace");
                answer(asker, Ok(()));
                leave(0);
            }
            Ask::End(_) if self.state == State::Absent => answer(asker, Ok(Sessions::default())),
            _ if self.state != State::Ready => answer(asker, Err::<(), _>(no_database())),
            Ask::End(role) => answer(asker, self.watch.end_sessions(&role)),
            Ask::Schema(name) => answer(asker, contents::make_schema(&name)),
            Ask::Bind { slot, schema } => answer(asker, self.bind(slot, schema.as_deref())),
            Ask::Grant(tables) => answer(asker, self.grant(&tables)),
            Ask::Table(name) => answer(asker, contents::table(&name)),
        }
    }

    fn ensure(&mut self) -> Result<Ensured> {
        if self.state == State::Ready {
            return Ok(Ensured { created: false });
        }
        if self.state == State::Failed
            && let Some(wait) = RETRY.checked_sub(self.since.elapsed())
        {
            return Err(Refusal::new("EAGAIN", format!("{} (tried again in {} s at the earliest)", self.message, wait.as_secs() + 1)));
        }
        let created = !volume::has_one().unwrap_or(true);
        self.open(true)?;
        Ok(Ensured { created })
    }

    /// Whoever asked for the database is told in a moment that it is there. A drop that was asked for before that
    /// does not take it away again.
    fn refuse_the_drops_that_waited(&mut self) {
        self.waiting.extend(self.asks.try_iter());
        self.waiting.retain(|(asker, ask)| {
            let is_drop = matches!(ask, Ask::DropEmpty);
            if is_drop {
                let message = "refused: the database was made just now for something that needs it, while this drop waited; it is in use";
                answer(asker, Err::<(), _>(Refusal::new("EBUSY", message)));
            }
            !is_drop
        });
    }

    /// The look that decides and the removal are one step, in which nobody else can connect. The first look, while
    /// the database is open, only spares the sessions of one that holds something.
    fn drop_empty(&mut self) -> Result<Dropped> {
        match self.state {
            State::Absent => return Ok(Dropped { dropped: false, message: "this workspace has no database yet" }),
            State::Ready => contents::must_hold_nothing(Reach::Workspace)?,
            state => return Err(Refusal::new("EAGAIN", format!("the database is {}, so it cannot be checked", state.name()))),
        }
        self.set(State::Starting, "closed for a moment: looking whether it holds anything of its own");
        self.watch.forget();
        self.server.stop();
        let empty = self.server.start(Reach::Itself).and_then(|()| contents::must_hold_nothing(Reach::Itself));
        self.server.stop();
        if let Err(refusal) = empty {
            match self.server.start(Reach::Workspace) {
                Ok(()) => self.set(State::Ready, ""),
                Err(refusal) => self.set(State::Failed, &refusal.message),
            }
            return Err(refusal);
        }
        // The lock lies in what is removed.
        self.lock = None;
        if let Err(refusal) = volume::remove() {
            self.set(State::Failed, &refusal.message);
            return Err(refusal);
        }
        say("dropped-empty", &[("cluster", &volume::CLUSTER)]);
        self.set(State::Absent, NONE_YET);
        Ok(Dropped { dropped: true, message: "removed empty database" })
    }

    fn bind(&mut self, slot: u8, schema: Option<&str>) -> Result<Bound> {
        let bound = contents::bind(slot, schema)?;
        let mut changed = Vec::new();
        if bound.changed {
            changed.push((slot, schema.filter(|_| bound.bound)));
        }
        changed.extend(bound.moved.map(|slot| (slot, None)));
        for (slot, schema) in changed {
            // A session keeps the role it acts as, so the ones that were there end with the old binding.
            for kind in ["project", "projcmd"] {
                self.watch.end_sessions(&format!("{kind}{slot}"))?;
            }
            say("slot", &[("slot", &slot), ("schema", &schema.unwrap_or("none"))]);
        }
        Ok(bound)
    }

    fn grant(&mut self, tables: &[Grant]) -> Result<Vec<Value>> {
        let Granted { results, took_back } = contents::grant(tables)?;
        if took_back {
            // A session notices with its next statement only.
            self.watch.end_sessions("quiet")?;
        }
        let held = results.iter().filter(|result| result["held"] == true).count();
        say("assistant-tables", &[("asked", &tables.len()), ("held", &held), ("took-back", &took_back)]);
        Ok(results)
    }
}

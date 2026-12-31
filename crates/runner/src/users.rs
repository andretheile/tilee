//! Who runs as whom.
//!
//! The runner cannot switch users, and holds the workspace's token and secrets. So whatever works with what an agent
//! or a tile may have written runs as another user, whose service starts it (`tilee_workspace::exec`). That
//! user's rights are all that it has.

use std::collections::BTreeMap;
use std::fmt;
use std::fs::File;
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use rustix::pipe::{PipeFlags, pipe_with};
use rustix::process::{Pid, Signal, kill_process_group};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tilee_rules::agents::Agent;
use tilee_rules::projects::MAX;
use tilee_workspace::exec::{self, Answer, Control};
use tilee_workspace::ids::Account;
use tilee_workspace::refusal::{About as _, Refusal, Result};
use tilee_workspace::request::Failure;
use tilee_workspace::start::HomeUser;
use tokio::io::{AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader, Lines};
use tokio::net::unix::pipe::{Receiver, Sender};
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};
use tokio::sync::{OwnedRwLockReadGuard, RwLock, watch};
use tokio::time::timeout;

use crate::database::Database;

/// A service answers at once, but for the 10 seconds that an end of all its user's processes may take. One that says
/// nothing for so long was stopped, or hangs.
const ANSWER: Duration = Duration::from_secs(30);
/// More than any program says that is run to its end.
const MOST: u64 = 256 << 20;
/// So much of what a program says is wrong is kept: its end.
const ERRORS: usize = 8 * 1024;
/// How long a program that is asked to end has for it.
const GRACE: Duration = Duration::from_secs(3);

/// What opens a file as the user that it runs as.
const OPEN: &str = "/opt/board/runner/exec/board-open";
/// What gives a program a terminal of its own, and its size. A link is on one line there, however long it is.
const TERMINAL: [&str; 3] = ["/opt/board/runner/exec/board-terminal", "1000", "50"];

/// One of the places that a workspace has for projects. Each has two users of its own.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub struct Slot(u8);

impl Slot {
    pub fn all() -> impl Iterator<Item = Self> {
        (1..=MAX as u8).map(Self)
    }

    pub const fn number(self) -> u8 {
        self.0
    }
}

impl From<Slot> for u8 {
    fn from(slot: Slot) -> Self {
        slot.0
    }
}

impl TryFrom<u8> for Slot {
    type Error = String;

    fn try_from(number: u8) -> Result<Self, String> {
        Self::all().find(|slot| slot.0 == number).ok_or_else(|| format!("there is no slot {number}"))
    }
}

impl fmt::Display for Slot {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

/// One of the places that a workspace has for the actions of its tiles, each with a user of its own. One action runs there
/// at a time.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Seat(u8);

impl Seat {
    pub fn all() -> impl Iterator<Item = Self> {
        (1..=ACTIONS.len() as u8).map(Self)
    }

    pub const fn number(self) -> u8 {
        self.0
    }
}

/// The users of the image that the runner has programs started as.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum User {
    /// Whose the repository is.
    Work,
    /// As whom the scripts of tiles run. It keeps nothing from one to the next.
    Script,
    /// As whom a job of a tile runs, the only one there is.
    Job,
    /// As whom the commands of the assistant's runs go. It may change nothing in the repository but some of the notes.
    Quiet,
    /// Whose home has the login of an agent's CLI, which only that CLI itself gets at.
    Agent(Agent),
    /// Whose the folder of a project is, and as whom all of its programs run but its commands.
    Project(Slot),
    /// As whom the commands of a project run that an assistant calls. It reaches no network.
    Command(Slot),
    /// As whom the script of a tile does an action. It keeps nothing, and reaches the hosts that the tile's person agreed to.
    Action(Seat),
    /// Who reads the person's mailbox. It keeps nothing, and reaches mail servers alone.
    Mail,
    /// As whom the reader of a tile reads a file. It reaches no network.
    Reader,
    /// As whom a browser draws a tile for whoever builds it. It reaches no network and nothing of the workspace.
    Browser,
    /// As whom the script of a tile runs at a connector. It reaches what that tile's person let it reach there.
    Home(HomeUser),
}

const PROJECTS: [&str; MAX] = ["project1", "project2", "project3", "project4"];
const COMMANDS: [&str; MAX] = ["projcmd1", "projcmd2", "projcmd3", "projcmd4"];
const ACTIONS: [&str; 2] = ["action1", "action2"];

impl User {
    /// Its name, which its service has too.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Work => "work",
            Self::Script => "script",
            Self::Job => "job",
            Self::Quiet => "quiet",
            Self::Agent(Agent::Antigravity) => "agy",
            // The same program works with the server's model.
            Self::Agent(Agent::Server) => Agent::Opencode.as_str(),
            Self::Agent(agent) => agent.as_str(),
            Self::Project(slot) => PROJECTS[slot.0 as usize - 1],
            Self::Command(slot) => COMMANDS[slot.0 as usize - 1],
            Self::Action(seat) => ACTIONS[seat.0 as usize - 1],
            Self::Mail => "imap",
            Self::Reader => "intake",
            Self::Browser => "browser",
            Self::Home(user) => user.name(),
        }
    }

    /// Its service is started again when it is gone, and nothing else needs it.
    const fn has_place_of_its_own(self) -> bool {
        matches!(self, Self::Project(_) | Self::Command(_) | Self::Action(_))
    }
}

/// A program, with everything that it gets.
#[derive(Clone, Debug)]
pub struct Command {
    /// By its full path, which is all that some services start, or by its name on the search path.
    pub program: String,
    pub args: Vec<String>,
    /// Nothing of the runner's own environment goes with it.
    pub env: BTreeMap<String, String>,
    pub folder: PathBuf,
}

/// What a program said until it ended.
#[derive(Debug)]
pub struct Output {
    /// Its exit code, or the signal that ended it as a negative number.
    pub exit: i32,
    pub out: Vec<u8>,
    /// The end of what it said was wrong.
    pub errors: String,
}

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Users(Arc<How>);

enum How {
    /// Each user has its service. Nothing in the container can start one again, so what went away is remembered here.
    Apart {
        gone: watch::Sender<Option<String>>,
        /// Whoever ends all that runs as `work` waits for the runner's own programs that do.
        work: Arc<RwLock<()>>,
        /// Where some of them have sessions, which a program of theirs may leave behind.
        database: Database,
    },
    /// Everything runs as the runner itself, for tests on one machine.
    Together,
}

impl Users {
    pub fn apart(database: Database) -> Self {
        Self(Arc::new(How::Apart { gone: watch::Sender::new(None), work: Arc::default(), database }))
    }

    pub fn together() -> Self {
        Self(Arc::new(How::Together))
    }

    pub fn are_apart(&self) -> bool {
        matches!(*self.0, How::Apart { .. })
    }

    /// Waits until a service is gone without which the workspace does not work, and says which. Only a new start of the
    /// container helps then.
    pub async fn gone(&self) -> String {
        if let How::Apart { gone, .. } = &*self.0
            && let Ok(gone) = gone.subscribe().wait_for(Option::is_some).await
        {
            return gone.clone().unwrap_or_default();
        }
        std::future::pending().await
    }

    /// Runs a program to its end.
    pub async fn run(&self, user: User, command: Command, input: Vec<u8>) -> Result<Output> {
        self.run_saying(MOST, user, command, input).await
    }

    /// The same for one that says no more than `most` bytes.
    pub async fn run_saying(&self, most: u64, user: User, command: Command, input: Vec<u8>) -> Result<Output> {
        let name = command.program.clone();
        let Running { input: to, out, errors, mut program } = self.start(user, command).await?;
        let give = async {
            let mut to = to;
            // It may end before it has read everything.
            let _ = to.write_all(&input).await;
        };
        let take = async {
            let mut all = Vec::new();
            out.take(most + 1).read_to_end(&mut all).await.map(|_| all)
        };
        let ((), out, errors, exit) = tokio::join!(give, take, last_of(errors, ERRORS), program.end());
        let (out, exit) = (out?, exit?);
        if out.len() as u64 > most {
            return Err(Refusal::new("EFBIG", format!("{name}: it said more than {} MB", most >> 20)));
        }
        Ok(Output { exit, out, errors: String::from_utf8_lossy(&errors).into_owned() })
    }

    /// Asks a helper of the image that takes one request and gives one answer (`tilee_workspace::request`). One that says
    /// nothing `within` that time is ended.
    pub async fn ask_helper<T: DeserializeOwned>(&self, user: User, command: Command, request: &impl Serialize, within: Duration) -> Result<T, Failure> {
        let request = serde_json::to_vec(request).map_err(|error| no_answer("bad_request", error))?;
        let said = match timeout(within, self.run(user, command, request)).await {
            Ok(said) => said?.out,
            Err(_) => return Err(no_answer("timeout", format!("the helper did not answer within {} seconds", within.as_secs()))),
        };
        read_answer(serde_json::from_slice(&said).map_err(unreadable)?)
    }

    /// Starts a program that wants a terminal. What it says is all in `out` then; only when it could not be started,
    /// `errors` has why. Where everybody is the same user it has none, which the programs of tests do without.
    pub async fn start_in_terminal(&self, user: User, mut command: Command) -> Result<Running> {
        if self.are_apart() {
            let [terminal, size @ ..] = TERMINAL.map(str::to_owned);
            let program = std::mem::replace(&mut command.program, terminal);
            command.args.splice(..0, size.into_iter().chain([program]));
        }
        self.start(user, command).await
    }

    /// Has a file opened by a program that runs as a script's user, so that no more is read than that user may.
    pub async fn open(&self, user: User, path: &str) -> Result<File> {
        let (from, says) = UnixStream::pair()?;
        // Whatever else runs as the user can hold it up.
        from.set_read_timeout(Some(ANSWER))?;
        let nothing = || File::options().read(true).write(true).open("/dev/null").map(OwnedFd::from);
        let command = Command { program: OPEN.to_owned(), args: vec![path.to_owned()], env: BTreeMap::new(), folder: "/".into() };
        // It ends when this is dropped.
        let _opens = self.start_with(user, command, [nothing()?, says.into(), nothing()?]).await.about("a file cannot be opened")?;
        tokio::task::spawn_blocking(move || tilee_workspace::open::receive(&from)).await.map_err(|error| Refusal::new("failed", error.to_string()))?
    }

    /// The number of a user, where each is one of their own.
    pub fn number(&self, user: User) -> Result<Option<u32>> {
        Ok(self.account(user)?.map(|account| account.uid))
    }

    /// The number of the group that is a user's own, where each is one of their own.
    pub fn group(&self, user: User) -> Result<Option<u32>> {
        Ok(self.account(user)?.map(|account| account.gid))
    }

    fn account(&self, user: User) -> Result<Option<Account>> {
        self.are_apart().then(|| Account::of(user.name())).transpose()
    }

    /// The home of a user, which is the runner's own where everybody is the same user.
    pub fn home(&self, user: User, own: &Path) -> PathBuf {
        if self.are_apart() { Path::new("/home").join(user.name()) } else { own.to_owned() }
    }

    /// Starts a program.
    pub async fn start(&self, user: User, command: Command) -> Result<Running> {
        let name = command.program.clone();
        let (theirs, to) = pipe()?;
        let (from, says) = pipe()?;
        let (from_errors, complains) = pipe()?;
        let not_ended = match &*self.0 {
            How::Apart { work, .. } if user == User::Work => Some(Arc::clone(work).read_owned().await),
            _ => None,
        };
        let how = self.start_with(user, command, [theirs, says, complains]).await.about(&name)?;
        let program = Program { users: self.clone(), user, name, how, ended: None, _not_ended: not_ended };
        Ok(Running { input: Sender::from_owned_fd(to)?, out: Receiver::from_owned_fd(from)?, errors: Receiver::from_owned_fd(from_errors)?, program })
    }

    async fn start_with(&self, user: User, command: Command, files: [OwnedFd; 3]) -> Result<Runs> {
        let Command { program, args, env, folder } = command;
        match &*self.0 {
            How::Together => {
                let [input, out, errors] = files.map(Stdio::from);
                let mut started = tokio::process::Command::new(program);
                started.args(args).env_clear().envs(env).current_dir(folder).stdin(input).stdout(out).stderr(errors).process_group(0).kill_on_drop(true);
                let child = started.spawn()?;
                let session = child.id().and_then(|id| Pid::from_raw(id.try_into().ok()?)).ok_or_else(|| Refusal::new("ESRCH", "it has ended"))?;
                Ok(Runs::Child { session, child: Box::new(child) })
            }
            How::Apart { .. } => {
                let argv = std::iter::once(program).chain(args).map(Into::into).collect();
                let program = exec::Program { argv, env: env.into_iter().map(|(name, value)| (name, value.into())).collect(), cwd: folder.into(), fds: vec![0, 1, 2] };
                let service = user.name();
                let (answer, said, tell) = self.ask(user, move || exec::ask(service, &program, &files)).await?;
                match answer {
                    Answer::Started { pid } => Ok(Runs::Held { session: Pid::from_raw(pid).unwrap_or(Pid::INIT), service, said, tell }),
                    other => Err(refused(service, other)),
                }
            }
        }
    }

    /// Ends everything that runs as a user, whoever started it, and its sessions of the database, and answers how many
    /// programs that were. Where everybody is the same user, nothing is.
    pub async fn end_all(&self, user: User) -> Result<usize> {
        let ended = self.end_programs(user).await;
        self.end_sessions(user).await;
        ended
    }

    async fn end_sessions(&self, user: User) {
        if let How::Apart { database, .. } = &*self.0
            && !matches!(user, User::Agent(_))
        {
            database.end_sessions(user).await;
        }
    }

    async fn end_programs(&self, user: User) -> Result<usize> {
        let How::Apart { work, .. } = &*self.0 else { return Ok(0) };
        let _alone = if user == User::Work { Some(work.write().await) } else { None };
        let service = user.name();
        match self.control(user, Control::EndAll).await? {
            Answer::AllEnded { ended, left: 0 } => Ok(ended),
            // It is not to be trusted any more: whoever is left may have kept it from that. Only a new start of the container
            // ends them now.
            Answer::AllEnded { left, .. } => {
                let left = format!("{left} processes of {service} are still there after it ended them");
                if user.has_place_of_its_own() {
                    return Err(Refusal::new("EBUSY", left));
                }
                let refusal = gone(service, &left);
                self.lost(user, &refusal);
                Err(refusal)
            }
            other => Err(refused(service, other)),
        }
    }

    /// Names the CLI of the run whose commands go as `user`. Only what it started may have some go there from now on, and
    /// nothing when there is none.
    pub async fn work_for(&self, user: User, cli: Option<Pid>) -> Result<()> {
        if !self.are_apart() {
            return Ok(());
        }
        match self.control(user, Control::Roots { pids: cli.map(|cli| cli.as_raw_nonzero().get()).into_iter().collect() }).await? {
            Answer::Roots { .. } => Ok(()),
            other => Err(refused(user.name(), other)),
        }
    }

    /// Whether Codex has asked, since it was named, for its tools to work as `user`. Where everybody is the same user, it
    /// never does.
    pub async fn is_bridged(&self, user: User) -> Result<bool> {
        if !self.are_apart() {
            return Ok(true);
        }
        match self.control(user, Control::Bridged).await? {
            Answer::Bridged { bridged } => Ok(bridged > 0),
            other => Err(refused(user.name(), other)),
        }
    }

    async fn control(&self, user: User, control: Control) -> Result<Answer> {
        let service = user.name();
        self.ask(user, move || exec::control(service, &control)).await.map(|(answer, ..)| answer)
    }

    /// Asks a user's service, and waits for its first answer. A program that it started ends when the connection does.
    async fn ask(&self, user: User, asks: impl FnOnce() -> Result<UnixStream> + Send + 'static) -> Result<(Answer, Said, OwnedWriteHalf)> {
        let service = user.name();
        let answered = async {
            let asked = tokio::task::spawn_blocking(asks).await.map_err(|_| gone(service, "the request was cut off"))?;
            let stream = asked.map_err(|refusal| gone(service, &refusal.message))?;
            stream.set_nonblocking(true)?;
            let (said, tell) = tokio::net::UnixStream::from_std(stream)?.into_split();
            let mut said = BufReader::new(said).lines();
            let answer = timeout(ANSWER, answer(service, &mut said)).await;
            Ok((answer.map_err(|_| gone(service, &format!("it did not answer within {} seconds", ANSWER.as_secs())))??, said, tell))
        };
        answered.await.inspect_err(|refusal| self.lost(user, refusal))
    }

    /// Remembers a service that is gone, unless it is started again.
    fn lost(&self, user: User, refusal: &Refusal) {
        if let How::Apart { gone, .. } = &*self.0
            && refusal.is(GONE)
            && !user.has_place_of_its_own()
        {
            gone.send_if_modified(|gone| gone.is_none() && gone.replace(format!("{}: {refusal}", user.name())).is_none());
        }
    }
}

/// The code of a refusal by which a service is gone.
pub const GONE: &str = "ESERVICE";

fn gone(service: &str, why: &str) -> Refusal {
    Refusal::new(GONE, format!("the {service} service is gone: {why}"))
}

/// Why a service did not do something.
fn refused(service: &str, answer: Answer) -> Refusal {
    match answer {
        Answer::Failed { error, message } => Refusal { code: error, message },
        Answer::Refused { refused, .. } => Refusal::new("EREFUSED", refused),
        other => Refusal::new("EPROTO", format!("the {service} service answered {other:?}")),
    }
}

/// What a service says, line by line.
type Said = Lines<BufReader<OwnedReadHalf>>;

/// The next answer of a service.
async fn answer(service: &str, said: &mut Said) -> Result<Answer> {
    let line = said.next_line().await.ok().flatten().ok_or_else(|| gone(service, "it went away"))?;
    serde_json::from_str(&line).map_err(|error| gone(service, &format!("it answers what cannot be read ({error})")))
}

/// A program that runs, with this side's ends of its pipes.
pub struct Running {
    /// What it reads ends when this is dropped.
    pub input: Sender,
    pub out: Receiver,
    pub errors: Receiver,
    pub program: Program,
}

/// A program that runs. It ends when this value is dropped, and everything that it started does too.
pub struct Program {
    users: Users,
    user: User,
    name: String,
    how: Runs,
    ended: Option<i32>,
    _not_ended: Option<OwnedRwLockReadGuard<()>>,
}

enum Runs {
    Held { session: Pid, service: &'static str, said: Said, tell: OwnedWriteHalf },
    Child { session: Pid, child: Box<tokio::process::Child> },
}

impl Program {
    /// The session that it leads, and that all it starts is in.
    pub fn session(&self) -> Pid {
        let (Runs::Held { session, .. } | Runs::Child { session, .. }) = self.how;
        session
    }

    /// Waits for its end, and the end of what it started; its exit code, or the signal that ended it as a negative number.
    pub async fn end(&mut self) -> Result<i32> {
        if let Some(exit) = self.ended {
            return Ok(exit);
        }
        let exit = self.how.end().await.inspect_err(|refusal| self.users.lost(self.user, refusal)).about(&self.name)?;
        if self.user == User::Script {
            // Nothing else runs as it, and its service has ended what this one left.
            self.users.end_sessions(User::Script).await;
        }
        self.ended = Some(exit);
        Ok(exit)
    }

    /// Interrupts it, as a person does at a terminal, for it to say what it has. Then it is as [`Program::stop`] has it.
    pub async fn interrupt(&mut self) -> Result<i32> {
        if self.ended.is_none() {
            self.how.signal(Signal::INT, "SIGINT").await;
            if let Ok(ended) = timeout(GRACE, self.end()).await {
                return ended;
            }
        }
        self.stop().await
    }

    /// Asks it to end, and ends it when it has not after a while. One that has ended already is as it was.
    pub async fn stop(&mut self) -> Result<i32> {
        self.stop_within(GRACE).await
    }

    /// The same for one that has so long for it.
    pub async fn stop_within(&mut self, grace: Duration) -> Result<i32> {
        if let Some(exit) = self.ended {
            return Ok(exit);
        }
        self.how.signal(Signal::TERM, "SIGTERM").await;
        if let Ok(ended) = timeout(grace, self.end()).await {
            return ended;
        }
        self.how.signal(Signal::KILL, "SIGKILL").await;
        self.end().await
    }
}

impl Runs {
    async fn end(&mut self) -> Result<i32> {
        match self {
            Self::Held { service, said, .. } => loop {
                if let Answer::Ended { exit } = answer(service, said).await? {
                    return Ok(exit);
                }
            },
            Self::Child { session, child } => {
                use std::os::unix::process::ExitStatusExt as _;
                let status = child.wait().await?;
                // What it left running goes with it.
                let _ = kill_process_group(*session, Signal::KILL);
                Ok(status.code().or(status.signal().map(|signal| -signal)).unwrap_or(-1))
            }
        }
    }

    /// Sends a signal to it and to all that it started. One that has ended meanwhile gets none.
    async fn signal(&mut self, signal: Signal, name: &str) {
        match self {
            Self::Held { tell, .. } => {
                let mut line = serde_json::to_vec(&exec::Pass { signal: name.to_owned() }).unwrap_or_default();
                line.push(b'\n');
                let _ = tell.write_all(&line).await;
            }
            Self::Child { session, .. } => _ = kill_process_group(*session, signal),
        }
    }
}

/// What a helper of the image answers in the end: beside the word `ok` it is all what was asked for, or all why not.
pub fn read_answer<T: DeserializeOwned>(mut answer: Map<String, Value>) -> Result<T, Failure> {
    let is_done = answer.remove("ok") == Some(Value::Bool(true));
    if is_done { T::deserialize(Value::Object(answer)).map_err(unreadable) } else { Err(Failure::deserialize(Value::Object(answer)).map_err(unreadable)?) }
}

pub fn unreadable(error: serde_json::Error) -> Failure {
    no_answer("no_answer", format!("the helper gave no answer that can be read ({error})"))
}

pub fn no_answer(code: &str, why: impl fmt::Display) -> Failure {
    Failure { code: code.to_owned(), message: why.to_string(), log: String::new() }
}

/// The end of what a program says, at most so many bytes of it.
pub async fn last_of(mut says: Receiver, most: usize) -> Vec<u8> {
    let (mut last, mut piece) = (Vec::new(), [0; 4096]);
    while let Ok(got @ 1..) = says.read(&mut piece).await {
        last.extend_from_slice(&piece[..got]);
        last.drain(..last.len().saturating_sub(most));
    }
    last
}

/// The name of the signal that ended a program, from its exit code as [`Output`] has it.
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

/// Where one end is read, and the other written.
fn pipe() -> Result<(OwnedFd, OwnedFd)> {
    Ok(pipe_with(PipeFlags::CLOEXEC)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shell(script: &str) -> Command {
        Command { program: "/bin/sh".into(), args: vec!["-c".into(), script.into()], env: BTreeMap::from([("GIVEN".into(), "yes".into())]), folder: "/".into() }
    }

    #[tokio::test]
    async fn a_program_gets_what_it_is_given_and_nothing_else() {
        let users = Users::together();
        let said = users.run(User::Work, shell("cat; echo \"$GIVEN ${HOME-none}\"; pwd; echo wrong >&2; exit 3"), b"in\n".to_vec()).await.unwrap();
        assert_eq!((said.exit, said.out.as_slice(), said.errors.as_str()), (3, &b"in\nyes none\n/\n"[..], "wrong\n"));
        assert_eq!(users.run(User::Work, shell("kill -9 $$"), Vec::new()).await.unwrap().exit, -9);
        let missing = Command { program: "/nothing/here".into(), ..shell("") };
        assert_eq!(users.run(User::Work, missing, Vec::new()).await.unwrap_err().code, "ENOENT");
    }

    #[tokio::test]
    async fn much_goes_in_and_out_at_once() {
        let much: Vec<u8> = (0..4_000_000_u32).map(|n| n as u8).collect();
        let said = Users::together().run(User::Work, shell("cat; yes | head -c 100000 >&2"), much.clone()).await.unwrap();
        assert_eq!((said.out == much, said.errors.len()), (true, ERRORS));
        // One that reads nothing of it ends all the same.
        assert_eq!(Users::together().run(User::Work, shell("exit 0"), much).await.unwrap().exit, 0);
    }

    #[tokio::test]
    async fn one_that_is_told_to_stop_has_a_moment_for_it() {
        let started = async |script: &str| {
            // A shell says there that a program of its was ended.
            let Running { mut out, errors, program, .. } = Users::together().start(User::Script, shell(script)).await.unwrap();
            out.read_exact(&mut [0; 6]).await.unwrap();
            (out, errors, program)
        };
        let (out, _errors, mut program) = started("trap 'echo over; exit 4' TERM; echo ready; while :; do sleep 0.01; done").await;
        assert_eq!((program.stop().await.unwrap(), program.stop().await.unwrap(), last_of(out, 4).await), (4, 4, b"ver\n".to_vec()));
        // All that it started ends with it.
        let (out, _errors, mut program) = started("sleep 60 & echo ready; exit 0").await;
        assert_eq!((program.end().await.unwrap(), last_of(out, 4).await), (0, Vec::new()));
        let (_out, _errors, mut program) = started("trap 'exit 5' INT; echo ready; while :; do sleep 0.01; done").await;
        assert_eq!(program.interrupt().await.unwrap(), 5);
        let (_out, _errors, mut program) = started("trap '' TERM; echo ready; while :; do sleep 0.01; done").await;
        assert_eq!(program.stop().await.unwrap(), -9);
    }
}

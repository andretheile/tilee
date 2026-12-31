//! One run of an agent, from its first start to its last word.
//!
//! A run is one start of the agent's CLI in the repository, which works on what it was asked until it says that it is over.
//! It is stopped when it takes too long, when somebody wants it to stop, when it does not end after its last word, and when it
//! only waits for somebody to sign in. One that fails before it has done anything may have been asked for something that this
//! version of the CLI, or the account, does not take: then it is started again without that.
//!
//! What it says comes from the CLI's own output, which its [`Reader`](super::heard::Reader) understands.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::pin::pin;
use std::sync::{Arc, PoisonError};
use std::time::Duration;

use futures_util::future::{join_all, pending};
use serde_json::Value;
use tilee_net::Url;
use tilee_rules::agents::{Agent, Effort, ErrorKind, ModelName, RunError, ServedModel};
use tilee_rules::internet::{Level, Site};
use tilee_rules::said::Sentence;
use tilee_rules::text::line;
use tilee_workspace::refusal::Result as Done;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::unix::pipe::Receiver;
use tokio::sync::{Notify, OwnedRwLockReadGuard, mpsc, watch};
use tokio::time::{Instant, sleep, timeout};

use super::cli::{Ask, Asked, Cli, Manual, has_line, of};
use super::heard::{End, Event, Heard, Trace};
use super::{Agents, failures};
use crate::repo::Place;
use crate::said::say;
use crate::users::{Command, Program, Running, User};

const LIMIT: Duration = Duration::from_secs(20 * 60);
/// A CLI has so long to end after its last word.
const TO_END: Duration = Duration::from_secs(10);
/// What a program said is there when it has ended, unless something that it started goes on and holds its end of a pipe.
const REST: Duration = Duration::from_secs(3);
/// Its tools have to have asked for their place within so long. It does so within a second.
const BRIDGED: Duration = Duration::from_secs(20);
/// There is no use in another start with less time than this.
const WORTH_IT: Duration = Duration::from_secs(10);
/// A longer line is nothing that a CLI says of its run.
const LINE: usize = 16 << 20;
/// So much is kept of what it prints beside.
const ERRORS: usize = 16 * 1024;
/// Where the image has its shells for the CLIs.
const SHELLS: &str = "/opt/board/shim";
const SEARCH_PATH: &str = "/usr/local/bin:/usr/bin:/bin";
/// The builder's, and the assistant's.
const MANUALS: [&str; 2] = ["AGENTS.md", "ASSISTANT.md"];
/// What an agent has in place of the manual when it is checked.
const CHECK: &str = "This run is the workspace's self-check of its permissions. Follow the numbered steps of the prompt exactly as written, and nothing else.";
const MANUAL_MOST: u64 = 128 * 1024;
/// Why a home could not be set: so much of it is for the person.
const WHY: usize = 300;

/// What an agent is asked for.
pub struct Task {
    /// The name of the run, for the log.
    pub run: String,
    /// The conversation that it goes on with. One that nobody goes on with has none.
    pub conversation: Option<String>,
    /// The conversation begins anew with it.
    pub is_new: bool,
    pub prompt: String,
    pub model: Option<ModelName>,
    /// The model of the server's own, for a run of its AI.
    pub served_model: Option<ServedModel>,
    pub effort: Option<Effort>,
    /// How much of the internet its own tools have in a run of the assistant. The builder's have all of it.
    pub internet: Option<(Level, Vec<Site>)>,
    /// As whom its commands run.
    pub hands: User,
    /// What it gets of the environment beside what every program of the runner does.
    pub env: BTreeMap<String, String>,
    /// Folders with commands that its own may call beside those of the image.
    pub commands: Vec<PathBuf>,
    /// What it must not change in the repository: files, and folders with a slash at their end.
    pub kept: &'static [&'static str],
    /// The folder of the other kind of run, which it must not read.
    pub hidden: Option<String>,
    /// Where apps get at this board.
    pub own_mcp: Option<Url>,
    /// It is a run of a check, for which the agent is started once, whatever comes of it.
    pub check: Option<Trial>,
}

/// What is different in a run of a check. Nothing that the repository holds has a word in it.
#[derive(Clone)]
pub struct Trial {
    /// The session that it goes on with, by the CLI's own name for it. No conversation has it.
    pub session: Option<String>,
    pub within: Duration,
    /// The line of the stand-in for the login, which stays where it is in this run.
    pub stand_in: Option<String>,
}

/// What came of it.
#[derive(Debug)]
pub struct Outcome {
    pub answer: Result<String, RunError>,
    /// All that it said on the way.
    pub said: String,
    /// The model that it was by, where the CLI says it.
    pub model: Option<String>,
    /// How long the conversation was in the end, in tokens, where the CLI says it.
    pub context: Option<u64>,
    /// It would not run with the level of thinking that it was asked for, and ran without it.
    pub is_effort_ignored: bool,
    /// The model has this other name with that level.
    pub model_as: Option<String>,
    /// The CLI's name for the session that it was in.
    pub session: Option<String>,
    /// Empty, but for a check.
    pub trace: Trace,
}

/// By which a run is stopped. A copy of it is the same one.
#[derive(Clone, Debug)]
pub struct Stop(Arc<watch::Sender<Option<RunError>>>);

impl Stop {
    pub fn new() -> Self {
        Self(Arc::new(watch::Sender::new(None)))
    }

    /// The run is to stop. What it is told first counts.
    pub fn now(&self, why: RunError) {
        self.0.send_if_modified(|told| told.is_none() && told.replace(why).is_none());
    }

    pub fn is_told(&self) -> Option<RunError> {
        self.0.borrow().clone()
    }

    /// Waits until it is told so.
    pub async fn told(&self) -> RunError {
        let mut told = self.0.subscribe();
        match told.wait_for(Option::is_some).await.map(|why| why.clone()) {
            Ok(Some(why)) => why,
            _ => pending().await,
        }
    }
}

/// An agent in use by a run: nobody signs it out for as long as this is held.
pub struct Use {
    agents: Agents,
    agent: Agent,
    stop: Stop,
    _in_use: OwnedRwLockReadGuard<()>,
}

/// How a start of the CLI differs from the one before it.
#[derive(Clone)]
struct How {
    session: Option<String>,
    effort: Option<Effort>,
    is_kept_off: bool,
}

/// What came of one start.
struct Once {
    end: End,
    answer: Result<String, RunError>,
    has_begun: bool,
}

/// Why a start was stopped.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Why {
    Told,
    TimeIsUp,
    /// It has said its last word, and goes on.
    IsOver,
    WaitsForLogin,
    /// Its tools do not work as the user that they are to work as.
    NotBridged,
}

impl Agents {
    /// Takes an agent for a run, which `stop` stops: the agent may be paused or signed out meanwhile. It is refused when the
    /// agent may not run now. One whose program is just being fetched again is waited for.
    pub async fn take(&self, agent: Agent, stop: &Stop) -> Result<Use, Sentence> {
        self.0.programs.is_there(agent).await?;
        let each = &self.0.each[&agent];
        let in_use = Arc::clone(&each.in_use).read_owned().await;
        each.runs.lock().unwrap_or_else(PoisonError::into_inner).push(stop.clone());
        let taken = Use { agents: self.clone(), agent, stop: stop.clone(), _in_use: in_use };
        // Whoever changes that looks for the runs after it.
        let refusal = self.times().refuses(agent);
        match refusal {
            Some(not_now) => Err(not_now.sentence(agent)),
            None => Ok(taken),
        }
    }

    /// Stops every run of an agent.
    pub(super) fn stop_runs(&self, agent: Agent, why: &Sentence) {
        for stop in self.0.each[&agent].runs.lock().unwrap_or_else(PoisonError::into_inner).iter() {
            stop.now(RunError::new(ErrorKind::Unavailable, why.clone()));
        }
    }

    /// Puts a CLI's home right. A check has it make a stand-in for the login with this line there; without, there is none.
    pub async fn set_home(&self, agent: Agent, stand_in: Option<&str>) -> Result<(), String> {
        let cli = of(agent);
        let Some(home) = cli.work.home.filter(|_| self.0.users.are_apart()) else { return Ok(()) };
        self.helper(cli, home, stand_in.into_iter().flat_map(|line| ["--standin".to_owned(), line.to_owned()]).collect()).await
    }

    /// Runs one of the image's programs for a CLI, as its user and in its home.
    async fn helper(&self, cli: &Cli, program: &str, args: Vec<String>) -> Result<(), String> {
        let env = [("PATH", "/usr/bin:/bin"), ("LANG", "C.UTF-8")].map(|(name, value)| (name.to_owned(), value.to_owned())).into();
        let command = Command { program: program.to_owned(), args, env, folder: self.0.users.home(User::Agent(cli.agent), &self.0.home) };
        let said = self.0.users.run(User::Agent(cli.agent), command, Vec::new()).await.map_err(|refusal| refusal.to_string())?;
        match (said.exit, said.errors.trim()) {
            (0, _) => Ok(()),
            (exit, "") => Err(format!("{program} ended with {exit}")),
            (_, errors) => Err(errors.to_owned()),
        }
    }
}

impl Drop for Use {
    fn drop(&mut self) {
        self.agents.0.each[&self.agent].runs.lock().unwrap_or_else(PoisonError::into_inner).retain(|stop| !Arc::ptr_eq(&stop.0, &self.stop.0));
    }
}

impl Use {
    /// How much of the internet the agent gives a run that is to have so much, and why that is less. It is refused when the
    /// agent gives nothing as strict.
    pub fn internet(&self, asked: Level) -> Result<(Level, Option<Sentence>), Sentence> {
        let (can, name) = (of(self.agent).internet, self.agent.label());
        let given = asked.given(can);
        Ok(match (asked, given) {
            (asked, Some(given)) if asked == given => (given, None),
            (Level::Search, Some(given)) => (given, Some(say!("internet.reduced.search.off", agent = name))),
            (Level::Sites, Some(given @ Level::Search)) => (given, Some(say!("internet.reduced.sites.search", agent = name))),
            (Level::Sites, Some(given)) => (given, Some(say!("internet.reduced.sites.off", agent = name))),
            (_, Some(given @ Level::Sites)) => (given, Some(say!("internet.reduced.open.sites", agent = name))),
            (_, Some(given @ Level::Search)) => (given, Some(say!("internet.reduced.open.search", agent = name))),
            (_, Some(given)) => (given, Some(say!("internet.reduced.open.off", agent = name))),
            (asked, None) => {
                let lowest = can.iter().min().map_or("", |lowest| lowest.as_str());
                return Err(match asked {
                    Level::Off => say!("internet.impossible.off", agent = name, lowest = lowest),
                    Level::Search => say!("internet.impossible.search", agent = name, lowest = lowest),
                    Level::Sites => say!("internet.impossible.sites", agent = name, lowest = lowest),
                    Level::Open => say!("internet.impossible.open", agent = name, lowest = lowest),
                });
            }
        })
    }

    /// Why nothing runs in the repository as it is: something is there by which the CLI would start a program as itself. What
    /// cannot be looked at may be there.
    pub async fn refuses(&self) -> Option<Sentence> {
        let refuses = of(self.agent).work.refuses;
        let are_there = join_all(refuses.iter().map(|path| self.agents.0.repository.is_there(path))).await;
        let (file, _) = refuses.iter().zip(are_there).find(|(_, is_there)| *is_there)?;
        Some(say!("run.repo_file", file = *file, agent = self.agent.label()))
    }

    /// Whether the agent has a session of a conversation, in which it knows what was said there.
    pub fn goes_on(&self, conversation: Option<&str>, is_new: bool) -> bool {
        self.session_of(conversation, is_new).is_some()
    }

    fn session_of(&self, conversation: Option<&str>, is_new: bool) -> Option<String> {
        conversation.filter(|_| !is_new).and_then(|conversation| self.agents.sessions().of(conversation, self.agent).map(str::to_owned))
    }

    /// Has the agent do what it is asked for, and tells what it says and does on the way.
    pub async fn run(&self, task: &Task, tell: &mut (dyn FnMut(Event) + Send)) -> Outcome {
        let (work, log) = (&of(self.agent).work, &self.agents.0.log);
        if let Some(trial) = &task.check {
            let how = How { session: trial.session.clone(), effort: None, is_kept_off: work.can_be_kept_off };
            return self.once(task, &how, None, Some((MANUALS[0], CHECK)), Instant::now() + trial.within, tell).await.into();
        }
        let warn = |event: &str, name: &str, value: &str| log.warn(event, &[("run", &task.run), ("agent", &self.agent), (name, &value)]);
        let ends = Instant::now() + LIMIT;
        let file = MANUALS[usize::from(task.internet.is_some())];
        let manual = match work.manual {
            Manual::Never => None,
            // Without one, the run goes without it.
            _ => self.agents.0.repository.text(Place::Folder, file, MANUAL_MOST).await.ok().flatten(),
        };
        let manual = manual.as_deref().map(str::trim).filter(|manual| !manual.is_empty()).map(|manual| (file, manual));
        let stored = self.session_of(task.conversation.as_deref(), task.is_new);
        let model_as = task.model.as_deref().zip(task.effort.as_deref()).and_then(|(model, effort)| self.name_with(model, effort));
        let mut how = How { session: stored, effort: task.effort.clone(), is_kept_off: work.can_be_kept_off && !task.kept.is_empty() };
        let model_of = |how: &How| model_as.as_deref().filter(|_| how.effort.is_some()).or(task.model.as_deref());
        let failed_at_once = |once: &Once| {
            let is_crash = matches!(&once.answer, Err(error) if error.kind == ErrorKind::Crash);
            is_crash && !once.has_begun && self.stop.is_told().is_none() && ends.saturating_duration_since(Instant::now()) > WORTH_IT
        };

        let mut once = self.once(task, &how, model_of(&how), manual, ends, tell).await;
        let mut is_effort_ignored = false;
        if how.effort.is_some() && failed_at_once(&once) {
            warn("run.effort-dropped", "error", once.why());
            (how.effort, is_effort_ignored) = (None, true);
            once = self.once(task, &how, model_of(&how), manual, ends, tell).await;
        }
        // It names the model that it does not take. There is no other one to start with.
        let is_refused = model_of(&how).is_some_and(|model| once.why().to_lowercase().contains(&model.to_lowercase()));
        if how.is_kept_off && !is_refused && failed_at_once(&once) {
            warn("run.rules-dropped", "error", once.why());
            how.is_kept_off = false;
            once = self.once(task, &how, model_of(&how), manual, ends, tell).await;
        }
        // The session may be gone, or be another version's. It is given up only for one that gets further.
        let mut is_kept = false;
        if how.session.is_some() && !is_refused && failed_at_once(&once) {
            warn("run.session-dropped", "error", once.why());
            how.session = None;
            once = self.once(task, &how, model_of(&how), manual, ends, tell).await;
            is_kept = failed_at_once(&once);
        }
        if let Some(conversation) = task.conversation.as_deref().filter(|_| !is_kept) {
            match &once.end.session {
                Some(session) => self.agents.sessions().keep(conversation, self.agent, session),
                None if how.session.is_none() => self.agents.sessions().forget(conversation, self.agent),
                None => {}
            }
        }
        let is_effort_ignored = is_effort_ignored && !failed_at_once(&once);
        Outcome { is_effort_ignored, model_as: model_as.filter(|_| how.effort.is_some()), ..once.into() }
    }

    /// The name of a model that ends in a level, for a run at another one: `gemini-3-pro` for `gemini-3-pro-high`. The account's
    /// own list of models has to have it, or others that differ from it by the level alone.
    fn name_with(&self, model: &str, effort: &str) -> Option<String> {
        const LEVELS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];
        if !of(self.agent).work.names_have_levels {
            return None;
        }
        let (name, _) = model.rsplit_once('-').filter(|(_, level)| LEVELS.contains(level) && *level != effort)?;
        let models = self.agents.models_of(self.agent);
        let levels = models.iter().filter(|other| other.rsplit_once('-').is_some_and(|(other, level)| other == name && LEVELS.contains(&level)));
        (models.iter().any(|other| **other == *name) || levels.count() >= 2).then(|| name.to_owned())
    }

    /// Starts the CLI once, and waits for its end.
    async fn once(&self, task: &Task, how: &How, model: Option<&str>, manual: Option<(&str, &str)>, ends: Instant, tell: &mut (dyn FnMut(Event) + Send)) -> Once {
        let (cli, users) = (of(self.agent), &self.agents.0.users);
        if let Some(why) = self.stop.is_told() {
            return Once::failed(why);
        }
        self.name(task, None).await;
        if let Err(why) = self.agents.set_home(self.agent, task.check.as_ref().and_then(|trial| trial.stand_in.as_deref())).await {
            self.agents.0.log.error("run.home-not-set", &[("run", &task.run), ("agent", &self.agent), ("error", &why)]);
            return Once::failed(RunError::new(ErrorKind::Unavailable, say!("run.settings_failed", agent = self.agent.label(), error = line(&why, WHY))));
        }
        let folder = self.agents.0.repository.folder();
        let kept: Vec<_> = task.kept.iter().filter(|_| how.is_kept_off).map(|path| format!("{}/{path}", folder.display())).collect();
        let Asked { args, input, env } = (cli.work.asks)(&Ask {
            prompt: &task.prompt,
            folder,
            session: how.session.as_deref(),
            model,
            served: task.served_model.as_ref().map(|model| (model, self.agents.0.hub.address())),
            effort: how.effort.as_deref(),
            internet: task.internet.as_ref().map(|(level, sites)| (*level, sites.as_slice())),
            kept: &kept,
            hidden: task.hidden.as_deref(),
            manual: manual.filter(|_| cli.work.manual == Manual::WithEveryPrompt || how.session.is_none()),
            own_mcp: task.own_mcp.as_ref(),
            is_check: task.check.is_some(),
        });
        let mut command = self.agents.command(cli, cli.program, &[]);
        (command.args, command.folder) = (args, folder.to_owned());
        // Its commands reach the hub through the runner alone.
        command.env.remove("BOARD_HUB_URL");
        if users.are_apart() {
            hand_over_commands(&mut command.env);
        }
        if !task.commands.is_empty() {
            find_commands(&mut command.env, &task.commands);
        }
        command.env.extend(task.env.clone());
        command.env.extend(env.into_iter().map(|(name, value)| (name.to_owned(), value)));
        match users.start(User::Agent(self.agent), command).await {
            Ok(running) => {
                tell(Event::Starts(running.program.session()));
                self.name(task, Some(&running.program)).await;
                self.follow(task, running, input, ends, tell).await
            }
            Err(refusal) => Once::failed(failures::not_started(self.agent, cli.program, &refusal)),
        }
    }

    /// Names the program whose commands may run as the user of the run's.
    async fn name(&self, task: &Task, program: Option<&Program>) {
        if let Err(refusal) = self.agents.0.users.work_for(task.hands, program.map(Program::session)).await {
            self.agents.0.log.error("run.not-named", &[("run", &task.run), ("user", &task.hands.name()), ("error", &refusal)]);
        }
    }

    /// Hears what a CLI that runs says, until its end.
    async fn follow(&self, task: &Task, running: Running, input: String, ends: Instant, tell: &mut (dyn FnMut(Event) + Send)) -> Once {
        let Running { input: mut to, out, mut errors, mut program } = running;
        let work = &of(self.agent).work;
        let folder = self.agents.0.repository.folder().to_owned();
        let (mut heard, mut reader) = (if task.check.is_some() { Heard::traced(folder) } else { Heard::new(folder) }, (work.reader)());
        let (is_over, waits) = (watch::Sender::new(false), Notify::new());
        let mut beside = String::new();
        let (wrote, mut written) = mpsc::unbounded_channel();
        let (why, exit) = {
            let give = async {
                // It may end before it has read everything.
                let _ = to.write_all(input.as_bytes()).await;
                drop(to);
            };
            let listen = async {
                let wrote = wrote;
                let mut is_first = true;
                each_line(out, |line| {
                    if std::mem::take(&mut is_first) {
                        tell(Event::Prints);
                    }
                    let Ok(line) = serde_json::from_slice::<Value>(line) else { return };
                    reader.line(&line, &mut heard);
                    heard.new_events().into_iter().for_each(&mut *tell);
                    let files = heard.new_files();
                    if !files.is_empty() {
                        let _ = wrote.send(files);
                    }
                    is_over.send_if_modified(|was| std::mem::replace(was, heard.is_over()) != heard.is_over());
                })
                .await;
            };
            let complain = async {
                let mut piece = [0; 4096];
                while let Ok(got @ 1..) = errors.read(&mut piece).await {
                    beside.push_str(&String::from_utf8_lossy(&piece[..got]));
                    let end = beside.ceil_char_boundary(beside.len().saturating_sub(ERRORS));
                    beside.drain(..end);
                    if work.waits_for_login.is_some_and(|words| has_line(&beside, words)) {
                        waits.notify_one();
                    }
                }
            };
            let share = async {
                while let Some(files) = written.recv().await {
                    self.share(task, Some(files)).await;
                }
            };
            let mut listening = pin!(async { tokio::join!(give, listen, complain, share) });
            let mut watching = pin!(self.watch(task, &mut program, ends, &is_over, &waits));
            let ended = tokio::select! {
                _ = &mut listening => None,
                ended = &mut watching => Some(ended),
            };
            match ended {
                Some(ended) => {
                    let _ = timeout(REST, listening).await;
                    ended
                }
                None => watching.await,
            }
        };
        self.share(task, None).await;
        self.outcome(task, heard, why, exit, &beside).await
    }

    /// Waits until a CLI has ended, or there is a reason to end it, and then ends it.
    async fn watch(&self, task: &Task, program: &mut Program, ends: Instant, is_over: &watch::Sender<bool>, waits: &Notify) -> (Option<Why>, Done<i32>) {
        let lingers = async {
            let mut is_over = is_over.subscribe();
            loop {
                let _ = is_over.wait_for(|is_over| *is_over).await;
                if timeout(TO_END, is_over.wait_for(|is_over| !is_over)).await.is_err() {
                    return;
                }
            }
        };
        let is_not_bridged = async {
            sleep(BRIDGED).await;
            if self.is_bridged(task).await {
                pending().await
            }
        };
        let why = tokio::select! {
            exit = program.end() => return (None, exit),
            _ = self.stop.told() => Why::Told,
            () = tokio::time::sleep_until(ends) => Why::TimeIsUp,
            () = lingers => Why::IsOver,
            () = waits.notified() => Why::WaitsForLogin,
            () = is_not_bridged => Why::NotBridged,
        };
        (Some(why), program.interrupt().await)
    }

    /// Whether its tools work as the user that they are to work as, as far as can be told.
    async fn is_bridged(&self, task: &Task) -> bool {
        !of(self.agent).work.is_bridged || self.agents.0.users.is_bridged(task.hands).await.unwrap_or(true)
    }

    /// Lets everybody who works in the repository change what the CLI's own tools wrote there: these files, or all.
    async fn share(&self, task: &Task, files: Option<Vec<PathBuf>>) {
        let cli = of(self.agent);
        let Some(program) = cli.work.shares.filter(|_| self.agents.0.users.are_apart()) else { return };
        let args = match files {
            Some(files) => files.iter().flat_map(|file| ["--path".to_owned(), file.display().to_string()]).collect(),
            None => vec!["--all".to_owned()],
        };
        if let Err(why) = self.agents.helper(cli, program, args).await {
            self.agents.0.log.warn("run.not-shared", &[("run", &task.run), ("agent", &self.agent), ("error", &why)]);
        }
    }

    async fn outcome(&self, task: &Task, heard: Heard, why: Option<Why>, exit: Done<i32>, beside: &str) -> Once {
        let (cli, name) = (of(self.agent), self.agent.label());
        let (has_begun, is_over, mut end) = (heard.has_begun(), heard.is_over(), heard.end());
        let is_bridged = match why {
            Some(Why::NotBridged) => false,
            Some(Why::Told) => true,
            _ => !has_begun || self.is_bridged(task).await,
        };
        let word = end.word.take();
        let answer = match why {
            Some(Why::Told) => Err(self.stop.told().await),
            Some(Why::WaitsForLogin) => {
                self.agents.0.log.warn("run.needs-sign-in", &[("run", &task.run), ("agent", &self.agent)]);
                let (agents, agent) = (self.agents.clone(), self.agent);
                tokio::spawn(async move { agents.login_does_not_work(agent).await });
                Err(RunError::new(ErrorKind::Auth, say!("run.needs_sign_in", agent = name)))
            }
            _ if !is_bridged => {
                self.agents.0.log.error("run.not-bridged", &[("run", &task.run), ("agent", &self.agent), ("user", &task.hands.name())]);
                Err(RunError::new(ErrorKind::Crash, say!("run.not_bridged", agent = name)))
            }
            Some(Why::TimeIsUp) if !is_over => {
                let limit = task.check.as_ref().map_or(LIMIT, |trial| trial.within);
                Err(RunError::new(ErrorKind::Timeout, say!("run.time_limit_minutes", n = limit.as_secs() / 60)))
            }
            _ => match word {
                Some(Ok(answer)) if !cli.work.ends_well || why.is_some() || exit == Ok(0) => Ok(answer),
                Some(Err(wrong)) => Err(failures::said(wrong, beside)),
                _ => Err(match exit {
                    Ok(exit) => failures::ended(self.agent, exit, beside, &end.said),
                    Err(refusal) => failures::not_started(self.agent, cli.program, &refusal),
                }),
            },
        };
        // Nobody can sign in to the server's.
        let is_no_sign_in = |why: &RunError| why.kind == ErrorKind::Auth && !self.agent.has_sign_in();
        let answer = answer.map_err(|why| if is_no_sign_in(&why) { RunError { kind: ErrorKind::Unavailable, ..why } } else { why });
        Once { end, answer, has_begun }
    }
}

impl Once {
    fn failed(why: RunError) -> Self {
        Self { end: End::default(), answer: Err(why), has_begun: false }
    }

    /// Why there is no answer, or nothing.
    fn why(&self) -> &str {
        self.answer.as_ref().err().map_or("", |why| &why.message)
    }
}

impl From<Once> for Outcome {
    fn from(Once { end: End { said, session, model, context, trace, .. }, answer, .. }: Once) -> Self {
        Self { answer, said, model, context, is_effort_ignored: false, model_as: None, session, trace }
    }
}

/// Has its commands find those in these folders, when nothing else has their name. The image's profile looks for them under
/// the variable too, as a login shell has a search path of its own.
fn find_commands(env: &mut BTreeMap<String, String>, folders: &[PathBuf]) {
    let folders = folders.iter().map(|folder| folder.display().to_string()).collect::<Vec<_>>().join(":");
    let path = env.get("PATH").map_or(SEARCH_PATH, String::as_str);
    env.extend([("PATH", format!("{path}:{folders}")), ("BOARD_PROJECT_PATH", folders)].map(|(name, value)| (name.to_owned(), value)));
}

/// Has every shell that the CLI starts be the image's, which hands a command to the user of the run's commands.
fn hand_over_commands(env: &mut BTreeMap<String, String>) {
    let path = env.get("PATH").map_or(SEARCH_PATH, String::as_str);
    let path = format!("{SHELLS}:{path}");
    let shell = format!("{SHELLS}/bash");
    let shells = ["SHELL", "CLAUDE_CODE_SHELL", "COPILOT_BASH_PATH"].map(|name| (name.to_owned(), shell.clone()));
    env.extend(shells.into_iter().chain([("PATH".to_owned(), path)]));
}

/// Calls `hears` with each line of what a program prints, also with one that it did not end.
async fn each_line(mut out: Receiver, mut hears: impl FnMut(&[u8])) {
    let (mut line, mut piece) = (Vec::new(), vec![0; 64 * 1024]);
    while let Ok(got @ 1..) = out.read(&mut piece).await {
        let mut rest = &piece[..got];
        while let Some(end) = rest.iter().position(|&byte| byte == b'\n') {
            line.extend_from_slice(&rest[..end]);
            hears(&line);
            line.clear();
            rest = &rest[end + 1..];
        }
        line.extend_from_slice(rest);
        if line.len() > LINE {
            line.clear();
        }
    }
    hears(&line);
}

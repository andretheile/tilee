//! The runs of the agents that the hub asks for: for a message of the person's, or for a routine.
//!
//! There are two kinds, and of each one goes at a time. The builder may change everything in the repository, and what it
//! leaves there is committed. The assistant, for its person or for a routine, may change what is not there, and its notes;
//! whatever else it changed is put back. When the hub asks for one while another of its kind goes, it has given up on that
//! one, which is stopped then.
//!
//! The commands of a run go as a user of its kind. Nothing of that user's is left from before when a run begins, and nothing
//! of the run's when it is over. They reach the hub through the runner alone, which knows whose they are ([`Callers`]).
//! An assistant's run finds the notes open that it may read, and every other set closed.
//!
//! A check of an agent has runs of both kinds too, of which the hub hears nothing ([`Runs::try_out`]).

mod asked;
mod brief;
mod notes;
mod prompt;
mod telling;

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::io;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tilee_rules::triggers::{AgentRun, RunCancel};

use tilee_log::Log;
use tilee_rules::agents::{ErrorKind, RunError};
use tilee_rules::internet::{Level, Site};
use tilee_rules::names::TileName;
use tilee_rules::said::Sentence;
use tilee_rules::snapshot;
use tilee_rules::text::{code_points, first_units, trim};
use tilee_workspace::memory::{Memory, folder_of};
use tilee_workspace::refusal::Result as Done;
use tokio::sync::{OwnedRwLockReadGuard, RwLock};
use tokio::time::timeout;

pub use self::asked::{Asked, internet, name_in_the_hub};
use self::notes::Keeper;
use self::telling::{Built, End, Left, PutBack, Telling, Told};
use crate::agents::{Agents, Event, Outcome, Stop, Task, Use};
use crate::board::Board;
use crate::callers::{self, Callers, Going};
use crate::hub::Id;
use crate::person::Person;
use crate::projects::Projects;
use crate::repo::Repository;
use crate::said::say;
use crate::secrets::Secrets;
use crate::tidy;
use crate::triggers::{Answer, Kinds};
use crate::uploads::Uploads;
use crate::users::User;

/// An earlier run of the same kind has so long to end once it is told to: as long as its programs may take for it, and what
/// is done with what it left.
const PLACE: Duration = Duration::from_secs(36);
const REMEMBERED: usize = 100;
/// Each kind of run has a folder there for what it needs only while it goes. It is emptied after each.
pub const PASSING: &str = "/tmp/board";
const SUBJECT_MAX: usize = 72;
/// The hub takes so many of what a run changed, and no longer paths than this.
const NAMED: usize = 50;
const PATH_MAX: usize = 300;
/// What the assistant changes in no run. The files of the CLIs are among it, which would set them up.
const KEPT: [&str; 24] = [
    "widgets/",
    "offers/",
    "updates/",
    "playbooks/",
    "projects.json",
    "board.json",
    "theme.json",
    "looks/",
    "bin/",
    "examples/",
    "manual/",
    "AGENTS.md",
    "ASSISTANT.md",
    "CLAUDE.md",
    ".gitignore",
    ".git/",
    ".board/",
    ".claude/",
    "opencode.json",
    "opencode.jsonc",
    ".opencode/",
    ".grok/",
    ".cursor/",
    ".mcp.json",
];

/// What the runs need of the workspace.
pub struct Parts {
    pub agents: Agents,
    pub repository: Arc<Repository>,
    pub board: Board,
    pub uploads: Uploads,
    pub callers: Callers,
    pub secrets: Secrets,
    pub projects: Projects,
    pub person: Person,
    /// What every program of the runner finds in its environment.
    pub env: BTreeMap<String, String>,
}

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Runs(Arc<Inner>);

struct Inner {
    parts: Parts,
    notes: Keeper,
    state: Mutex<State>,
    /// Whoever goes has the place of its kind.
    builder: tokio::sync::Mutex<()>,
    assistant: tokio::sync::Mutex<()>,
    /// Held by every run until the hub knows how it ended.
    ends: Arc<RwLock<()>>,
    log: Log,
}

#[derive(Default)]
struct State {
    /// Those that go, and those that wait for the place of an earlier one.
    going: Vec<Goes>,
    /// The latest ones that ever were.
    known: VecDeque<Id>,
    is_over: bool,
}

impl State {
    /// A run has begun, which this stops.
    fn begin(&mut self, asked: &Asked) -> Stop {
        let stop = Stop::new();
        self.going.push(Goes { run: asked.run.clone(), is_builders: asked.is_builders(), stop: stop.clone() });
        self.known.push_back(asked.run.clone());
        if self.known.len() > REMEMBERED {
            self.known.pop_front();
        }
        stop
    }
}

/// What came of a run of a check.
pub struct Tried {
    pub outcome: Outcome,
    /// It was told to stop.
    pub was_stopped: bool,
}

struct Goes {
    run: Id,
    is_builders: bool,
    stop: Stop,
}

impl Runs {
    /// `memory` are the notes; what else of the runs outlives a start is in the runner's `home`.
    pub fn open(parts: Parts, memory: Memory, home: &Path, log: Log) -> io::Result<Self> {
        let notes = Keeper::open(memory, parts.uploads.users.are_apart(), home, log.clone())?;
        Ok(Self(Arc::new(Inner {
            parts,
            notes,
            state: Mutex::default(),
            builder: tokio::sync::Mutex::default(),
            assistant: tokio::sync::Mutex::default(),
            ends: Arc::default(),
            log,
        })))
    }

    /// What the hub asks for: a run, and an end of one.
    pub fn answer(&self, kinds: &mut Kinds) {
        let this = self.clone();
        kinds.add(move |asked: AgentRun| {
            let answer = asked.try_into().map_or_else(Answer::unreadable::<AgentRun>, |asked| this.start(asked));
            std::future::ready(answer)
        });
        let this = self.clone();
        kinds.add(move |RunCancel { run }| std::future::ready(this.cancel(&run)));
    }

    /// Why the workspace is not to be stopped now.
    pub fn is_busy(&self) -> Option<&'static str> {
        (!self.state().going.is_empty()).then_some("an agent run is going")
    }

    /// Ends every run, and waits until the hub knows of it. None begins any more.
    pub async fn stop(&self) {
        {
            let mut state = self.state();
            state.is_over = true;
            for going in &state.going {
                going.stop.now(stopped());
            }
        }
        let _all = self.0.ends.write().await;
    }

    /// Closes the notes that a run may have left open when the runner was ended.
    pub async fn close_notes(&self) {
        self.0.notes.close(None).await;
    }

    /// Has no run begin for as long as this is held. None when one goes, or is about to.
    pub fn pause(&self) -> Option<impl Sized + use<'_>> {
        Some((self.0.builder.try_lock().ok()?, self.0.assistant.try_lock().ok()?))
    }

    /// Lets the owner of the notes change them while no run uses them; none when one goes.
    pub async fn between<T: Send + 'static>(&self, change: impl FnOnce(&Memory) -> Done<T> + Send + 'static) -> Option<Done<T>> {
        let is_in_use = || self.state().going.iter().any(|going| !going.is_builders);
        self.0.notes.change(is_in_use, change).await
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.0.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn start(&self, asked: Asked) -> Answer {
        let mut state = self.state();
        let Some(until_told) = self.until_over(&state) else {
            return Answer::failed("the runner is shutting down".to_owned());
        };
        if state.known.contains(&asked.run) {
            return Answer::failed("this run was already carried out".to_owned());
        }
        let earlier: Vec<_> = state.going.iter().filter(|going| going.is_builders == asked.is_builders()).collect();
        if earlier.len() > 1 {
            return Answer::failed(format!("another {} run is already waiting for the earlier one to stop", mode(&asked)));
        }
        for earlier in earlier {
            self.0.log.warn("run.superseded", &[("run", &earlier.run), ("by", &asked.run)]);
            earlier.stop.now(RunError::new(ErrorKind::Cancelled, say!("run.superseded")));
        }
        let stop = state.begin(&asked);
        let this = self.clone();
        let now = Instant::now();
        tokio::spawn(async move {
            this.carry_out(asked, now, stop).await;
            drop(until_told);
        });
        Answer::yes()
    }

    /// Has an agent do something for a check, if no other run of its kind goes. The hub hears nothing of it, and what it
    /// leaves is not committed. Says why it did not start.
    pub async fn try_out(&self, asked: Asked) -> Result<Tried, String> {
        let (stop, _until_over) = {
            let mut state = self.state();
            let until_over = self.until_over(&state).ok_or("the runner is stopping")?;
            if state.going.iter().any(|going| going.is_builders == asked.is_builders()) {
                return Err(format!("a {} run is going", mode(&asked)));
            }
            (state.begin(&asked), until_over)
        };
        let done = self.go(&asked, &stop, &Telling::nobody()).await;
        self.is_over(&asked.run);
        let (outcome, _) = done.map_err(|why| why.message)?;
        Ok(Tried { outcome, was_stopped: stop.is_told().is_some() })
    }

    /// Whoever ends every run waits for as long as this is held. None when no run begins any more.
    fn until_over(&self, state: &State) -> Option<OwnedRwLockReadGuard<()>> {
        Arc::clone(&self.0.ends).try_read_owned().ok().filter(|_| !state.is_over)
    }

    fn is_over(&self, run: &Id) {
        self.state().going.retain(|going| going.run != *run);
    }

    fn cancel(&self, run: &Id) -> Answer {
        let state = self.state();
        if let Some(going) = state.going.iter().find(|going| going.run == *run) {
            going.stop.now(stopped());
            Answer::yes()
        } else if state.known.contains(run) {
            Answer::yes_with(Sentence::plain("the run had already ended"))
        } else {
            Answer::failed("no such run in this workspace".to_owned())
        }
    }

    /// One run, until the hub knows how it ended. The next one has its place before that.
    async fn carry_out(&self, asked: Asked, since: Instant, stop: Stop) {
        let Inner { parts: Parts { uploads, secrets, .. }, log, .. } = &*self.0;
        let (telling, sending) = Telling::of(&asked.run, since.into(), uploads.hub.clone(), secrets.clone(), log.clone());
        let going = async {
            let end = self.go(&asked, &stop, &telling).await.map_or_else(End::failed, |(outcome, left)| end(outcome, left));
            // Its words may be somebody's.
            let (kind, commit) = (end.error.as_ref().map_or_else(|| "none".to_owned(), |why| format!("{:?}", why.kind)), end.left.commit.as_deref().unwrap_or("none"));
            let context = end.context_tokens.map_or_else(|| "unknown".to_owned(), |tokens| tokens.to_string());
            log.info("run.end", &[("run", &asked.run), ("ok", &end.ok), ("error", &kind), ("ms", &since.elapsed().as_millis()), ("context", &context), ("commit", &commit)]);
            self.is_over(&asked.run);
            telling.tell(Told::End(Box::new(end)));
        };
        tokio::join!(going, sending);
    }

    async fn go(&self, asked: &Asked, stop: &Stop, telling: &Telling) -> Result<(Outcome, Left), RunError> {
        let Inner { parts: Parts { agents, repository, board, .. }, notes, .. } = &*self.0;
        let _place = self.place(asked, stop).await?;
        let agent = tokio::select! {
            biased;
            why = stop.told() => return Err(why),
            agent = agents.take(asked.agent, stop) => agent.map_err(refused)?,
        };
        let internet = if asked.is_builders() { None } else { Some(give_internet(asked, &agent, telling).map_err(refused)?) };
        self.0.log.info("run.start", &[("run", &asked.run), ("agent", &asked.agent), ("mode", &mode(asked)), ("model", &asked.model.as_deref().unwrap_or("its own"))]);
        if let Some(why) = agent.refuses().await {
            self.0.log.warn("run.refused", &[("run", &asked.run), ("reason", &why.text)]);
            return Err(refused(why));
        }
        self.clear(asked).await.map_err(refused)?;
        Ok(if asked.is_builders() {
            let building = repository.begin_to_build().await;
            let outcome = self.work(asked, &agent, internet, stop, telling).await;
            if asked.check.is_some() {
                repository.has_tried(building).await;
                return Ok((outcome, Left::default()));
            }
            let left = repository.is_built(building, &subject(&asked.prompt)).await;
            if left.commit.is_some() {
                // Before the hub hears that the run is over: a tile that the answer speaks of is there then.
                board.has_changed().await;
            }
            (outcome, Left { commit: left.commit, built: built(&left.changed), ..Left::default() })
        } else {
            repository.begin_to_assist(&asked.run.to_string()).await;
            telling.notes("run.check-begun");
            let outcome = self.work(asked, &agent, internet, stop, telling).await;
            let mut reverted = notes.close(Some(&asked.run)).await;
            let was = repository.has_assisted(&asked.run.to_string()).await;
            reverted.extend(was.files);
            let (stray, moved) = was.strays.unzip();
            (outcome, Left { put_back: PutBack { reverted: some(reverted), stray, moved: some(moved.unwrap_or_default()) }, ..Left::default() })
        })
    }

    /// Waits for the place of its kind, which an earlier run may still have.
    async fn place(&self, asked: &Asked, stop: &Stop) -> Result<impl Drop + use<'_>, RunError> {
        let place = if asked.is_builders() { &self.0.builder } else { &self.0.assistant };
        let not_free = || {
            self.0.log.warn("run.not-started", &[("run", &asked.run), ("reason", &"the earlier run did not end in time")]);
            RunError::new(ErrorKind::Crash, if asked.is_builders() { say!("run.earlier_not_stopped.builder") } else { say!("run.earlier_not_stopped.assistant") })
        };
        tokio::select! {
            biased;
            why = stop.told() => Err(if self.state().is_over { RunError::new(ErrorKind::Crash, say!("run.restarting")) } else { why }),
            place = timeout(PLACE, place.lock()) => place.map_err(|_| not_free()),
        }
    }

    /// Ends what is left of its user's from before, and opens its notes.
    async fn clear(&self, asked: &Asked) -> Result<(), Sentence> {
        let (users, log, hands) = (&self.0.parts.uploads.users, &self.0.log, hands(asked));
        match users.end_all(hands).await {
            Ok(0) => {}
            Ok(ended) => log.warn("run.leftovers-ended", &[("run", &asked.run), ("user", &hands.name()), ("processes", &ended)]),
            Err(refusal) => {
                log.error("run.leftovers-not-ended", &[("run", &asked.run), ("user", &hands.name()), ("error", &refusal)]);
                return Err(say!("run.processes_left", user = hands.name(), error = refusal.to_string()));
            }
        }
        let Some(notes) = &asked.notes else { return Ok(()) };
        if let Err(refusal) = self.0.notes.open_for(&asked.run, notes).await {
            log.error("run.memory-not-kept", &[("run", &asked.run), ("error", &refusal)]);
            // Some of them may be open.
            self.0.notes.close(Some(&asked.run)).await;
            return Err(say!("run.memory_not_kept", error = refusal.to_string()));
        }
        Ok(())
    }

    /// Has the agent do what it is asked for, and leaves nothing of it running.
    async fn work(&self, asked: &Asked, agent: &Use, internet: Option<(Level, Vec<Site>)>, stop: &Stop, telling: &Telling) -> Outcome {
        let Parts { uploads, callers, projects, .. } = &self.0.parts;
        let users = &uploads.users;
        let hands = hands(asked);
        // The builder has all of the internet.
        let opens_pages = internet.as_ref().is_none_or(|(level, _)| matches!(level, Level::Sites | Level::Open));
        let files = match asked.files.len() {
            0 => String::new(),
            several => {
                telling.tell(Told::does(if several == 1 { say!("activity.fetching_file") } else { say!("activity.fetching_files", n = several) }));
                uploads.bring(&asked.run, &asked.files, stop).await
            }
        };
        let passing = |kind: &str| users.are_apart().then(|| format!("{PASSING}/{kind}"));
        let env = self.env(asked, internet.as_ref(), passing(mode(asked)));
        // Its service has just answered, so the user is there.
        let user = users.number(hands).unwrap_or_default();
        // Nobody wrote what a check asks.
        let message = asked.check.as_ref().map_or_else(|| asked.prompt.clone(), |_| String::new());
        let run = callers::Run { id: asked.run.clone(), kind: asked.kind, token: asked.token.clone(), message, opens_pages };
        let going = callers.begin(run, user).await;
        let brief =
            if asked.is_builders() || asked.is_raw || agent.goes_on(asked.conversation.as_deref(), asked.is_new) { None } else { self.brief(asked, &env, stop, &going).await };
        let task = Task {
            run: asked.run.to_string(),
            conversation: asked.conversation.clone(),
            is_new: asked.is_new,
            prompt: prompt::of(asked, &files, brief.as_deref()),
            model: asked.model.clone(),
            served_model: asked.served_model.clone(),
            effort: asked.effort.clone(),
            hands,
            env,
            internet,
            commands: if asked.is_builders() { Vec::new() } else { projects.commands_path() },
            kept: if asked.is_builders() { &[] } else { &KEPT },
            hidden: passing(if asked.is_builders() { "assistant" } else { "builder" }),
            own_mcp: asked.own_mcp.clone(),
            check: asked.check.clone(),
        };
        let mut is_silent = true;
        let mut tell = |event| match event {
            Event::Starts(leader) => {
                telling.notes("run.spawned");
                going.has_started(leader);
            }
            Event::Prints => telling.notes("run.first-output"),
            Event::Says(text) => {
                if std::mem::take(&mut is_silent) {
                    telling.notes("run.first-text");
                }
                telling.tell(Told::Text { text });
            }
            Event::Does(what) => telling.tell(Told::does(what)),
        };
        telling.notes("run.prepared");
        let outcome = agent.run(&task, &mut tell).await;
        let ended = async {
            users.work_for(hands, None).await?;
            users.end_all(hands).await
        };
        match ended.await {
            Ok(ended) => {
                if ended > 0 {
                    self.0.log.warn("run.commands-ended", &[("run", &asked.run), ("user", &hands.name()), ("processes", &ended)]);
                }
                tidy::after_run(users, hands, asked.agent, mode(asked), &self.0.log).await;
            }
            Err(refusal) => self.0.log.error("run.commands-not-ended", &[("run", &asked.run), ("user", &hands.name()), ("error", &refusal)]),
        }
        uploads.allowance.was_written();
        outcome
    }

    /// What the workspace says of itself to an assistant that begins anew. Without it the agent asks for that itself.
    async fn brief(&self, asked: &Asked, env: &BTreeMap<String, String>, stop: &Stop, going: &Going) -> Option<String> {
        let Parts { uploads, repository, env: every, .. } = &self.0.parts;
        let mut env: BTreeMap<_, _> = every.iter().chain(env).map(|(name, value)| (name.clone(), value.clone())).collect();
        // It reaches the hub through the runner alone, as every command of a run does.
        env.remove("BOARD_HUB_URL");
        let brief = brief::of(&uploads.users, hands(asked), env, repository.folder(), |leader| going.has_started(leader));
        let brief = tokio::select! {
            biased;
            _ = stop.told() => return None,
            brief = brief => brief,
        };
        brief.inspect_err(|refusal| self.0.log.warn("run.not-briefed", &[("run", &asked.run), ("error", refusal)])).ok()
    }

    /// What a run and its commands find in their environment.
    fn env(&self, asked: &Asked, internet: Option<&(Level, Vec<Site>)>, passing: Option<String>) -> BTreeMap<String, String> {
        let Parts { repository, person, .. } = &self.0.parts;
        // The image's hook for a page that Claude Code opens goes by these. The builder has all of the internet.
        let (level, sites) = internet.map_or((Level::Open, String::new()), |(level, sites)| (*level, sites.iter().map(ToString::to_string).collect::<Vec<_>>().join(",")));
        let mut env = BTreeMap::from(
            [
                ("BOARD_RUN", asked.run.to_string()),
                ("BOARD_RUN_MODE", mode(asked).to_owned()),
                ("BOARD_TIME_ZONE", person.zone().name().to_owned()),
                ("BOARD_WEB_LEVEL", level.to_string()),
                ("BOARD_WEB_SITES", sites),
            ]
            .map(|(name, value)| (name.to_owned(), value)),
        );
        if let Some(notes) = &asked.notes {
            env.insert("BOARD_NOTES".to_owned(), repository.folder().join(folder_of(notes.own.as_deref())).display().to_string());
            if notes.only_looks {
                env.insert("BOARD_NOTES_LOOK".to_owned(), "1".to_owned());
            }
        }
        env.extend(passing.map(|folder| ("TMPDIR".to_owned(), folder)));
        env
    }
}

fn mode(asked: &Asked) -> &'static str {
    if asked.is_builders() { "builder" } else { "assistant" }
}

/// As whom the commands of a run go.
fn hands(asked: &Asked) -> User {
    if asked.is_builders() { User::Work } else { User::Quiet }
}

fn stopped() -> RunError {
    RunError::new(ErrorKind::Cancelled, say!("run.stopped"))
}

fn refused(why: Sentence) -> RunError {
    RunError::new(ErrorKind::Unavailable, why)
}

/// As much of the internet as the agent can give and the run may have. The hub hears of it before anything else.
fn give_internet(asked: &Asked, agent: &Use, telling: &Telling) -> Result<(Level, Vec<Site>), Sentence> {
    let (level, sites) = &asked.internet;
    let (given, note) = agent.internet(*level)?;
    let (note, note_said) = note.map(|Sentence { text, said }| (text, said)).unzip();
    telling.tell(Told::Start { internet: telling::Internet { asked: *level, given, note }, note_said: note_said.flatten() });
    Ok((given, if given == Level::Sites { sites.clone() } else { Vec::new() }))
}

/// The commit message for what a message had the builder do: its first line.
fn subject(prompt: &str) -> String {
    let line = prompt.lines().map(trim).find(|line| !line.is_empty()).unwrap_or("Chat message");
    first_units(line, SUBJECT_MAX).trim_end().to_owned()
}

fn end(Outcome { answer, said, model, context, is_effort_ignored, model_as, .. }: Outcome, left: Left) -> End {
    let (text, error) = match answer {
        Ok(answer) => (answer, None),
        Err(why) => (said, Some(why)),
    };
    End { ok: error.is_none(), text, error, left, model, context_tokens: context, is_effort_ignored, model_as }
}

/// Of the paths that the builder's commits changed, whose they are.
fn built(changed: &[String]) -> Built {
    let below = |top: &str| {
        let names = changed.iter().filter_map(|path| path.strip_prefix(top)?.split_once('/')).filter_map(|(name, _)| TileName::try_from(name).ok());
        named(names)
    };
    let files = || changed.iter().filter_map(|path| snapshot::Path::read(path));
    let playbooks = files().filter_map(|path| if let snapshot::Path::Playbook(tile) = path { Some(tile) } else { None });
    let looks = files().filter_map(|path| if let snapshot::Path::Look(name) = path { Some(name) } else { None });
    Built { widgets: below("widgets/"), offers: below("offers/"), updates: below("updates/"), playbooks: named(playbooks), looks: named(looks) }
}

fn named(names: impl Iterator<Item = TileName>) -> Vec<String> {
    names.map(|name| name.to_string()).collect::<BTreeSet<_>>().into_iter().take(NAMED).collect()
}

/// As many paths as the hub takes.
fn some(paths: Vec<String>) -> Vec<String> {
    paths.into_iter().filter(|path| code_points(path) <= PATH_MAX).take(NAMED).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_commit_has_the_first_line_of_the_message() {
        assert_eq!(subject("\n  Make a clock \nand more"), "Make a clock");
        assert_eq!(subject(" \n"), "Chat message");
        assert_eq!(subject(&format!("{} b", "a".repeat(71))), "a".repeat(71));
    }

    #[test]
    fn the_hub_hears_whose_files_were_changed() {
        let changed = [
            "board.json",
            "widgets/clock/index.html",
            "widgets/clock/widget.json",
            "widgets/a.txt",
            "widgets/No/x",
            "offers/plants/refresh.py",
            "updates/clock/open.md",
            "playbooks/plants.md",
            "playbooks/x/y.md",
            "looks/cookbook.json",
            "looks/x.txt",
            "looks/x/y.json",
        ];
        let Built { widgets, offers, updates, playbooks, looks } = built(&changed.map(str::to_owned));
        assert_eq!([widgets, offers, updates, playbooks, looks], [["clock"], ["plants"], ["clock"], ["plants"], ["cookbook"]]);
    }
}

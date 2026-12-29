//! Keeps what nobody needs any more from piling up in the workspace.
//!
//! What a run's commands and its agent left in the folders for temporary files goes as soon as the run is over. Once a day,
//! while no run goes, a round removes the rest: what the agents wrote down of conversations that are over, the Python
//! environments of tiles that are gone, and what was put aside or fetched once and not touched for long.
//!
//! What a person brought or keeps is no part of it: the files at `/files`, the notes and the board with its history.

use std::collections::{BTreeMap, BTreeSet};
use std::convert::Infallible;
use std::io;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tilee_clock::{Clock, Time};
use tilee_log::Log;
use tilee_rules::agents::Agent;
use tilee_workspace::refusal::Refusal;
use tilee_workspace::request::Failure;
use tilee_workspace::tidy::{self, Request, Sweep, Swept};

use crate::agents::Agents;
use crate::hub::Hub;
use crate::own_file::{OwnFile, VersionOne};
use crate::repo::{Files, Repository};
use crate::runs::{PASSING, Runs, name_in_the_hub};
use crate::users::{Command, User, Users};

const HELPER: &str = "/opt/board/runner/exec/board-tidy";
const FILE: &str = "tidy.json";
/// A run that comes meanwhile waits for one sweep, and for no longer than its place may take to be free.
const WITHIN: Duration = Duration::from_secs(20);

const DAY: Duration = Duration::from_secs(24 * 60 * 60);
/// What nobody has written for so long is old.
pub const OLD: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// The environment of a tile that is gone stays for as long as the hub keeps the tile's data: the tile may come back.
const ENVIRONMENT: Duration = Duration::from_secs(7 * 24 * 60 * 60);
/// Whoever opens the board is waiting for it when the workspace has just started.
const SOON: Duration = Duration::from_secs(20);
/// A run was going.
const AGAIN: Duration = Duration::from_secs(10 * 60);

/// The folders where everybody may write, beside those of the runs.
const FOR_EVERYBODY: [&str; 3] = ["/tmp", "/var/tmp", "/dev/shm"];
const EVERYTHING: [&str; 2] = ["*", ".*"];
/// The modes of the runs, whose folders are named by them: those whose commands run as `work`, and as `quiet`.
const MODES: [&str; 2] = ["builder", "assistant"];
/// What the tools that fetch packages keep to fetch it no second time.
const FETCHED: [&str; 2] = [".cache/*", ".npm/*"];
const STRAYS: &str = ".board/stray-*";
const ENVIRONMENTS: &str = ".board/venvs";
const TILES: &str = "widgets";

fn all_of(folder: impl Into<String>, unwritten_for: Duration) -> Sweep {
    some_of(folder, &EVERYTHING, unwritten_for)
}

fn some_of(folder: impl Into<String>, paths: &[&str], unwritten_for: Duration) -> Sweep {
    Sweep { folder: folder.into(), paths: paths.iter().map(|&path| path.to_owned()).collect(), unwritten_for: Some(unwritten_for.as_secs()), ..Sweep::default() }
}

/// Has the image's program remove what a user has left, as that user.
pub async fn sweep(users: &Users, user: User, sweeps: Vec<Sweep>) -> Result<Swept, Failure> {
    let request = Request { sweeps };
    if !users.are_apart() {
        let swept = tokio::task::spawn_blocking(move || tidy::answer(request)).await;
        return swept.map_err(|error| Refusal::new("failed", error.to_string())).flatten().map_err(Failure::from);
    }
    let env = BTreeMap::from([("PATH".into(), "/usr/bin:/bin".into()), ("LANG".into(), "C.UTF-8".into())]);
    users.ask_helper(user, Command { program: HELPER.into(), args: Vec::new(), env, folder: "/".into() }, &request, WITHIN).await
}

/// Empties the folders for temporary files once a run is over: of its commands, and of its agent. The agent may be in a run
/// of the other kind just now, and has only what is in the folder of this one removed.
pub async fn after_run(users: &Users, hands: User, agent: Agent, mode: &str, log: &Log) {
    if !users.are_apart() {
        return;
    }
    let its = || all_of(format!("{PASSING}/{mode}"), Duration::ZERO);
    let of_commands = [its()].into_iter().chain(FOR_EVERYBODY.map(|folder| all_of(folder, Duration::ZERO))).collect();
    let agent = User::Agent(agent);
    let swept = tokio::join!(sweep(users, agent, vec![its()]), sweep(users, hands, of_commands));
    for (user, swept) in [(agent, swept.0), (hands, swept.1)] {
        Done::default().add(user, swept, log);
    }
}

pub struct Parts {
    pub agents: Agents,
    pub runs: Runs,
    pub repository: Arc<Repository>,
    pub users: Users,
    pub hub: Hub,
    pub log: Log,
}

pub struct Tidy {
    parts: Parts,
    file: OwnFile<Kept>,
    kept: Kept,
    clock: Clock,
}

/// What the runner keeps of the rounds, so that a workspace that sleeps and wakes has no more of them than another one.
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Kept {
    version: VersionOne,
    last_round: Option<Time>,
    /// Since when an environment is without its tile.
    without_tile: BTreeMap<String, Time>,
}

/// What a round has removed.
#[derive(Default)]
struct Done {
    removed: usize,
    left: usize,
}

impl Done {
    fn add(&mut self, user: User, swept: Result<Swept, Failure>, log: &Log) {
        match swept {
            Ok(Swept { removed, left, why }) => {
                self.removed += removed;
                self.left += left;
                if left > 0 {
                    log.warn("tidy.left", &[("user", &user.name()), ("entries", &left), ("why", &why.join("; "))]);
                }
            }
            Err(Failure { message, .. }) => log.warn("tidy.failed", &[("user", &user.name()), ("error", &message)]),
        }
    }
}

impl Tidy {
    /// `work` is the folder where the runner writes down its own work.
    pub fn open(parts: Parts, work: &Path) -> io::Result<Self> {
        let (file, kept) = OwnFile::open(work.join(FILE), &parts.log)?;
        Ok(Self { parts, file, kept: kept.ok().flatten().unwrap_or_default(), clock: Clock::new() })
    }

    /// Goes its rounds for as long as this is held. Where everybody is the same user, the homes and the folders are somebody's
    /// own, and nothing in them is removed.
    pub async fn keep(mut self) -> Infallible {
        if !self.parts.users.are_apart() {
            return std::future::pending().await;
        }
        let mut pause = SOON;
        loop {
            tokio::time::sleep(pause).await;
            pause = match until_next(self.kept.last_round, self.clock.now()) {
                Some(wait) => wait,
                None if self.round().await => DAY,
                None => AGAIN,
            };
        }
    }

    /// False when it could not be gone to its end, as a run came in between.
    async fn round(&mut self) -> bool {
        let begun = Instant::now();
        let mut done = Done::default();
        if !self.sweep_all(&mut done).await {
            return false;
        }
        let now = self.clock.now();
        remove_environments(&self.parts.repository.files(), &mut self.kept.without_tile, now, &mut done, &self.parts.log).await;
        self.kept.last_round = Some(now);
        if let Err(error) = self.file.write(&self.kept) {
            self.parts.log.warn("tidy.not-kept", &[("error", &error)]);
        }
        self.parts.log.info("tidy.done", &[("removed", &done.removed), ("left", &done.left), ("ms", &begun.elapsed().as_millis())]);
        true
    }

    /// Everything that a sweep takes. No run goes during any of them, but one may begin between two.
    async fn sweep_all(&self, done: &mut Done) -> bool {
        let Parts { agents, runs, repository, users, hub, log } = &self.parts;
        let over = conversations_over(agents, hub, log).await;
        for agent in Agent::ALL {
            // A sign-in may have something there as well.
            let Some(_paused) = runs.pause().filter(|_| agents.is_busy().is_none()) else { return false };
            done.add(User::Agent(agent), agents.remove_records(agent, &over).await, log);
            if users.are_apart() {
                done.add(User::Agent(agent), sweep(users, User::Agent(agent), of_an_agent()).await, log);
            }
        }
        agents.are_over(&over);
        for (user, mode) in [User::Work, User::Quiet].into_iter().zip(MODES).filter(|_| users.are_apart()) {
            let Some(_paused) = runs.pause() else { return false };
            done.add(user, sweep(users, user, of_commands(mode, &users.home(user, Path::new("/")).display().to_string())).await, log);
        }
        let strays = some_of(repository.folder().display().to_string(), &[STRAYS], OLD);
        done.add(User::Work, sweep(users, User::Work, vec![strays]).await, log);
        true
    }
}

/// How long it is until the next round; none when that is due. A clock that was set back puts it off for no longer than a day.
fn until_next(last: Option<Time>, now: Time) -> Option<Duration> {
    let since = Duration::from_millis(now.0.saturating_sub(last?.0).max(0).unsigned_abs());
    DAY.checked_sub(since).filter(|wait| !wait.is_zero())
}

/// The conversations that an agent has a session of, and that the hub knows no more: the chat was deleted, or begun anew.
/// While the hub does not say it, none is.
async fn conversations_over(agents: &Agents, hub: &Hub, log: &Log) -> Vec<String> {
    #[derive(Deserialize)]
    struct Going {
        conversations: BTreeSet<String>,
    }
    // The hub knows of each before its agent does, so it is asked last.
    let known = agents.conversations();
    if known.is_empty() {
        return known;
    }
    match hub.get::<Going>("/api/workspace/conversations").await {
        Ok(Going { conversations }) => known.into_iter().filter(|conversation| !conversations.contains(name_in_the_hub(conversation))).collect(),
        Err(failure) => {
            log.warn("tidy.conversations-unknown", &[("error", &failure)]);
            Vec::new()
        }
    }
}

/// Removes the Python environments of the tiles that are gone for long enough. `without_tile` says since when each is there
/// without its tile.
async fn remove_environments(files: &Files, without_tile: &mut BTreeMap<String, Time>, now: Time, done: &mut Done, log: &Log) {
    // Without a list of the tiles, every one of them would look like gone.
    let (Ok(environments), Ok(tiles)) = (files.list(ENVIRONMENTS).await, files.list(TILES).await) else { return };
    let before = std::mem::take(without_tile);
    for name in environments.into_iter().map(|entry| entry.name).filter(|name| tiles.iter().all(|tile| tile.name != *name)) {
        let since = before.get(&name).copied().unwrap_or(now);
        if since + ENVIRONMENT > now {
            without_tile.insert(name, since);
            continue;
        }
        match files.remove(&format!("{ENVIRONMENTS}/{name}")).await {
            Ok(()) => {
                done.removed += 1;
                log.info("tidy.environment-removed", &[("widget", &name)]);
            }
            Err(refusal) => {
                done.left += 1;
                log.warn("tidy.environment-not-removed", &[("widget", &name), ("error", &refusal)]);
                without_tile.insert(name, since);
            }
        }
    }
}

/// What an agent may have left of a run that nobody saw the end of. Its commands of the runner's, which say how it is, may
/// go at any time and have something in the folders for everybody just now.
fn of_an_agent() -> Vec<Sweep> {
    MODES.iter().map(|mode| all_of(format!("{PASSING}/{mode}"), Duration::ZERO)).chain(FOR_EVERYBODY.map(|folder| all_of(folder, DAY))).collect()
}

/// The same of the commands of the runs of a mode, with what they fetched.
fn of_commands(mode: &str, home: &str) -> Vec<Sweep> {
    let passing = [all_of(format!("{PASSING}/{mode}"), Duration::ZERO)].into_iter();
    passing.chain(FOR_EVERYBODY.map(|folder| all_of(folder, Duration::ZERO))).chain([some_of(home, &FETCHED, OLD)]).collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tilee_stand_ins::Reply;

    use super::*;
    use crate::agents::{Programs, Starts};
    use crate::hub::tests::hub;
    use crate::repo::tests::Workspace;
    use crate::reports::Reports;

    fn at(day: i64) -> Time {
        Time(day * 24 * 60 * 60 * 1000)
    }

    #[test]
    fn a_round_is_due_a_day_after_the_last_one() {
        assert_eq!(until_next(None, at(5)), None);
        assert_eq!(until_next(Some(at(5)), at(5) + Duration::from_secs(60 * 60)), Some(Duration::from_secs(23 * 60 * 60)));
        assert_eq!([until_next(Some(at(5)), at(6)), until_next(Some(at(5)), at(60))], [None, None]);
        assert_eq!(until_next(Some(at(5)), at(2)), Some(DAY), "the clock was set back");
    }

    #[tokio::test]
    async fn the_environment_of_a_tile_goes_a_week_after_the_tile() {
        let workspace = Workspace::new();
        let (files, log) = (workspace.repository.files(), Log::new(Box::new(drop)));
        let (mut without_tile, mut done) = (BTreeMap::new(), Done::default());
        for name in ["todo", "clock", "back"] {
            workspace.write(&format!(".board/venvs/{name}/bin/python"), "");
        }
        remove_environments(&files, &mut without_tile, at(1), &mut done, &log).await;
        assert!(without_tile.is_empty(), "nobody knows which tiles there are");

        workspace.write("widgets/todo/index.html", "");
        let there = |name: &str| workspace.path(&format!(".board/venvs/{name}")).exists();
        remove_environments(&files, &mut without_tile, at(1), &mut done, &log).await;
        assert_eq!(without_tile, BTreeMap::from([("back".to_owned(), at(1)), ("clock".to_owned(), at(1))]));
        workspace.write("widgets/back/index.html", "");
        remove_environments(&files, &mut without_tile, at(7), &mut done, &log).await;
        assert_eq!((without_tile.len(), done.removed, there("clock")), (1, 0, true));
        remove_environments(&files, &mut without_tile, at(8), &mut done, &log).await;
        assert_eq!((without_tile.len(), done.removed), (0, 1));
        assert_eq!(["todo", "clock", "back"].map(there), [true, false, true]);
    }

    /// Agents whose homes are this folder, with a session of ChatGPT for each of these conversations.
    fn agents(workspace: &Workspace, home: &Path, hub: &Hub, sessions: &[(&str, &str)]) -> Agents {
        let conversations: BTreeMap<_, _> = sessions.iter().map(|(conversation, session)| (conversation, json!({ "agents": { "codex": session } }))).collect();
        std::fs::create_dir_all(home.join(".board-runner")).unwrap();
        std::fs::write(home.join(".board-runner/sessions.json"), json!({ "version": 1, "conversations": conversations }).to_string()).unwrap();
        let log = Log::new(Box::new(drop));
        Agents::open(
            Starts { users: Users::together(), env: BTreeMap::new() },
            home.to_owned(),
            Arc::clone(&workspace.repository),
            Programs::none(home),
            hub.clone(),
            Reports::new(log.clone()),
            log,
        )
        .unwrap()
    }

    #[tokio::test]
    async fn the_records_of_a_chat_go_with_it_and_those_of_none_when_they_are_old() {
        let [goes_on, over] = ["01a2aeb1-55e1-7640-b17a-deba68af77f1", "01a2aeb1-55e1-7640-b17a-000000000002"];
        let (home, workspace) = (tempfile::tempdir().unwrap(), Workspace::new());
        let day = home.path().join(".codex/sessions/2026/11/02");
        std::fs::create_dir_all(&day).unwrap();
        let record = |name: &str| day.join(format!("rollout-2026-11-02T08-00-00-{name}.jsonl"));
        let long_ago = std::time::SystemTime::now() - 2 * OLD;
        for (name, is_old) in [(goes_on, true), (over, false), ("of-a-routine-long-ago", true), ("of-a-routine-just-now", false)] {
            let file = std::fs::File::create(record(name)).unwrap();
            if is_old {
                file.set_modified(long_ago).unwrap();
            }
        }
        std::fs::write(home.path().join(".codex/auth.json"), "login").unwrap();
        std::fs::File::open(home.path().join(".codex/auth.json")).unwrap().set_modified(long_ago).unwrap();

        let (_web, hub) = hub(async |asked| match &*asked.path {
            "/api/workspace/conversations" => Reply::ok(json!({ "conversations": ["cv_1", "cv_new"] }).to_string()),
            _ => Reply::status(404),
        })
        .await;
        let agents = agents(&workspace, home.path(), &hub, &[("assistant:cv_1", goes_on), ("assistant:cv_2", over), ("cv_2", "of-a-builder"), ("cv_new", "of-a-new-one")]);
        let ended = conversations_over(&agents, &hub, &Log::new(Box::new(drop))).await;
        assert_eq!(ended, ["assistant:cv_2", "cv_2"], "the builder and the assistant have a session each in a conversation");
        assert_eq!(agents.remove_records(Agent::Codex, &ended).await.unwrap(), Swept { removed: 2, ..Swept::default() });
        let there = [goes_on, over, "of-a-routine-long-ago", "of-a-routine-just-now"].map(|name| record(name).exists());
        assert_eq!((there, home.path().join(".codex/auth.json").exists()), ([true, false, false, true], true));
        agents.are_over(&ended);
        assert_eq!(agents.conversations(), ["assistant:cv_1", "cv_new"]);
    }

    #[tokio::test]
    async fn while_the_hub_is_away_no_chat_is_over() {
        let (home, workspace) = (tempfile::tempdir().unwrap(), Workspace::new());
        let (_web, hub) = hub(async |_| Reply::status(503)).await;
        let agents = agents(&workspace, home.path(), &hub, &[("cv_1", "01a2aeb1-55e1-7640-b17a-deba68af77f1")]);
        assert!(conversations_over(&agents, &hub, &Log::new(Box::new(drop))).await.is_empty());
    }
}

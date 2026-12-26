//! The commands of a project that an assistant calls.
//!
//! Each is a small script in a folder of the runner's own, which is on the search path of the assistant's commands. It
//! runs nothing of the project's: it asks the runner, by the socket of `bin/board`, to run the project's program as a user
//! of its own, who has no network, no secret and no socket, and reads the project's tables alone.

use std::collections::BTreeMap;
use std::fs::{self, Permissions};
use std::io;
use std::os::unix::fs::PermissionsExt as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tilee_rules::text::first;
use tilee_workspace::fenced::{Ended, Request};
use tilee_workspace::projects::Kind;
use tokio::sync::{Mutex, Semaphore};

use super::place::SEARCH_PATH;
use super::slots::Held;
use crate::users::{Command, Slot, User, Users};
use tilee_rules::projects::agreed::Project;

const FOLDERS: &str = "/var/lib/board/project-commands";
const HELPER: &str = "/opt/board/runner/exec/board-command";
/// What stands in the folder for a command.
const SCRIPT: &str = include_str!("command.js");
/// So long a command may run, in seconds, and so much longer its helper may take to end what is left of it.
const LIMIT: u64 = 60;
const GRACE: Duration = Duration::from_secs(20);
/// So many calls of a project's commands are taken at once, of which one runs.
const CALLS: usize = 8;

/// A program of the image or of the environment, whatever comes behind its name, is never a project's command.
const NOT_ITS_OWN: [&str; 20] =
    ["python", "pip", "node", "nodejs", "npm", "npx", "yarn", "pnpm", "corepack", "git", "board", "sh", "bash", "dash", "zsh", "env", "sudo", "su", "activate", "deactivate"];
const OF_THE_IMAGE: [&str; 6] = ["/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"];

/// Which of a project's own commands an assistant may call, and why not the others, for whoever builds.
pub fn callable(commands: Vec<String>, kind: Kind) -> (Vec<String>, Vec<String>) {
    let (mut taken, mut refused) = (Vec::new(), Vec::new());
    for name in commands {
        match problem(&name) {
            Some(why) => refused.push(format!("{} ({why})", first(&name, 64))),
            None if kind != Kind::Python => refused.push(format!("{name} (not a program of a Python environment: only those run for the assistant)")),
            None if taken.contains(&name) => {}
            None => taken.push(name),
        }
    }
    (taken, refused)
}

fn problem(name: &str) -> Option<&'static str> {
    let is_plain = name.len() <= 64 && name.starts_with(|c: char| c.is_ascii_alphanumeric()) && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
    if !is_plain {
        return Some("not a name for a command");
    }
    let lower = name.to_ascii_lowercase();
    let is_another = |other: &str| lower.strip_prefix(other).is_some_and(|rest| rest.is_empty() || rest.starts_with(|c: char| c.is_ascii_digit() || "._-".contains(c)));
    if NOT_ITS_OWN.iter().any(|other| is_another(other)) {
        return Some("a program of the image or of the environment has that name");
    }
    OF_THE_IMAGE.iter().any(|folder| Path::new(folder).join(name).exists()).then_some("the image has a program of that name")
}

/// The folder of the commands of a room's project.
pub fn folder(slot: Slot) -> PathBuf {
    Path::new(FOLDERS).join(User::Project(slot).name())
}

/// Has the folder hold the scripts of these commands, and nothing else.
pub fn write(folder: &Path, project: &str, commands: &[String]) -> io::Result<()> {
    let _ = fs::remove_dir_all(folder);
    if commands.is_empty() {
        return Ok(());
    }
    fs::create_dir_all(folder)?;
    fs::set_permissions(folder, Permissions::from_mode(0o755))?;
    for command in commands {
        let file = folder.join(command);
        fs::write(&file, SCRIPT.replace("{project}", project).replace("{command}", command))?;
        fs::set_permissions(&file, Permissions::from_mode(0o755))?;
    }
    Ok(())
}

/// What a command did, as its script reads it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ran {
    exit: Option<i32>,
    signal: Option<String>,
    timed_out: bool,
    stdout: String,
    cut: bool,
    stderr: String,
    limit: u64,
}

impl Ran {
    /// How it ended, for the log.
    pub fn how(&self) -> String {
        match (&self.signal, self.exit) {
            _ if self.timed_out => "out of time".to_owned(),
            (Some(signal), _) => signal.clone(),
            (None, exit) => exit.unwrap_or(-1).to_string(),
        }
    }
}

/// Why a command did not run: a word for its script, and a sentence.
#[derive(Debug)]
pub struct NotRun {
    pub code: &'static str,
    pub message: String,
}

pub fn not_run(code: &'static str, message: impl Into<String>) -> NotRun {
    NotRun { code, message: message.into() }
}

/// Who runs the commands of one room. A copy of it is the same one.
#[derive(Clone)]
pub struct Runs(Arc<Inner>);

struct Inner {
    calls: Semaphore,
    /// The helper ends every process of its user, so one command runs at a time.
    turn: Mutex<()>,
}

impl Runs {
    pub fn new() -> Self {
        Self(Arc::new(Inner { calls: Semaphore::new(CALLS), turn: Mutex::default() }))
    }

    /// Runs a command that the project has, once those before it are through.
    pub async fn run(&self, users: &Users, env: BTreeMap<String, String>, (project, held): (&Project, &Held), (command, args): (&str, Vec<String>)) -> Result<Ran, NotRun> {
        if !held.commands.iter().any(|has| has == command) {
            return Err(not_run("no_command", format!("{} is not a command of the project {}", first(command, 64), project.name)));
        }
        Request::check(&args).map_err(|refusal| not_run("bad_arguments", refusal.message))?;
        let Ok(_call) = self.0.calls.try_acquire() else {
            return Err(not_run("busy", format!("{CALLS} calls of {}'s commands wait already; run it again when they are done", project.name)));
        };
        let _turn = self.0.turn.lock().await;
        let user = User::Command(held.slot);
        let request = Request { program: command.to_owned(), args, env, limit: LIMIT };
        let helper = Command { program: HELPER.to_owned(), args: Vec::new(), env: BTreeMap::from([("PATH".to_owned(), SEARCH_PATH.to_owned())]), folder: "/".into() };
        let ended = users.ask_helper::<Ended>(user, helper, &request, Duration::from_secs(LIMIT) + GRACE).await;
        // A session of the database may go on without its program.
        let _ = users.end_all(user).await;
        let Ended { exit, signal, timed_out, stdout, cut, stderr_tail, .. } =
            ended.map_err(|failure| not_run("not_run", format!("{command} could not be run: {}", first(&failure.message, 300))))?;
        Ok(Ran { exit, signal, timed_out, stdout, cut, stderr: stderr_tail, limit: LIMIT })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_has_a_name_that_nothing_else_has() {
        let names = ["coach", "coach-sync", "python", "Python3.12", "pip-audit", "git", "gitea", "env", "environ", "ls", "../x", "-x", "a b", "", "coach"].map(str::to_owned);
        let (taken, refused) = callable(names.to_vec(), Kind::Python);
        assert_eq!(taken, ["coach", "coach-sync", "gitea", "environ"]);
        assert_eq!(refused.len(), 10, "{refused:?}");
        assert!(refused.contains(&"ls (the image has a program of that name)".to_owned()) && refused.contains(&"../x (not a name for a command)".to_owned()));
        let (taken, refused) = callable(vec!["plan".to_owned()], Kind::Node);
        assert_eq!((taken.len(), &*refused[0]), (0, "plan (not a program of a Python environment: only those run for the assistant)"));
    }

    #[test]
    fn its_folder_holds_a_script_for_each_and_nothing_else() {
        let place = tempfile::tempdir().unwrap();
        let folder = place.path().join("project1");
        write(&folder, "coach", &["coach".to_owned(), "coach-sync".to_owned()]).unwrap();
        write(&folder, "coach", &["coach-sync".to_owned()]).unwrap();
        let names: Vec<_> = fs::read_dir(&folder).unwrap().map(|entry| entry.unwrap().file_name()).collect();
        assert_eq!(names, ["coach-sync"]);
        let script = fs::read_to_string(folder.join("coach-sync")).unwrap();
        assert!(script.starts_with("#!/usr/bin/env node\n// The command coach-sync of the project coach, written by the runner."));
        assert!(script.contains("\nconst PROJECT = \"coach\";\nconst COMMAND = \"coach-sync\";\n") && !script.contains("{project}"));
        write(&folder, "coach", &[]).unwrap();
        assert!(!folder.exists());
    }
}

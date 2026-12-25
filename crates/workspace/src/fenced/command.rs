//! `board-command`: one command of a project, for an assistant that the person lets use it.
//!
//! It runs as the slot's `projcmd<n>`, who reaches the database only as the login role of that name, which is bound
//! to the project's schema (`docker/postgres/board.sql`). Which command may run is the runner's to decide.

use std::collections::BTreeMap;
use std::process::ExitCode;

use serde::{Deserialize, Serialize};

use super::{Ended, Fenced, PROCESSES, check_seconds, my_name, own_folder, shown};
use crate::folder::Folder;
use crate::ids::Account;
use crate::refusal::{Refusal, Result};
use crate::request::answer;
use crate::volumes::PROJECTS;

const RUNS: &str = "/var/lib/board/project-runs";
const REQUEST: u64 = 256 * 1024;
const PRINTED: usize = 256 * 1024;
const ARGS: usize = 40;
const ARG_BYTES: usize = 1024;
const ARGS_BYTES: usize = 16 * 1024;

/// A command of a project's to run.
#[derive(Debug, Serialize, Deserialize)]
pub struct Request {
    /// By its name in the project's environment.
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    /// In seconds.
    #[serde(rename = "timeout_s")]
    pub limit: u64,
}

impl Request {
    /// Whether these are arguments of a command, or why not, in words for whoever gave them.
    pub fn check(args: &[String]) -> Result<()> {
        let is_one = |arg: &String| !arg.contains('\0') && arg.len() <= ARG_BYTES;
        if args.len() <= ARGS && args.iter().all(is_one) && args.iter().map(String::len).sum::<usize>() <= ARGS_BYTES {
            return Ok(());
        }
        let most = format!("at most {ARGS} arguments of at most {ARG_BYTES} bytes each, {} KB together", ARGS_BYTES / 1024);
        Err(Refusal::new("bad_arguments", format!("a project's command takes {most}")))
    }
}

pub(crate) fn command() -> ExitCode {
    answer(REQUEST, run)
}

fn run(request: Request) -> Result<Ended> {
    let Request { program, args, mut env, limit: seconds } = request;
    let bad = |message: String| Err(Refusal::new("bad_request", message));
    if !is_a_name(&program) {
        return bad("\"program\" is the name of a program of the environment".to_owned());
    }
    Request::check(&args)?;
    if let Some((name, _)) = env.iter().find(|(name, value)| !may_be_set(name) || value.contains('\0')) {
        return bad(format!("{name:?} is not given to a command"));
    }
    check_seconds(seconds)?;

    let me = my_name()?;
    let Some(slot) = me.strip_prefix("projcmd") else {
        return Err(Refusal::new("wrong_user", "runs as projcmd1 to projcmd4 only, started by its service"));
    };
    let project = Account::of(&format!("project{slot}"))?;
    let mut path = format!("{PROJECTS}/{}", project.name);
    let mut folder = own_folder(Folder::open(&path), &path, project.uid)?;
    for inner in ["env", "bin"] {
        path = format!("{path}/{inner}");
        folder = own_folder(folder.enter(inner), &path, project.uid)?;
    }
    if !folder.look(&program)?.is_some_and(|entry| entry.is_file() && entry.uid() == project.uid) {
        return Err(Refusal::new("no_program", format!("the environment has no program {program}")));
    }
    let python = format!("{path}/python");
    let run = format!("{RUNS}/{me}");
    env.extend([("HOME", &run), ("TMPDIR", &run), ("USER", &me), ("LOGNAME", &me)].map(|(name, value)| (name.to_owned(), value.clone())));
    let argv = [python, "-I".to_owned(), "-B".to_owned(), format!("{path}/{program}")].into_iter().chain(args).collect();
    let ended = Fenced { argv, env, folder: &run, seconds, processes: PROCESSES, reaches: None }.run(None, PRINTED);
    let ended = ended.map_err(|refusal| Refusal::new("not_started", format!("{program} could not be started ({}: {refusal})", refusal.code)))?;
    Ok(Ended { stdout: shown(&ended.stdout), ..ended })
}

fn is_a_name(program: &str) -> bool {
    program.len() <= 64 && program.starts_with(|c: char| c.is_ascii_alphanumeric()) && program.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

/// Whether a command gets this of its environment: a plain name, and none that changes which code runs.
fn may_be_set(name: &str) -> bool {
    let is_plain = !name.is_empty() && !name.starts_with(|c: char| c.is_ascii_digit()) && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    is_plain && !["LD_", "MALLOC_"].iter().any(|start| name.starts_with(start)) && !["GCONV_PATH", "LOCPATH"].contains(&name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_is_a_plain_name_and_gets_nothing_that_changes_which_code_runs() {
        assert!(["sync", "a.b-c_1", "7z"].into_iter().all(is_a_name));
        assert!(["", ".x", "-x", "a/b", "ä", &"a".repeat(65)].into_iter().all(|name| !is_a_name(name)));
        assert!(["DATABASE_URL", "_x", "LDAP_HOST"].into_iter().all(may_be_set));
        assert!(["", "1A", "A-B", "LD_PRELOAD", "LD_LIBRARY_PATH", "MALLOC_CHECK_", "LOCPATH", "GCONV_PATH"].into_iter().all(|name| !may_be_set(name)));
    }
}

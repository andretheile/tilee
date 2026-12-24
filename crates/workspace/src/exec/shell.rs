//! The shell of an agent's CLI, which runs nothing itself.
//!
//! It is there as bash, sh and zsh, first on the CLI's search path, and hands every command over: in a builder
//! run to the service of `work`, in an assistant's to that of `quiet`. So no command runs as the CLI's user,
//! who can read the CLI's login. Codex starts no shell, but an environment in which all its tools act; its
//! [`bridge`] hands that over in the same way.

use std::ffi::{OsStr, OsString};
use std::fs;
use std::os::fd::OwnedFd;
use std::os::unix::fs::{FileTypeExt as _, MetadataExt as _};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt as _;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::time::{Duration, Instant};

use nix::unistd::{Uid, User};
use rustix::net::sockopt::socket_peercred;

use super::client::{Outcome, end_as, own_files, stand_in};
use super::environment::{Environment, SHELLS, of_command};
use super::service::ENVIRONMENT;
use super::{MAX_FILES, Program, Reason};
use crate::agents::{self, Cli};
use crate::refusal::{Refusal, Result};
use crate::wire::{Bytes, borrowed};

/// Something is not as it has to be, and the command did not run.
const NOT_RUN: u8 = 126;

/// The kind of the run that this process belongs to, by the user who runs its commands.
fn commands_run_as() -> Option<&'static str> {
    match std::env::var("BOARD_RUN_MODE").ok()?.as_str() {
        "builder" => Some("work"),
        "assistant" => Some("quiet"),
        _ => None,
    }
}

/// The user this runs as, by name.
fn user() -> String {
    let uid = Uid::current();
    User::from_uid(uid).ok().flatten().map_or_else(|| uid.to_string(), |user| user.name)
}

/// The environment for a command. A name that is no UTF-8 is left out.
fn environment(shells: Option<&Path>) -> Environment {
    let homes: Vec<PathBuf> = agents::CLIS.iter().filter_map(|cli| Some(User::from_name(cli.user).ok()??.dir)).collect();
    of_command(std::env::vars_os().filter_map(|(name, value)| Some((name.into_string().ok()?, value.into()))).collect(), shells, &homes)
}

fn folder() -> Bytes {
    std::env::current_dir().unwrap_or_else(|_| "/".into()).into()
}

/// `called` is the name or path this was started by: `bash`, `/opt/board/shim/sh`.
pub(crate) fn shell(called: &OsStr, args: &[OsString]) -> ExitCode {
    let called = Path::new(called);
    let real = match called.file_name().and_then(OsStr::to_str).map(|name| name.trim_start_matches('-')) {
        Some("sh") => "/bin/sh",
        Some("zsh") if Path::new("/bin/zsh").exists() => "/bin/zsh",
        _ => "/bin/bash",
    };
    if args.first().is_some_and(|first| first == "--version") {
        let version = fs::read_to_string(Path::new(SHELLS).join("VERSION")).unwrap_or_default();
        let version = version.lines().next().map(str::trim).filter(|line| !line.is_empty()).unwrap_or("bash");
        println!("{version} (board-sh: commands run as work or quiet)");
        return ExitCode::SUCCESS;
    }
    // Where this one lies, when it was started by its path: a command's search path does not lead back to it.
    let mut env = environment(called.parent().filter(|folder| folder.is_absolute()));
    env.insert("SHELL".to_owned(), real.into());
    let user = user();
    let Some(cli) = agents::of_user(&user) else {
        // Anybody else has the real shell.
        let error = Refusal::from(Command::new(real).args(args).env_clear().envs(env).exec());
        eprintln!("board-sh: {real}: {error}");
        return ExitCode::from(NOT_RUN);
    };
    let Some(service) = commands_run_as() else {
        eprintln!(
            "board-sh: the commands of {user} run only in a run of the board's chat or a routine, which this is not. \
             For a terminal in the workspace as work: scripts/ws <handle> on a server; on your own computer, \
             docker compose -f compose.workspace.yaml exec --user work --workdir /workspace workspace bash."
        );
        return ExitCode::from(NOT_RUN);
    };
    let (fds, files): (Vec<i32>, Vec<OwnedFd>) = match files_for_a_command(cli) {
        Ok(files) => files.into_iter().take(MAX_FILES).unzip(),
        Err(refusal) => {
            eprintln!("board-sh: the command was not run as {service}: {refusal}");
            return ExitCode::from(NOT_RUN);
        }
    };
    let argv = std::iter::once(real.into()).chain(args.iter().map(|arg| arg.clone().into())).collect();
    let program = Program { argv, env, cwd: folder(), fds };
    match stand_in(service, &program, &borrowed(&files)) {
        Outcome::Ended(exit) => end_as(exit),
        Outcome::NotStarted { why, .. } => {
            eprintln!("board-sh: the command was not run as {service}: {why}");
            ExitCode::from(if why.is("ENOENT") { 127 } else { NOT_RUN })
        }
        Outcome::NoService(why) => {
            eprintln!("board-sh: the command was not run as {service}: {why}");
            ExitCode::from(125)
        }
    }
}

/// The files that a command gets: those this process has open, as from any shell, but nothing that would be a
/// way back to the CLI. No socket beyond the first three goes along, such as one to the CLI's vendor or its own
/// server, and nothing in `/proc` (the Antigravity CLI leaves its own folder and memory open there).
fn files_for_a_command(cli: &Cli) -> Result<Vec<(i32, OwnedFd)>> {
    let mut files = own_files()?;
    files.retain(|(number, file)| !is_in_proc(*number) && (*number <= 2 || !is_socket(*number) || (cli.pairs.contains(number) && is_own_pair(file))));
    for number in 0..3 {
        if !files.iter().any(|(there, _)| *there == number) {
            files.push((number, fs::File::options().read(true).write(true).open("/dev/null")?.into()));
        }
    }
    files.sort_by_key(|(number, _)| *number);
    Ok(files)
}

fn is_socket(number: i32) -> bool {
    fs::metadata(format!("/proc/self/fd/{number}")).map_or(true, |file| file.file_type().is_socket())
}

fn is_in_proc(number: i32) -> bool {
    let link = format!("/proc/self/fd/{number}");
    let Ok(file) = fs::metadata(&link) else { return true };
    fs::metadata("/proc").is_ok_and(|proc| proc.dev() == file.dev()) || fs::read_link(&link).is_ok_and(|to| to.starts_with("/proc"))
}

/// One end of a pair that a process of this user made for this command: neither end has a name, as the socket of
/// a service or of the CLI's own server has.
fn is_own_pair(file: &OwnedFd) -> bool {
    let Ok(socket) = file.try_clone().map(UnixStream::from) else { return false };
    [socket.local_addr(), socket.peer_addr()].into_iter().all(|name| name.is_ok_and(|name| name.is_unnamed()))
        && socket_peercred(&socket).is_ok_and(|peer| peer.uid == rustix::process::getuid())
}

/// `board-codex-env`: Codex starts it without a shell and speaks to its environment over the first three files.
pub(crate) fn bridge() -> ExitCode {
    /// The runner names the run's process once it runs, and Codex starts this at once. Codex waits longer
    /// (`initialize_timeout_sec` in `docker/codex/environments.toml`).
    const NAMED: Duration = Duration::from_secs(15);

    let user = user();
    if !agents::of_user(&user).is_some_and(|cli| cli.bridged) {
        eprintln!("board-codex-env: only the user of Codex may start its environment, not {user}.");
        return ExitCode::from(NOT_RUN);
    }
    let Some(service) = commands_run_as() else {
        eprintln!("board-codex-env: Codex's environment runs only in a run of the board's chat or a routine, which this is not.");
        return ExitCode::from(NOT_RUN);
    };
    let mut env = environment(None);
    env.insert("SHELL".to_owned(), "/bin/bash".into());
    let program = Program { argv: ENVIRONMENT.map(Bytes::from).to_vec(), env, cwd: folder(), fds: vec![0, 1, 2] };
    let until = Instant::now() + NAMED;
    loop {
        let (stdin, stdout, stderr) = (std::io::stdin(), std::io::stdout(), std::io::stderr());
        let (why, code) = match stand_in(service, &program, &[rustix::fd::AsFd::as_fd(&stdin), rustix::fd::AsFd::as_fd(&stdout), rustix::fd::AsFd::as_fd(&stderr)]) {
            Outcome::Ended(exit) => return end_as(exit),
            Outcome::NotStarted { reason: Some(Reason::NotInRun), .. } if Instant::now() < until => {
                std::thread::sleep(Duration::from_millis(100));
                continue;
            }
            Outcome::NotStarted { why, .. } => (why.to_string(), if why.is("ENOENT") { 127 } else { NOT_RUN }),
            Outcome::NoService(why) => (why, 125),
        };
        eprintln!("board-codex-env: the environment was not started as {service}: {why}");
        return ExitCode::from(code);
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::net::UnixListener;

    use super::*;

    #[test]
    fn a_pair_that_this_user_made_is_no_way_to_a_server() {
        let (one, other) = UnixStream::pair().unwrap();
        assert!(is_own_pair(&one.into()));
        drop(other);
        let folder = tempfile::tempdir().unwrap();
        let listener = UnixListener::bind(folder.path().join("socket")).unwrap();
        let there = UnixStream::connect(folder.path().join("socket")).unwrap();
        let (here, _) = listener.accept().unwrap();
        assert!(!is_own_pair(&there.into()) && !is_own_pair(&here.into()) && !is_own_pair(&listener.into()));
        let (one, _) = std::os::unix::net::UnixDatagram::pair().unwrap();
        assert!(is_own_pair(&one.into()));
    }
}

//! The programs, each with its arguments and what it answers.

use std::ffi::{OsStr, OsString};
use std::io::{Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use nix::unistd::{Uid, User};
use serde::Serialize;

use crate::database::Supervise;
use crate::exec::Serve;
use crate::fenced::Becoming;
use crate::home::{self, Home};
use crate::login::Login;
use crate::opencode::OpenCode;
use crate::refusal::{Refusal, Result};
use crate::start::{AsRunner, Keep};
use crate::step::{self, Step as _};
use crate::terminal::{self, Within};
use crate::{agents, database, exec, fenced, mail, open, opencode, prepare, projects, repo, request, share, stand_ins, start, tidy, upload};

/// An argument that a program does not take.
const USAGE: u8 = 2;
/// What it was asked for was refused.
const REFUSED: u8 = 3;

/// Runs the program of this name; None when there is none. `called` is how it was called, a name or a path.
pub fn run(called: &OsStr, args: &[OsString]) -> Option<ExitCode> {
    let name = Path::new(called).file_name()?.to_str()?;
    // A folder or a file is never more open than the program says, and never closed to the group by chance.
    let umask = |mask| rustix::process::umask(rustix::fs::Mode::from_raw_mode(mask));
    // An agent's own: `board-codex-home`, `board-agy-login`.
    let of_an_agent = |what: &str| agents::of_user(name.strip_prefix("board-")?.strip_suffix(what)?);
    if let Some(home) = of_an_agent("-home").and_then(|cli| cli.home.as_ref()) {
        return Some(prepare(name, home, args));
    }
    if let Some(login) = of_an_agent("-login").and_then(|cli| cli.login.as_ref()) {
        return Some(sign_in(name, login, args));
    }
    Some(match name {
        "bash" | "sh" | "zsh" | "-bash" | "-sh" | "-zsh" | "board-sh" => exec::shell(called, args),
        "board-codex-env" => exec::bridge(),
        "board-pipe" => match args {
            [socket] => exec::pipe(Path::new(socket)),
            _ => Args::of(name, args).wrong("it takes the path of a socket"),
        },
        "board-terminal" => terminal(name, args),
        "board-start" => start::run(args),
        "board-prep" => prepare::run(args),
        "board-db" => database::run(args),
        "board-open" => open::run(args),
        "board-mail" => mail::run(args),
        "board-command" => fenced::command(),
        "board-project" => projects::run(),
        "board-intake" => fenced::intake(),
        "board-see" => fenced::see(),
        "board-tidy" => request::answer(tidy::MAX_REQUEST, tidy::answer),
        Serve::NAME => step::run::<Serve>(),
        Keep::NAME => step::run::<Keep>(),
        Becoming::NAME => step::run::<Becoming>(),
        AsRunner::NAME => step::run::<AsRunner>(),
        Supervise::NAME => step::run::<Supervise>(),
        Within::NAME => step::run::<Within>(),
        "git" => stand_ins::git(),
        "board-agy-refuse" => stand_ins::refuse(),
        "opencode" => opencode::start(args),
        "board-opencode-login" => keys(name, args),
        "board-webfetch" => webfetch(),
        "board-agy-share" => share(name, args),
        "board-repo" => {
            umask(0o002);
            repo()
        }
        "board-upload" => {
            umask(0o022);
            upload(args)
        }
        _ => return None,
    })
}

/// A program's arguments: `--name value` pairs, and marks without a value.
struct Args<'a> {
    program: &'a str,
    rest: std::slice::Iter<'a, OsString>,
}

impl<'a> Args<'a> {
    fn of(program: &'a str, args: &'a [OsString]) -> Self {
        Self { program, rest: args.iter() }
    }

    fn next(&mut self) -> Option<&'a OsStr> {
        self.rest.next().map(OsString::as_os_str)
    }

    fn unknown(&self, arg: &OsStr) -> ExitCode {
        self.wrong(&format!("unknown argument {arg:?}"))
    }

    fn wrong(&self, what: &str) -> ExitCode {
        eprintln!("{}: {what}", self.program);
        ExitCode::from(USAGE)
    }
}

/// One line of JSON on standard output.
fn say(answer: &impl Serialize) {
    let line = serde_json::to_string(answer).unwrap_or_default();
    // Whoever asked may be gone.
    let _ = writeln!(std::io::stdout(), "{line}");
}

fn answer(program: &str, answer: Result<impl Serialize>) -> ExitCode {
    match answer {
        Ok(answer) => {
            say(&answer);
            ExitCode::SUCCESS
        }
        Err(refusal) => {
            eprintln!("{program}: {refusal}");
            ExitCode::from(REFUSED)
        }
    }
}

/// The home of the user this runs as, whatever the environment says.
fn own_home() -> Result<PathBuf> {
    let uid = Uid::current();
    User::from_uid(uid)?.map(|user| user.dir).ok_or_else(|| Refusal::new("ENOENT", format!("uid {uid} has no home")))
}

fn prepare(program: &str, home: &Home, args: &[OsString]) -> ExitCode {
    let (mut at, mut source, mut stand_in) = (None, None, None);
    let mut args = Args::of(program, args);
    while let Some(flag) = args.next() {
        let Some(value) = args.next() else { return args.unknown(flag) };
        match flag.to_str() {
            Some("--home") => at = Some(PathBuf::from(value)),
            Some("--source") => source = Some(Path::new(value)),
            Some("--standin") if home.login.is_some() => match value.to_str().filter(|line| home::is_stand_in(line)) {
                Some(line) => stand_in = Some(line),
                None => return args.wrong("the stand-in's line is 16 to 128 letters, digits, \"_\" or \"-\""),
            },
            _ => return args.unknown(flag),
        }
    }
    answer(program, at.map_or_else(own_home, Ok).and_then(|at| home.prepare(&at, source, stand_in)))
}

/// What a program for a login is asked for, and the home that it is about.
fn asked<'a>(args: &mut Args<'a>) -> Result<(Option<&'a str>, Result<PathBuf>), ExitCode> {
    let what = args.next().and_then(OsStr::to_str);
    let mut at = None;
    while let Some(flag) = args.next() {
        match args.next() {
            Some(value) if flag == "--home" => at = Some(PathBuf::from(value)),
            _ => return Err(args.unknown(flag)),
        }
    }
    Ok((what, at.map_or_else(own_home, Ok)))
}

fn sign_in(program: &str, login: &Login, args: &[OsString]) -> ExitCode {
    let mut args = Args::of(program, args);
    match asked(&mut args) {
        Ok((Some("status"), home)) => answer(program, home.and_then(|home| login.status(&home))),
        Ok((Some("sign-out"), home)) => answer(program, home.and_then(|home| login.sign_out(&home))),
        Ok(_) => args.wrong("status or sign-out, please"),
        Err(exit) => exit,
    }
}

fn keys(program: &str, args: &[OsString]) -> ExitCode {
    let mut args = Args::of(program, args);
    match asked(&mut args) {
        Ok((Some("sign-out"), home)) => answer(program, home.and_then(|home| OpenCode::of(&home).sign_out(&home))),
        Ok((Some("keep-key"), home)) => {
            // It would be seen among the arguments.
            let mut said = String::new();
            let read = std::io::stdin().take(4096).read_to_string(&mut said);
            let kept = || {
                read?;
                let (provider, key) = said.trim().split_once(' ').unwrap_or_default();
                OpenCode::of(&home?).keep_key(provider, key)
            };
            answer(program, kept())
        }
        Ok(_) => args.wrong("sign-out or keep-key, please"),
        Err(exit) => exit,
    }
}

/// `board-terminal <columns> <rows> <program> [argument ...]`
fn terminal(program: &str, args: &[OsString]) -> ExitCode {
    let number = |arg: Option<&OsString>| arg?.to_str()?.parse().ok();
    let (Some(columns), Some(rows), argv @ [_, ..]) = (number(args.first()), number(args.get(1)), args.get(2..).unwrap_or_default()) else {
        return Args::of(program, args).wrong("it takes a width, a height, and a program with its arguments");
    };
    match terminal::run(columns, rows, argv) {
        Ok(exit) => ExitCode::from(exit),
        Err(refusal) => {
            eprintln!("{program}: {refusal}");
            ExitCode::FAILURE
        }
    }
}

fn share(program: &str, args: &[OsString]) -> ExitCode {
    let (mut all, mut paths, mut tops) = (false, Vec::new(), Vec::new());
    let mut args = Args::of(program, args);
    while let Some(flag) = args.next() {
        match flag.to_str() {
            Some("--all") => all = true,
            Some(flag @ ("--path" | "--top")) => {
                let Some(value) = args.next().and_then(OsStr::to_str) else { return args.unknown(OsStr::new(flag)) };
                if flag == "--path" { &mut paths } else { &mut tops }.push(value);
            }
            _ => return args.unknown(flag),
        }
    }
    if all != paths.is_empty() {
        return args.wrong("name paths with --path, or --all");
    }
    let tops = if tops.is_empty() { &share::TOPS[..] } else { &tops };
    answer(program, if all { share::everything(tops) } else { share::paths(&paths, tops) })
}

fn webfetch() -> ExitCode {
    let mut event = Vec::new();
    // What cannot be read whole is no event, and opens nothing.
    let _ = std::io::stdin().take(1 << 20).read_to_end(&mut event);
    let setting = |name| std::env::var(name).ok();
    if let Some(refused) = stand_ins::webfetch(setting("BOARD_WEB_LEVEL").as_deref(), &setting("BOARD_WEB_SITES").unwrap_or_default(), &event) {
        // A hook that says nothing lets the page through: a refusal that nobody hears has to be a fault.
        if writeln!(std::io::stdout(), "{refused}").is_err() {
            return ExitCode::from(USAGE);
        }
    }
    ExitCode::SUCCESS
}

fn repo() -> ExitCode {
    let mut request = Vec::new();
    let read = std::io::stdin().take(repo::MAX_REQUEST).read_to_end(&mut request);
    match read.map_err(|error| error.to_string()).and_then(|_| repo::answer(&request)) {
        Ok(results) => {
            say(&results);
            ExitCode::SUCCESS
        }
        Err(error) => {
            say(&serde_json::json!({ "error": format!("board-repo: {error}") }));
            ExitCode::from(USAGE)
        }
    }
}

fn upload(args: &[OsString]) -> ExitCode {
    let request = match args {
        [request] => serde_json::from_slice(request.as_encoded_bytes()).map_err(|error| Refusal::new("EINVAL", format!("a bad request: {error}"))),
        _ => Err(Refusal::new("EINVAL", "usage: board-upload '{\"files\", \"date\", \"name\", \"size\"}' < bytes")),
    };
    match request.and_then(|request| upload::write(&request, &mut std::io::stdin().lock())) {
        Ok(written) => {
            say(&serde_json::json!({ "ok": true, "path": written.path, "name": written.name, "size": written.size }));
            ExitCode::SUCCESS
        }
        Err(refusal) => {
            say(&serde_json::json!({ "ok": false, "code": refusal.code, "message": refusal.message }));
            ExitCode::FAILURE
        }
    }
}

//! A workspace's own database: a PostgreSQL server that runs as `db` and is reached over its socket alone.
//!
//! [`supervisor`] makes it when something needs one for the first time, starts it, holds every session to its
//! limits, and does what the runner asks of it over the line that the start hands to both: an [`Ask`] on each, and what
//! the supervisor [says](Said). The runner reads it itself in a [`Session`]. Its rules are the image's, in
//! `docker/postgres`. `board-db` is what the scripts call: what the volume holds, a dump of a stopped workspace, the
//! projects' schemas.

mod client;
mod contents;
mod server;
mod supervisor;
mod volume;
mod watch;

use std::ffi::OsString;
use std::fmt::Display;
use std::process::{Command, ExitCode, Stdio};
use std::time::Duration;

use tilee_log::Log;

pub use client::{Column, Described, Session, literal};
pub use contents::{Bound, Grant};
pub(crate) use supervisor::Supervise;
pub use supervisor::{Ask, Asked, Said, State};
pub use watch::Sessions;

use crate::refusal::{About as _, Refusal, Result};
use server::{Reach, Server};
use supervisor::NONE_YET;

/// The folder of the server's socket, which is `db`'s own, and of the group of those who may connect.
const SOCKETS: &str = "/run/board/db";
/// The server's configuration and the database's rules, as the image has them.
const IMAGES: &str = "/etc/board/db";

const USAGE: &str = "usage: board-db serve - | ensure | drop-empty | cluster | dump | schemas | schema <name>";

/// A line of the log. Standard output is a dump's.
fn say(event: &str, fields: &[(&str, &dyn Display)]) {
    Log::new(Box::new(|line| eprintln!("{line}"))).info(&format!("db.{event}"), fields);
}

/// The last lines of something, as one.
fn last<'a>(lines: impl DoubleEndedIterator<Item = &'a str>) -> String {
    let mut last: Vec<&str> = lines.map(str::trim).filter(|line| !line.is_empty()).rev().take(4).collect();
    last.reverse();
    last.join(" | ").chars().take(600).collect()
}

/// One object of JSON with a space after each colon, by which the scripts tell what it says.
fn spaced(fields: &[(&str, &str)]) -> String {
    let fields: Vec<String> = fields.iter().map(|(name, value)| format!("\"{name}\": {}", serde_json::Value::from(*value))).collect();
    format!("{{{}}}", fields.join(", "))
}

/// The program `board-db`.
pub(crate) fn run(args: &[OsString]) -> ExitCode {
    let args: Vec<&str> = args.iter().filter_map(|arg| arg.to_str()).collect();
    let (code, done) = match args.as_slice() {
        ["cluster"] => {
            println!("{}", what_the_volume_holds());
            return ExitCode::SUCCESS;
        }
        ["dump" | "serve" | "schemas" | "schema" | "ensure" | "drop-empty", ..] if rustix::process::getuid().is_root() => {
            (2, Err(Refusal::new("EPERM", "runs as db, never as root")))
        }
        ["dump"] => match volume::has_one() {
            Ok(false) => (3, Err(Refusal::new("ENOENT", "the volume holds no database yet"))),
            has_one => (2, has_one.and_then(|_| dump())),
        },
        // Alone in its container, without a runner: a restore into a workspace that is not there yet.
        ["serve", "-"] => return supervisor::run(None),
        ["schemas"] => (1, schemas().about("the projects' schemas could not be read")),
        ["schema", name] => (1, contents::make_schema(name)),
        ["ensure"] => {
            (1, supervisor::ask(Ask::Ensure).map(|answer| println!("{}", if answer["created"] == true { "created and started database" } else { "database already ready" })))
        }
        ["drop-empty"] => (1, supervisor::ask(Ask::DropEmpty).map(|answer| println!("{}", answer["message"].as_str().unwrap_or_default()))),
        _ => {
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(refusal) => {
            eprintln!("board-db: {refusal}");
            ExitCode::from(code)
        }
    }
}

fn what_the_volume_holds() -> String {
    let (state, message) = match volume::has_one() {
        Ok(true) => ("cluster", String::new()),
        Ok(false) => ("none", NONE_YET.to_owned()),
        Err(refusal) => ("problem", refusal.message),
    };
    spaced(&[("state", state), ("cluster", volume::CLUSTER), ("major", volume::MAJOR), ("message", &message)])
}

fn schemas() -> Result<()> {
    let mut board = Reach::Workspace.session("board", Duration::from_secs(30))?;
    for schema in contents::schemas(&mut board)? {
        println!("{schema}");
    }
    Ok(())
}

/// Writes the database of a stopped workspace to standard output, by a server of its own: the schema public, the
/// projects' schemas and the large objects, as `scripts/backup` has them of a running one.
fn dump() -> Result<()> {
    let _lock = volume::lock()?.ok_or_else(|| Refusal::new("EBUSY", "the workspace's own database server runs on this volume; it is not dumped from beside it"))?;
    let server = Server::default();
    server.start(Reach::Itself)?;
    let dumped = (|| {
        // A set-up that was cut off may have come to the files and no further.
        contents::set_up(Reach::Itself).about("the database could not be set up")?;
        let mut board = Reach::Itself.session("board", Duration::from_secs(60))?;
        let size = board.value("select pg_catalog.pg_database_size('board')")?;
        let schemas = contents::schemas(&mut board)?;
        let done = Command::new(format!("{}/pg_dump", volume::PROGRAMS))
            .args(["--host", &Reach::Itself.folder().to_string_lossy(), "--username=backup", "--dbname=board", "--schema=public"])
            .args(schemas.iter().map(|schema| format!("--schema={schema}")))
            .args(["--large-objects", "--format=custom", "--compress=6"])
            .stdin(Stdio::null())
            .stdout(Stdio::inherit())
            .stderr(Stdio::piped())
            .output()
            .about("pg_dump")?;
        if !done.status.success() {
            return Err(Refusal::new("EIO", format!("pg_dump failed: {}", last(String::from_utf8_lossy(&done.stderr).lines()))));
        }
        eprintln!("board-db: database-bytes {size}");
        Ok(())
    })();
    server.stop();
    dumped
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_the_scripts_read_has_a_space_after_each_colon() {
        assert_eq!(spaced(&[("state", "ready"), ("message", "a \"b\"\n")]), r#"{"state": "ready", "message": "a \"b\"\n"}"#);
        assert_eq!(last("1\n2\n\n3\n4\n5\n".lines()), "2 | 3 | 4 | 5");
    }
}

//! `board-intake`: a tile's own reader of a file (`intake` in its `widget.json`), for one file. No AI takes part.
//!
//! The script may be an agent's work, and the file is a stranger's. So it reaches as little as it can work with: the
//! tile's folder and its Python environment, and the one file, all read only, and an empty folder to write in. The
//! rest of the workspace and of the file space, which its user could read, is closed to it by the kernel, and a
//! kernel that cannot do that runs no reader at all. What it prints goes on as it is, a stranger's text.

use std::collections::BTreeMap;
use std::io::{Seek as _, Write as _};
use std::os::fd::OwnedFd;
use std::path::PathBuf;
use std::process::ExitCode;

use rustix::fs::{MemfdFlags, memfd_create};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tilee_rules::intake::PRINTED_MAX_BYTES;
use tilee_rules::names::TileName;

use super::{Ended, Fenced, MIB, PROCESSES, check_seconds, my_name};
use crate::folder::Held;
use crate::refusal::{Refusal, Result};
use crate::request::answer;
use crate::volumes::{FILES, REPO};

const USER: &str = "intake";
const RUN: &str = "/var/lib/board/intake-run";
/// The tile's contents are at most 1 MB; written with escapes they are more.
const REQUEST: u64 = 8 * MIB;
const FILE: u64 = 25 * MIB;
/// What the script gets of the runner's environment.
const ENV: [&str; 4] = ["PATH", "LANG", "BOARD_TIME_ZONE", "BOARD_LANGUAGE"];

/// A file for the reader of a tile.
#[derive(Debug, Serialize, Deserialize)]
pub struct Reading {
    #[serde(rename = "widget")]
    pub tile: TileName,
    /// In the tile's folder.
    pub script: PathBuf,
    pub args: Vec<String>,
    /// In the file space, by its whole path.
    pub file: String,
    /// What the script gets on its standard input, with `file` in it.
    pub input: Map<String, Value>,
    pub env: BTreeMap<String, String>,
    /// In seconds.
    #[serde(rename = "timeout_s")]
    pub limit: u64,
}

pub(crate) fn intake() -> ExitCode {
    answer(REQUEST, run)
}

fn run(request: Reading) -> Result<Ended> {
    let Reading { tile, script, args, file, mut input, mut env, limit: seconds } = request;
    let script = script.to_string_lossy();
    check_seconds(seconds)?;
    let me = my_name()?;
    if me != USER {
        return Err(Refusal::new("wrong_user", format!("runs as {USER} only, started by its service")));
    }
    let below = file.strip_prefix(FILES).and_then(|rest| rest.strip_prefix('/'));
    let below = below.ok_or_else(|| Refusal::new("bad_request", format!("\"file\" is one below {FILES}")))?;
    // What takes its place from here on is not what the fence lets through.
    let opened = reach(FILES, below, "the file")?;
    let entry = opened.entry()?;
    if !entry.is_file() {
        return Err(Refusal::new("no_file", "the file is no regular file"));
    }
    if entry.size() > FILE {
        return Err(Refusal::new("too_large", format!("the file is larger than {} MB", FILE / MIB)));
    }
    let folder = format!("widgets/{tile}");
    let mut reaches: Vec<OwnedFd> = vec![opened.into(), reach(REPO, &folder, "the tile's folder")?.into()];
    if !reach(REPO, &format!("{folder}/{script}"), "the script")?.entry()?.is_file() {
        return Err(Refusal::new("no_program", format!("{script} is no file of the tile")));
    }
    match reach(REPO, &format!(".board/venvs/{tile}"), "the tile's Python environment") {
        Ok(python) => reaches.push(python.into()),
        // It has none.
        Err(refusal) if refusal.is("no_file") => {}
        Err(refusal) => return Err(refusal),
    }
    env.retain(|name, _| ENV.contains(&name.as_str()));
    let own = [("HOME", RUN), ("TMPDIR", RUN), ("USER", USER), ("LOGNAME", USER), ("PYTHONNOUSERSITE", "1"), ("PYTHONDONTWRITEBYTECODE", "1"), ("NODE_DISABLE_COMPILE_CACHE", "1")];
    env.extend(own.map(|(name, value)| (name.to_owned(), value.to_owned())));
    input.insert("file".to_owned(), Value::from(file));
    let argv = std::iter::once(format!("{REPO}/{folder}/{script}")).chain(args).collect();
    let ended = Fenced { argv, env, folder: RUN, seconds, processes: PROCESSES, reaches: Some(reaches) }.run(Some(held(&input)?), PRINTED_MAX_BYTES);
    // It is the script's own fault, such as a first line with a program that this user may not start.
    ended.map_err(|refusal| if refusal.is("no_landlock") { refusal } else { Refusal::new("no_program", format!("{script} could not be started ({}: {refusal})", refusal.code)) })
}

/// Something below a folder, reached through no link.
fn reach(root: &str, path: &str, what: &str) -> Result<Held> {
    Held::below(root, path).map_err(|refusal| match refusal.code.as_str() {
        "ELOOP" => Refusal::new("link", format!("{what} is a link, or in a folder that is one")),
        "ENOENT" => Refusal::new("no_file", format!("{what} is not there")),
        "EINVAL" => Refusal::new("bad_request", format!("the path of {what} is not a plain one")),
        code => Refusal::new("not_open", format!("{what} cannot be opened ({code})")),
    })
}

/// The input as a file without a name: a script that reads none of it holds nothing up.
fn held(input: &Map<String, Value>) -> Result<OwnedFd> {
    let mut file = std::fs::File::from(memfd_create("input", MemfdFlags::CLOEXEC)?);
    file.write_all(&serde_json::to_vec(input).map_err(std::io::Error::from)?)?;
    file.rewind()?;
    Ok(file.into())
}

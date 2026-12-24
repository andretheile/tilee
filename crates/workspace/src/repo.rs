//! The repository's helper: whatever the runner reads or changes in the repository goes through it.
//!
//! The runner starts it as `work`, whose the repository is, so that it never acts there with its own
//! rights; for `memory/`, which is the runner's and closed to `work`, it runs as the runner. Every part of
//! every path is opened without following a link. A folder for the stray files of an assistant's run is made
//! here, new, so that nothing of it can have been prepared by that run.
//!
//! `work` can rename `memory/` and put a folder of its own in its place. So nothing below `memory/` is read or
//! written unless the folder, as it was opened, is the runner's ([`Repo::memory_owner`]).
//!
//! One [`Request`] on standard input, one [`Results`] on standard output.

use std::collections::HashSet;
use std::ffi::OsStr;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use rustix::io::Errno;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tilee_rules::text::is_hidden;

use crate::folder::{Entry, Folder, Kind, MAX_DEPTH, MAX_ENTRIES, OpenFile, Writing};
use crate::memory::{self, Kept, MEMORY, Notes, Owners, Settled};
use crate::refusal::{About as _, Refusal, Result};

/// The image's repository, in which `memory/` must be the runner's.
pub const REPO: &str = "/workspace";
/// The largest file that is read, and the largest request.
pub const MAX_READ: u64 = 64 << 20;
pub const MAX_REQUEST: u64 = 2 * MAX_READ;

/// The rights of a folder that is made on the way: the group's too, and what is in it keeps the group.
const SHARED_FOLDER: u32 = 0o2775;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    /// The repository, by its full path. It is trusted, and nothing below it is.
    pub root: String,
    pub ops: Vec<Value>,
    /// Whose `memory/` must be, for a repository other than the image's.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub memory_owner: Option<u32>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Results {
    pub results: Vec<Value>,
}

/// One thing to do. Paths are relative to the repository, and never lead out of it.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum Op {
    /// A file with its bytes ([`Read`]).
    Read { path: String, max: Option<u64> },
    /// What a path is ([`Look`]).
    Stat { path: String },
    /// What is in a folder ([`List`]).
    List { path: String },
    /// Puts a file in its place; folders that are missing on the way are made.
    Write {
        path: String,
        #[serde(default)]
        data: String,
        mode: Option<u32>,
        dir_mode: Option<u32>,
    },
    /// Removes a file, a link or a folder; it need not be there.
    Remove {
        path: String,
        #[serde(default)]
        recursive: bool,
    },
    /// Makes a folder, with those on the way.
    Mkdir { path: String, mode: Option<u32> },
    /// Makes a link, where nothing is yet.
    Symlink { path: String, target: String },
    /// Sets the rights of a file or a folder.
    Chmod { path: String, mode: u32 },
    /// Moves files out of the way, each keeping its path, into a folder made for them ([`Strayed`]).
    Stray {
        paths: Vec<String>,
        into: String,
        name: String,
        /// The folder that an earlier call made for the same run, in place of a new one.
        folder: Option<String>,
    },
    /// Copies a folder from outside, which is trusted, over what is not there yet.
    CopyIn {
        from: String,
        to: Option<String>,
        #[serde(default)]
        skip_top: Vec<String>,
        #[serde(default)]
        group_writable: bool,
    },
    /// Puts `memory/` right and opens the notes of one run ([`MemoryKept`]).
    Memory { group: u32, notes: Notes },
    /// Every file of one set of notes, for its owner to see ([`NotesFound`]).
    Notes { path: String, files: usize, each: u64, bytes: u64, depth: usize },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Read {
    Missing,
    /// `data` in base64.
    File {
        data: String,
        mode: u32,
        uid: u32,
        size: u64,
    },
    Link {
        target: String,
    },
    Dir,
    Other,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Type {
    File,
    Dir,
    Link,
    Other,
}

impl From<Kind> for Type {
    fn from(kind: Kind) -> Self {
        match kind {
            Kind::File => Self::File,
            Kind::Folder => Self::Dir,
            Kind::Link => Self::Link,
            Kind::Other => Self::Other,
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Look {
    There {
        r#type: Type,
        mode: u32,
        uid: u32,
        gid: u32,
        size: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        target: Option<String>,
    },
    Missing {
        r#type: Missing,
    },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Missing {
    Missing,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct List {
    pub entries: Vec<Named>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Named {
    pub name: String,
    pub r#type: Type,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Strayed {
    pub folder: String,
    pub moved: Vec<String>,
    pub failed: Vec<NotMoved>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct NotMoved {
    pub path: String,
    pub code: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct MemoryKept {
    #[serde(flatten)]
    pub kept: Kept,
    #[serde(flatten)]
    pub settled: Settled,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct NotesFound {
    pub files: Vec<Page>,
    /// What was not read, and why; at most [`NOTES_LEFT`] are named, and `more` says how many are not.
    pub left: Vec<Left>,
    pub more: usize,
    /// What an assistant suggests about the set, beside its pages, in base64.
    pub marks: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub missing: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Page {
    pub path: String,
    pub data: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Left {
    pub path: String,
    pub why: Why,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Why {
    Link,
    Folder,
    Kind,
    Size,
    Many,
    Text,
    Closed,
}

const NOTES_LEFT: usize = 200;
/// How many entries of a set are looked at.
const NOTES_ENTRIES: usize = 20_000;
/// The suggestions beside the pages (`MARKS_FILE` of `rules/note-pages.ts`).
const NOTES_MARKS: &str = ".check.json";
const NOTES_MARKS_BYTES: u64 = 512 * 1024;

/// The parts of a path inside the repository.
fn parts(path: &str) -> Result<Vec<&str>> {
    if path.is_empty() || path.contains('\0') || path.starts_with('/') {
        return Err(Refusal::new("EINVAL", format!("not a relative path: {path:?}")));
    }
    let parts: Vec<&str> = path.split('/').filter(|part| !matches!(*part, "" | ".")).collect();
    if parts.is_empty() || parts.contains(&"..") {
        return Err(Refusal::new("EINVAL", format!("not a path inside the repo: {path:?}")));
    }
    Ok(parts)
}

/// The folders on the way to a path, and its last part.
fn way(path: &str) -> Result<(Vec<&str>, &str)> {
    let mut parts = parts(path)?;
    let last = parts.pop().unwrap_or_default();
    Ok((parts, last))
}

/// `result`, or None when what it was about is not there.
fn if_there<T>(result: Result<T>) -> Result<Option<T>> {
    match result {
        Err(refusal) if refusal.is("ENOENT") => Ok(None),
        result => result.map(Some),
    }
}

pub struct Repo {
    root: Folder,
    /// Whose `memory/` must be for anything below it to be touched; None where nobody checks.
    memory_owner: Option<u32>,
}

impl Repo {
    pub fn new(root: Folder, memory_owner: Option<u32>) -> Self {
        Self { root, memory_owner }
    }

    pub fn carry_out(&self, op: Op) -> Result<Value> {
        let answer = |value: Result<Value, serde_json::Error>| value.map_err(|error| Refusal::new("EIO", error.to_string()));
        match op {
            Op::Read { path, max } => answer(serde_json::to_value(self.read(&path, max.unwrap_or(MAX_READ).min(MAX_READ)).about(&path)?)),
            Op::Stat { path } => answer(serde_json::to_value(self.stat(&path).about(&path)?)),
            Op::List { path } => answer(serde_json::to_value(self.list(&path).about(&path)?)),
            Op::Notes { path, files, each, bytes, depth } => answer(serde_json::to_value(self.notes(&path, Room { files, each, bytes, depth }).about(&path)?)),
            Op::Stray { paths, into, name, folder } => answer(serde_json::to_value(self.stray(&paths, &into, &name, folder.as_deref()).about(&into)?)),
            Op::Memory { group, notes } => answer(serde_json::to_value(self.memory(group, &notes)?)),
            Op::Write { path, data, mode, dir_mode } => self.write(&path, &data, mode, dir_mode).about(&path),
            Op::Remove { path, recursive } => self.remove(&path, recursive).about(&path),
            Op::Mkdir { path, mode } => parts(&path).and_then(|parts| self.enter(&parts, Some(mode.unwrap_or(SHARED_FOLDER)))).map(|_| json!({})).about(&path),
            Op::Symlink { path, target } => self.symlink(&path, &target).about(&path),
            Op::Chmod { path, mode } => self.chmod(&path, mode).about(&path),
            Op::CopyIn { from, to, skip_top, group_writable } => {
                self.copy_in(&from, to.as_deref(), &skip_top, group_writable).about(&from)?;
                Ok(json!({}))
            }
        }
    }

    /// The folder at `parts`; with `make` those that are missing are made with these rights, but never
    /// `memory/`.
    fn enter(&self, parts: &[&str], make: Option<u32>) -> Result<Folder> {
        let mut folder = self.root.again()?;
        for (depth, part) in parts.iter().enumerate() {
            let owner = self.memory_owner.filter(|_| depth == 0 && *part == MEMORY);
            folder = match make {
                Some(mode) if owner.is_none() => folder.enter_or_make(part, mode)?,
                _ => folder.enter(part)?,
            };
            if let Some(owner) = owner {
                let uid = folder.entry()?.uid();
                if uid != owner {
                    return Err(Refusal::new("EPERM", format!("memory/ is not the runner's folder (it belongs to uid {uid}); nothing below it is read or written")));
                }
            }
        }
        Ok(folder)
    }

    fn read(&self, path: &str, max: u64) -> Result<Read> {
        let (way, name) = way(path)?;
        let Some(folder) = if_there(self.enter(&way, None))? else { return Ok(Read::Missing) };
        let of_kind = |kind| if kind == Kind::Folder { Read::Dir } else { Read::Other };
        let Some(entry) = folder.look(name)? else { return Ok(Read::Missing) };
        match entry.kind() {
            Kind::File => {}
            Kind::Link => return Ok(Read::Link { target: folder.link_target(name)? }),
            other => return Ok(of_kind(other)),
        }
        let mut open = folder.open_file(name)?;
        if !open.entry.is_file() {
            return Ok(of_kind(open.entry.kind()));
        }
        let data = open.read(max)?.ok_or_else(|| Refusal::new("EFBIG", format!("larger than {max} bytes")))?;
        Ok(Read::File { mode: open.entry.mode(), uid: open.entry.uid(), size: data.len() as u64, data: BASE64.encode(data) })
    }

    fn stat(&self, path: &str) -> Result<Look> {
        const MISSING: Look = Look::Missing { r#type: Missing::Missing };
        let (way, name) = way(path)?;
        let Some(folder) = if_there(self.enter(&way, None))? else { return Ok(MISSING) };
        let Some(entry) = folder.look(name)? else { return Ok(MISSING) };
        let target = if entry.kind() == Kind::Link { Some(folder.link_target(name)?) } else { None };
        Ok(Look::There { r#type: entry.kind().into(), mode: entry.mode(), uid: entry.uid(), gid: entry.gid(), size: entry.size(), target })
    }

    fn list(&self, path: &str) -> Result<List> {
        let folder = if matches!(path, "" | ".") { self.root.again()? } else { self.enter(&parts(path)?, None)? };
        let mut entries = Vec::new();
        for name in folder.names()? {
            if let Some(entry) = folder.look(&name)? {
                entries.push(Named { name: name.to_string_lossy().into_owned(), r#type: entry.kind().into() });
            }
        }
        Ok(List { entries })
    }

    fn write(&self, path: &str, data: &str, mode: Option<u32>, dir_mode: Option<u32>) -> Result<Value> {
        let data = BASE64.decode(data).map_err(|error| Refusal::new("EINVAL", format!("a bad operation: {error}")))?;
        let (way, name) = way(path)?;
        let folder = self.enter(&way, Some(dir_mode.unwrap_or(SHARED_FOLDER)))?;
        folder.write(name, &data, Writing { mode: mode.unwrap_or(0o664) & 0o7777, synced: false, over_folder: false })?;
        Ok(json!({}))
    }

    fn remove(&self, path: &str, recursive: bool) -> Result<Value> {
        let (way, name) = way(path)?;
        if let Some(folder) = if_there(self.enter(&way, None))? {
            match folder.look(name)? {
                Some(entry) if entry.is_folder() && !recursive => folder.remove_empty(name)?,
                _ => drop(folder.remove(name)?),
            }
        }
        Ok(json!({}))
    }

    fn symlink(&self, path: &str, target: &str) -> Result<Value> {
        if target.is_empty() || target.contains('\0') {
            return Err(Refusal::new("EINVAL", "a link needs a target"));
        }
        let (way, name) = way(path)?;
        self.enter(&way, Some(SHARED_FOLDER))?.make_link(name, target)?;
        Ok(json!({}))
    }

    fn chmod(&self, path: &str, mode: u32) -> Result<Value> {
        let (way, name) = way(path)?;
        let folder = self.enter(&way, None)?;
        match folder.look(name)?.map(|entry| entry.kind()) {
            None => return Err(Errno::NOENT.into()),
            Some(Kind::Link) => return Err(Refusal::new("ELOOP", "it is a symbolic link")),
            Some(Kind::Folder) => folder.enter(name)?.set_mode(mode & 0o7777)?,
            Some(_) => rustix::fs::fchmod(folder.open_file(name)?.file, rustix::fs::Mode::from_raw_mode(mode & 0o7777))?,
        }
        Ok(json!({}))
    }

    fn stray(&self, paths: &[String], into: &str, name: &str, earlier: Option<&str>) -> Result<Strayed> {
        let into = parts(into)?;
        let (name, folder) = if let Some(earlier) = earlier {
            // Still this user's, and only this user's to write.
            let parts = parts(earlier)?;
            let Some((name, way)) = parts.split_last().filter(|(_, way)| **way == into) else {
                return Err(Refusal::new("EINVAL", "the stray folder is not where it was made"));
            };
            let folder = self.enter(&[way, &[*name]].concat(), None)?;
            let entry = folder.entry()?;
            if entry.uid() != rustix::process::geteuid().as_raw() || entry.mode() & 0o022 != 0 {
                return Err(Refusal::new("EPERM", format!("{earlier} is not a folder only this user can write")));
            }
            ((*name).to_owned(), folder)
        } else {
            new_folder(&self.enter(&into, Some(SHARED_FOLDER))?, name)?
        };
        let mut done = Strayed { folder: [into.as_slice(), &[&name]].concat().join("/"), moved: Vec::new(), failed: Vec::new() };
        for path in paths {
            let (way, name) = way(path)?;
            match self.move_away(&way, name, &folder) {
                Ok(()) => {
                    done.moved.push(path.clone());
                    self.remove_emptied(&way);
                }
                Err(refusal) => done.failed.push(NotMoved { path: path.clone(), code: refusal.code }),
            }
        }
        Ok(done)
    }

    fn move_away(&self, way: &[&str], name: &str, folder: &Folder) -> Result<()> {
        let from = self.enter(way, None)?;
        let mut to = folder.again()?;
        for part in way {
            to = to.enter_or_make(part, 0o755)?;
        }
        Ok(from.rename(name, &to, name)?)
    }

    /// Folders that a move left empty go too, up to the first that is not.
    fn remove_emptied(&self, way: &[&str]) {
        for depth in (1..=way.len()).rev() {
            let removed = self.enter(&way[..depth - 1], None).and_then(|folder| Ok(folder.remove_empty(way[depth - 1])?));
            if removed.is_err() {
                break;
            }
        }
    }

    fn copy_in(&self, from: &str, to: Option<&str>, skip_top: &[String], group_writable: bool) -> Result<()> {
        if !from.starts_with('/') {
            return Err(Refusal::new("EINVAL", "copyin needs an absolute folder to copy from"));
        }
        let to = match to {
            None | Some("" | ".") => self.root.again()?,
            Some(to) => self.enter(&parts(to)?, Some(SHARED_FOLDER))?,
        };
        let skip: HashSet<&OsStr> = skip_top.iter().map(OsStr::new).collect();
        copy_below(&Folder::open(from)?, &to, &skip, group_writable, 1, &mut 0)
    }

    fn memory(&self, group: u32, notes: &Notes) -> Result<MemoryKept> {
        let owners = Owners { runner: rustix::process::geteuid().as_raw(), group };
        let kept = memory::keep(&self.root, owners)?;
        let folder = self.root.enter(MEMORY).about(MEMORY)?;
        // `work` may have put another folder there again meanwhile.
        if folder.entry()?.uid() != owners.runner {
            return Err(Refusal::new("EAGAIN", "memory/ changed while the notes were being put in order"));
        }
        Ok(MemoryKept { kept, settled: memory::settle(&folder, owners, Some(notes))? })
    }

    fn notes(&self, path: &str, room: Room) -> Result<NotesFound> {
        let Some(top) = if_there(self.enter(&parts(path)?, None))? else { return Ok(NotesFound { missing: true, ..NotesFound::default() }) };
        let mut reading = Reading { room, seen: 0, found: NotesFound::default() };
        reading.folder(&top, "", 1)?;
        Ok(reading.found)
    }
}

/// `name` in `parent`, or name-2, name-3, ...: a folder that did not exist before.
fn new_folder(parent: &Folder, name: &str) -> Result<(String, Folder)> {
    for n in 1..1000 {
        let name = if n == 1 { name.to_owned() } else { format!("{name}-{n}") };
        match parent.make(&name, 0o755) {
            Err(Errno::EXIST) => {}
            Err(error) => return Err(error.into()),
            Ok(()) => {
                let folder = parent.enter(&name)?;
                folder.set_mode(0o755)?;
                return Ok((name, folder));
            }
        }
    }
    Err(Refusal::new("EEXIST", format!("no free name for {name}")))
}

/// Copies what is in `from` into `to` where nothing of that name is yet: files and folders, and no link.
fn copy_below(from: &Folder, to: &Folder, skip: &HashSet<&OsStr>, group_writable: bool, depth: usize, count: &mut usize) -> Result<()> {
    for name in from.names()? {
        if skip.contains(name.as_os_str()) {
            continue;
        }
        *count += 1;
        if *count > MAX_ENTRIES {
            return Err(Refusal::new("E2BIG", format!("more than {MAX_ENTRIES} entries")));
        }
        let Some(entry) = from.look(&name)? else { continue };
        match entry.kind() {
            Kind::Folder => {
                if depth >= MAX_DEPTH {
                    return Err(Refusal::new("ELOOP", format!("more than {MAX_DEPTH} folders deep")));
                }
                let inner = to.enter_or_make(&name, 0o775)?;
                if group_writable {
                    inner.set_mode(entry.mode() | 0o2070)?;
                }
                copy_below(&from.enter(&name)?, &inner, &HashSet::new(), group_writable, depth + 1, count)?;
            }
            Kind::File if to.look(&name)?.is_none() => {
                let data = from.open_file(&name)?.read(u64::MAX - 1)?.unwrap_or_default();
                let for_group = if entry.mode() & 0o100 == 0 { 0o060 } else { 0o070 };
                let mode = if group_writable { entry.mode() | for_group } else { entry.mode() };
                to.write(&name, &data, Writing { mode, synced: false, over_folder: false })?;
            }
            _ => {}
        }
    }
    Ok(())
}

/// How much of a set of notes is read.
#[derive(Clone, Copy)]
struct Room {
    files: usize,
    /// The bytes of one file, and of all together.
    each: u64,
    bytes: u64,
    /// How many folders deep.
    depth: usize,
}

struct Reading {
    room: Room,
    seen: usize,
    found: NotesFound,
}

impl Reading {
    /// Reads the plain text files of a folder of the set, and of those in it. False when enough was seen.
    fn folder(&mut self, folder: &Folder, above: &str, depth: usize) -> Result<bool> {
        for name in folder.names()? {
            self.seen += 1;
            if self.seen > NOTES_ENTRIES {
                self.found.more += 1;
                return Ok(false);
            }
            // A name that is no text cannot be shown, and not named either.
            let Some(name) = name.to_str().filter(|name| !name.contains(is_hidden)) else {
                self.found.more += 1;
                continue;
            };
            // What a command is writing just now: neither a note nor in anyone's way.
            if name == ".notes.lock" || (name.starts_with('.') && name.ends_with(".tmp")) {
                continue;
            }
            let path = format!("{above}{name}");
            if path == NOTES_MARKS
                && let Ok(Some(data)) = folder.open_file(name).map_err(Refusal::from).and_then(|open| plain(open, NOTES_MARKS_BYTES))
            {
                self.found.marks = Some(BASE64.encode(data));
                continue;
            }
            let Some(entry) = folder.look(name)? else { continue };
            if entry.is_folder() {
                if depth > self.room.depth {
                    self.leave(path, Why::Folder);
                    continue;
                }
                let Ok(inner) = folder.enter(name) else {
                    self.leave(path, Why::Closed);
                    continue;
                };
                if !self.folder(&inner, &format!("{path}/"), depth + 1)? {
                    return Ok(false);
                }
                continue;
            }
            match self.file(folder, name, entry) {
                Ok(data) => self.found.files.push(Page { path, data: BASE64.encode(data) }),
                Err(why) => self.leave(path, why),
            }
        }
        Ok(true)
    }

    fn file(&mut self, folder: &Folder, name: &str, entry: Entry) -> Result<Vec<u8>, Why> {
        let is_text = |name: &str| !name.starts_with('.') && (name.ends_with(".md") || name.ends_with(".txt"));
        match entry.kind() {
            Kind::Link => return Err(Why::Link),
            Kind::File if is_text(name) => {}
            _ => return Err(Why::Kind),
        }
        if entry.size() > self.room.each {
            return Err(Why::Size);
        }
        if self.found.files.len() >= self.room.files || entry.size() > self.room.bytes {
            return Err(Why::Many);
        }
        let open = folder.open_file(name).map_err(|_| Why::Closed)?;
        let data = plain(open, self.room.each).map_err(|_| Why::Closed)?.ok_or(Why::Size)?;
        if data.contains(&0) || std::str::from_utf8(&data).is_err() {
            return Err(Why::Text);
        }
        self.room.bytes = self.room.bytes.saturating_sub(data.len() as u64);
        Ok(data)
    }

    fn leave(&mut self, path: String, why: Why) {
        if self.found.left.len() < NOTES_LEFT {
            self.found.left.push(Left { path, why });
        } else {
            self.found.more += 1;
        }
    }
}

/// The bytes of a regular file; None for anything else, and for one larger than `max`.
fn plain(mut open: OpenFile, max: u64) -> Result<Option<Vec<u8>>> {
    if open.entry.is_file() { open.read(max) } else { Ok(None) }
}

/// Whose `memory/` must be: in the image's repository the runner's, elsewhere whoever the request names.
fn memory_owner(root: &str, given: Option<u32>) -> Option<u32> {
    if root.trim_end_matches('/') != REPO {
        return given;
    }
    nix::unistd::User::from_name("runner").ok().flatten().map(|user| user.uid.as_raw())
}

/// What the helper answers to a request; `Err` when it is none.
pub fn answer(request: &[u8]) -> Result<Results, String> {
    let request: Request = serde_json::from_slice(request).map_err(|error| error.to_string())?;
    if !request.root.starts_with('/') {
        return Err("a request needs an absolute \"root\" and a list of \"ops\"".to_owned());
    }
    let root = Folder::trusted(&request.root).map_err(|error| format!("{}: {}", request.root, Refusal::from(error)))?;
    let repo = Repo::new(root, memory_owner(&request.root, request.memory_owner));
    let carry_out = |op: Value| {
        let shown = format!("{op:.80}");
        let op = serde_json::from_value(op).map_err(|error| Refusal::new("EINVAL", format!("a bad operation: {error} ({shown})")))?;
        repo.carry_out(op)
    };
    let result = |op| match carry_out(op) {
        Ok(Value::Object(mut answer)) => {
            answer.insert("ok".into(), true.into());
            Value::Object(answer)
        }
        Ok(other) => json!({ "ok": true, "answer": other }),
        Err(refusal) => Value::Object(Map::from_iter([("ok".into(), false.into()), ("code".into(), refusal.code.into()), ("message".into(), refusal.message.into())])),
    };
    Ok(Results { results: request.ops.into_iter().map(result).collect() })
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt as _, symlink};
    use std::path::Path;

    use super::*;

    fn ask(root: &Path, ops: Value) -> Vec<Value> {
        answer(json!({ "root": root, "ops": ops }).to_string().as_bytes()).unwrap().results
    }

    fn one(root: &Path, op: Value) -> Value {
        ask(root, json!([op])).remove(0)
    }

    #[test]
    fn a_file_is_written_read_and_removed() {
        let dir = tempfile::tempdir().unwrap();
        let answers = ask(
            dir.path(),
            json!([
                { "op": "write", "path": "widgets/a/index.html", "data": BASE64.encode("<p>") },
                { "op": "read", "path": "widgets/a/index.html" },
                { "op": "stat", "path": "widgets/a" },
                { "op": "list", "path": "." },
                { "op": "remove", "path": "widgets", "recursive": true },
                { "op": "read", "path": "widgets/a/index.html" },
            ]),
        );
        assert_eq!(answers[0], json!({ "ok": true }));
        assert_eq!((&answers[1]["type"], &answers[1]["data"], &answers[1]["mode"]), (&json!("file"), &json!(BASE64.encode("<p>")), &json!(0o664)));
        assert_eq!((&answers[2]["type"], &answers[2]["mode"]), (&json!("dir"), &json!(SHARED_FOLDER)));
        assert_eq!(answers[3]["entries"], json!([{ "name": "widgets", "type": "dir" }]));
        assert_eq!(answers[5], json!({ "ok": true, "type": "missing" }));
    }

    #[test]
    fn nothing_leads_out_of_the_repository() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("out")).unwrap();
        fs::write(dir.path().join("out/login"), "secret").unwrap();
        fs::create_dir(dir.path().join("repo")).unwrap();
        let repo = dir.path().join("repo");
        symlink("../out", repo.join("way")).unwrap();
        for op in [
            json!({ "op": "read", "path": "way/login" }),
            json!({ "op": "write", "path": "way/login", "data": "" }),
            json!({ "op": "remove", "path": "way/login" }),
            json!({ "op": "chmod", "path": "way", "mode": 0 }),
        ] {
            assert_eq!(one(&repo, op.clone())["code"], "ELOOP", "{op}");
        }
        for path in ["../out/login", "/etc/passwd", "a/../../out", "", "."] {
            assert_eq!(one(&repo, json!({ "op": "read", "path": path }))["code"], "EINVAL", "{path}");
        }
        assert_eq!(one(&repo, json!({ "op": "read", "path": "way" })), json!({ "ok": true, "type": "link", "target": "../out" }));
        assert_eq!(one(&repo, json!({ "op": "format" }))["code"], "EINVAL");
        assert_eq!(fs::read_to_string(dir.path().join("out/login")).unwrap(), "secret");
    }

    #[test]
    fn stray_files_move_into_a_new_folder_and_leave_no_empty_ones() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("widgets/new/deep")).unwrap();
        fs::write(dir.path().join("widgets/new/deep/a"), "1").unwrap();
        fs::write(dir.path().join("widgets/b"), "2").unwrap();
        fs::create_dir_all(dir.path().join(".board/stray-r1")).unwrap();
        let first = one(dir.path(), json!({ "op": "stray", "paths": ["widgets/new/deep/a", "gone"], "into": ".board", "name": "stray-r1" }));
        assert_eq!(first["folder"], ".board/stray-r1-2", "never the folder that was there");
        assert_eq!((&first["moved"], &first["failed"]), (&json!(["widgets/new/deep/a"]), &json!([{ "path": "gone", "code": "ENOENT" }])));
        assert!(!dir.path().join("widgets/new").exists());
        let more = one(dir.path(), json!({ "op": "stray", "paths": ["widgets/b"], "into": ".board", "name": "stray-r1", "folder": first["folder"] }));
        assert_eq!(more["folder"], first["folder"]);
        assert_eq!(fs::read_to_string(dir.path().join(".board/stray-r1-2/widgets/b")).unwrap(), "2");
        fs::set_permissions(dir.path().join(".board/stray-r1-2"), fs::Permissions::from_mode(0o777)).unwrap();
        assert_eq!(one(dir.path(), json!({ "op": "stray", "paths": [], "into": ".board", "name": "x", "folder": first["folder"] }))["code"], "EPERM");
    }

    #[test]
    fn a_copy_replaces_nothing_and_brings_no_link() {
        let dir = tempfile::tempdir().unwrap();
        let (from, to) = (dir.path().join("template"), dir.path().join("repo"));
        fs::create_dir_all(from.join("bin")).unwrap();
        fs::create_dir_all(&to).unwrap();
        fs::write(from.join("bin/board"), "new").unwrap();
        fs::set_permissions(from.join("bin/board"), fs::Permissions::from_mode(0o755)).unwrap();
        fs::write(from.join("README.md"), "theirs").unwrap();
        fs::write(from.join("skipped"), "").unwrap();
        symlink("/etc/passwd", from.join("link")).unwrap();
        fs::write(to.join("README.md"), "mine").unwrap();
        assert_eq!(one(&to, json!({ "op": "copyin", "from": from, "to": ".", "skipTop": ["skipped"], "groupWritable": true })), json!({ "ok": true }));
        assert_eq!(fs::read_to_string(to.join("README.md")).unwrap(), "mine");
        assert_eq!(fs::metadata(to.join("bin/board")).unwrap().permissions().mode() & 0o7777, 0o775);
        assert_eq!(fs::metadata(to.join("bin")).unwrap().permissions().mode() & 0o2070, 0o2070);
        assert!(!to.join("link").exists() && !to.join("skipped").exists());
    }

    #[test]
    fn notes_are_read_within_their_bounds_and_the_rest_is_named() {
        let dir = tempfile::tempdir().unwrap();
        let set = dir.path().join("memory/board");
        fs::create_dir_all(set.join("a/b")).unwrap();
        for (name, text) in [
            ("one.md", "1"),
            ("two.txt", "22"),
            ("big.md", "0123456789"),
            ("nul.md", "\0"),
            ("tool.js", ""),
            (".x.tmp", ""),
            (".check.json", "{}"),
            ("a/three.md", "3"),
            ("a/b/four.md", "4"),
        ] {
            fs::write(set.join(name), text).unwrap();
        }
        symlink("one.md", set.join("link.md")).unwrap();
        fs::write(set.join("turned\u{202e}.md"), "").unwrap();
        let found = one(dir.path(), json!({ "op": "notes", "path": "memory/board", "files": 10, "each": 5, "bytes": 100, "depth": 1 }));
        let paths = |of: &str| found[of].as_array().unwrap().iter().map(|file| file["path"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
        assert_eq!(paths("files"), ["a/three.md", "one.md", "two.txt"]);
        assert_eq!(
            found["left"],
            json!([
                { "path": "a/b", "why": "folder" }, { "path": "big.md", "why": "size" }, { "path": "link.md", "why": "link" }, { "path": "nul.md", "why": "text" }, { "path": "tool.js", "why": "kind" },
            ])
        );
        assert_eq!((&found["marks"], &found["more"]), (&json!(BASE64.encode("{}")), &json!(1)));
        assert_eq!(one(dir.path(), json!({ "op": "notes", "path": "memory/none", "files": 1, "each": 1, "bytes": 1, "depth": 1 }))["missing"], true);
    }

    #[test]
    fn the_notes_are_touched_only_in_the_runners_folder() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("memory")).unwrap();
        let me = rustix::process::geteuid().as_raw();
        let ask = |owner: u32, op: Value| answer(json!({ "root": dir.path(), "ops": [op], "memoryOwner": owner }).to_string().as_bytes()).unwrap().results.remove(0);
        let write = json!({ "op": "write", "path": "memory/note.md", "data": "" });
        assert_eq!(ask(me + 1, write.clone())["code"], "EPERM");
        assert_eq!(ask(me, write.clone()), json!({ "ok": true }));
        fs::remove_dir_all(dir.path().join("memory")).unwrap();
        assert_eq!(ask(me, write)["code"], "ENOENT", "it is never made on the way");
        let group = rustix::process::getegid().as_raw();
        let kept = ask(me, json!({ "op": "memory", "group": group, "notes": { "own": null, "read": "all" } }));
        assert_eq!((&kept["ok"], &kept["made"], &kept["moved"]), (&json!(true), &json!(true), &json!(0)));
    }
}

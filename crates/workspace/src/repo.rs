//! The repository's helper: whatever the runner reads or changes in the repository goes through it.
//!
//! The runner starts it as `work`, whose the repository is, so that it never acts there with its own rights. Every part of
//! every path is opened without following a link. A folder for the stray files of an assistant's run is made here, new, so
//! that nothing of it can have been prepared by that run. The notes in `memory/` are the runner's own and closed to `work`:
//! the runner gets at them by itself ([`crate::memory`]), with the same care for every path.
//!
//! One [`Request`] on standard input, one [`Results`] on standard output.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use rustix::io::Errno;
use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{Map, Value, json};

use crate::find::{self, Found, Type};
use crate::folder::{Folder, Kind, Writing};
use crate::memory::MEMORY;
use crate::refusal::{About as _, Refusal, Result};

/// The image's repository, in which `memory/` must be the runner's.
pub const REPO: &str = "/workspace";
/// The largest file that is read, and the largest request.
pub const MAX_READ: u64 = 64 << 20;
pub const MAX_REQUEST: u64 = 2 * MAX_READ;

/// The rights of a folder that is made on the way: the group's too, and what is in it keeps the group.
const SHARED_FOLDER: u32 = 0o2775;

#[derive(Debug, Serialize, Deserialize)]
pub struct Request {
    /// The repository, by its full path. It is trusted, and nothing below it is.
    pub root: String,
    pub ops: Vec<Value>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Results {
    pub results: Vec<Value>,
}

/// The bytes of a file, which JSON has in base64.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Data(pub Vec<u8>);

impl Serialize for Data {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&BASE64.encode(&self.0))
    }
}

impl<'de> Deserialize<'de> for Data {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        BASE64.decode(String::deserialize(deserializer)?).map(Self).map_err(D::Error::custom)
    }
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
    /// What is at paths of the form that [`crate::find`] knows, at most so much of each ([`FoundAll`]).
    Find { paths: Vec<String>, most: usize },
    /// Puts a file in its place; folders that are missing on the way are made.
    Write {
        path: String,
        #[serde(default)]
        data: Data,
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
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Read {
    Missing,
    File { data: Data, mode: u32, uid: u32, size: u64 },
    Link { target: String },
    Dir,
    Other,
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
pub struct FoundAll {
    pub found: Vec<Found>,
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
pub(crate) fn if_there<T>(result: Result<T>) -> Result<Option<T>> {
    match result {
        Err(refusal) if refusal.is("ENOENT") => Ok(None),
        result => result.map(Some),
    }
}

/// The files below a folder that is trusted.
pub(crate) struct Repo {
    root: Folder,
    /// Whose `memory/` must be for anything below it to be touched; None for a user who does not get into it.
    memory_owner: Option<u32>,
}

impl Repo {
    pub(crate) fn new(root: Folder, memory_owner: Option<u32>) -> Self {
        Self { root, memory_owner }
    }

    /// Carries out operations one after another, each whatever came of the one before.
    pub(crate) fn answer(&self, ops: Vec<Value>) -> Results {
        let carry_out = |op: Value| {
            let shown = format!("{op:.80}");
            let op = serde_json::from_value(op).map_err(|error| Refusal::new("EINVAL", format!("a bad operation: {error} ({shown})")))?;
            self.carry_out(op)
        };
        let result = |op| match carry_out(op) {
            Ok(Value::Object(mut answer)) => {
                answer.insert("ok".into(), true.into());
                Value::Object(answer)
            }
            Ok(other) => json!({ "ok": true, "answer": other }),
            Err(refusal) => Value::Object(Map::from_iter([("ok".into(), false.into()), ("code".into(), refusal.code.into()), ("message".into(), refusal.message.into())])),
        };
        Results { results: ops.into_iter().map(result).collect() }
    }

    fn carry_out(&self, op: Op) -> Result<Value> {
        let answer = |value: Result<Value, serde_json::Error>| value.map_err(|error| Refusal::new("EIO", error.to_string()));
        let done = |done: Result<()>| done.map(|()| json!({}));
        match op {
            Op::Read { path, max } => answer(serde_json::to_value(self.read(&path, max.unwrap_or(MAX_READ).min(MAX_READ)).about(&path)?)),
            Op::Stat { path } => answer(serde_json::to_value(self.stat(&path).about(&path)?)),
            Op::List { path } => answer(serde_json::to_value(self.list(&path).about(&path)?)),
            Op::Find { paths, most } => answer(serde_json::to_value(FoundAll { found: find::in_folder(&self.root, &paths, most)? })),
            Op::Stray { paths, into, name, folder } => answer(serde_json::to_value(self.stray(&paths, &into, &name, folder.as_deref()).about(&into)?)),
            Op::Write { path, data, mode, dir_mode } => done(self.write(&path, &data.0, mode.unwrap_or(0o664), dir_mode.unwrap_or(SHARED_FOLDER)).about(&path)),
            Op::Remove { path, recursive } => done(self.remove(&path, recursive).about(&path)),
            Op::Mkdir { path, mode } => done(parts(&path).and_then(|parts| self.enter(&parts, Some(mode.unwrap_or(SHARED_FOLDER)))).map(drop).about(&path)),
            Op::Symlink { path, target } => done(self.symlink(&path, &target).about(&path)),
            Op::Chmod { path, mode } => done(self.chmod(&path, mode).about(&path)),
        }
    }

    /// The folder at this path.
    pub(crate) fn folder(&self, path: &str) -> Result<Folder> {
        self.enter(&parts(path)?, None)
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
        Ok(Read::File { mode: open.entry.mode(), uid: open.entry.uid(), size: data.len() as u64, data: Data(data) })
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

    /// Writes a file with these rights, and gives others to the folders that are missing on the way.
    pub(crate) fn write(&self, path: &str, data: &[u8], mode: u32, folders: u32) -> Result<()> {
        let (way, name) = way(path)?;
        self.enter(&way, Some(folders))?.write(name, data, Writing { mode: mode & 0o7777, synced: false, over_folder: false })
    }

    pub(crate) fn remove(&self, path: &str, recursive: bool) -> Result<()> {
        let (way, name) = way(path)?;
        let Some(folder) = if_there(self.enter(&way, None))? else { return Ok(()) };
        match folder.look(name)? {
            Some(entry) if entry.is_folder() && !recursive => Ok(folder.remove_empty(name)?),
            _ => folder.remove(name).map(drop),
        }
    }

    fn symlink(&self, path: &str, target: &str) -> Result<()> {
        if target.is_empty() || target.contains('\0') {
            return Err(Refusal::new("EINVAL", "a link needs a target"));
        }
        let (way, name) = way(path)?;
        Ok(self.enter(&way, Some(SHARED_FOLDER))?.make_link(name, target)?)
    }

    fn chmod(&self, path: &str, mode: u32) -> Result<()> {
        let (way, name) = way(path)?;
        let folder = self.enter(&way, None)?;
        match folder.look(name)?.map(|entry| entry.kind()) {
            None => return Err(Errno::NOENT.into()),
            Some(Kind::Link) => return Err(Refusal::new("ELOOP", "it is a symbolic link")),
            Some(Kind::Folder) => folder.enter(name)?.set_mode(mode & 0o7777)?,
            Some(_) => rustix::fs::fchmod(folder.open_file(name)?.file, rustix::fs::Mode::from_raw_mode(mode & 0o7777))?,
        }
        Ok(())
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

/// What the helper answers to a request; `Err` when it is none.
pub fn answer(request: &[u8]) -> Result<Results, String> {
    let request: Request = serde_json::from_slice(request).map_err(|error| error.to_string())?;
    if !request.root.starts_with('/') {
        return Err("a request needs an absolute \"root\" and a list of \"ops\"".to_owned());
    }
    let root = Folder::trusted(&request.root).map_err(|error| format!("{}: {}", request.root, Refusal::from(error)))?;
    Ok(Repo::new(root, None).answer(request.ops))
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
}

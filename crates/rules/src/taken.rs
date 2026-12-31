//! A tile that goes from one board to another: from the library, from a gallery, from the hub's board into a
//! workspace, or as a new version of a tile that came so. A take writes its page, its `widget.json` and the
//! scripts that names, and nothing else; every other file of the tile's folder is the person's and counts for
//! nothing here.
//!
//! What came from somebody else is never run or shown to be judged. It is judged by its form, and what an update
//! would change is told in hashes, names and numbers ([`Facts`]).

pub mod merged;

use std::collections::{BTreeMap, BTreeSet};
use std::sync::LazyLock;

use regex::Regex;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::hash::{Sha256, sha256};
use crate::json::{self, whole};
use crate::manifest::{Kind, TakenFrom};
use crate::secrets::is_variable;
use crate::text::{first_units, is_space, trim, units};

/// A take has at most so many files: the page, the manifest and a script of each kind.
const FILES_MAX: usize = 5;
pub const FILE_MAX_BYTES: usize = 256 * 1024;
/// All files of a take together.
pub const MAX_BYTES: usize = 512 * 1024;
/// The name of whoever a tile is from.
const BY_MAX: usize = 120;

pub const PAGE: &str = "index.html";
pub const MANIFEST: &str = "widget.json";
/// What an entry of the library has besides: contents that somebody made up, for its preview, and instructions for the
/// assistant.
pub const EXAMPLE: &str = "example.json";
pub const PLAYBOOK: &str = "playbook.md";

/// A file of a tile: its name in the tile's folder, and its text.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "LibraryFile")]
pub struct File {
    pub path: String,
    pub content: String,
}

/// What a script of a tile is for, which its name says: `refresh.py`, `connect.mjs`, `job.sh`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "ScriptKind")]
pub enum Script {
    Refresh,
    Connect,
    Job,
}

impl Script {
    /// What the file of this name is for; `None` when it is no script.
    pub fn named(file: &str) -> Option<Self> {
        let (kind, ending) = file.split_once('.')?;
        let ending = (1..=8).contains(&ending.len()) && ending.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit());
        match kind {
            "refresh" if ending => Some(Self::Refresh),
            "connect" if ending => Some(Self::Connect),
            "job" if ending => Some(Self::Job),
            _ => None,
        }
    }

    /// The script of this kind that a command of `widget.json` runs (`./refresh.mjs --all`).
    pub fn in_command(self, command: &str) -> Option<&str> {
        let first = trim(command).split(is_space).next()?;
        let file = first.strip_prefix("./").unwrap_or(first);
        (Self::named(file) == Some(self)).then_some(file)
    }

    fn name(self) -> &'static str {
        match self {
            Self::Refresh => "refresh",
            Self::Connect => "connect",
            Self::Job => "job",
        }
    }
}

/// Whether a take writes a file of this name.
pub fn is_file(name: &str) -> bool {
    matches!(name, PAGE | MANIFEST) || Script::named(name).is_some()
}

/// Whether an entry of the library, or a copy prepared for it, may have a file of this name.
pub fn is_entry_file(name: &str) -> bool {
    is_file(name) || matches!(name, EXAMPLE | PLAYBOOK)
}

/// The files of a tile that a take writes, by their names.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tile {
    files: Vec<File>,
}

impl Tile {
    /// What somebody else's tile brings, whole, or why it is not taken: only the files of a take, each once and
    /// within the limits, a page and a manifest among them, exactly the scripts that the manifest names, and
    /// nothing in the manifest that a tile from elsewhere may not have.
    ///
    /// A manifest may name a project only where `vouched` takes the name: whether that project of packages
    /// goes with the tile is what the caller has on record, and never what the files say.
    pub fn read(files: Vec<File>, vouched: impl Fn(&str) -> bool) -> Result<Self, String> {
        if !(1..=FILES_MAX).contains(&files.len()) {
            return Err(format!("a take has 1 to {FILES_MAX} files"));
        }
        let mut seen = BTreeSet::new();
        for File { path, content } in &files {
            if !is_file(path) {
                return Err(format!("\"{}\" is not a file a taken widget may have (index.html, widget.json, refresh.*, connect.* or job.*)", first_units(path, 80)));
            }
            if !seen.insert(path.as_str()) {
                return Err(format!("{path} is there twice"));
            }
            check_size(path, content)?;
        }
        check_sizes(files.iter().map(|file| file.content.as_str()))?;
        if !seen.contains(PAGE) || !seen.contains(MANIFEST) {
            return Err("a take needs index.html and widget.json".into());
        }
        let tile = Self::of_folder(files);
        tile.check_scripts(&judge_manifest(tile.text(MANIFEST).unwrap_or_default(), vouched)?)?;
        Ok(tile)
    }

    /// Of the files in a tile's folder, those that a take writes, as they are.
    pub fn of_folder(files: impl IntoIterator<Item = File>) -> Self {
        let mut files: Vec<_> = files.into_iter().filter(|file| is_file(&file.path)).collect();
        files.sort_by(|a, b| a.path.cmp(&b.path));
        Self { files }
    }

    pub fn files(&self) -> &[File] {
        &self.files
    }

    /// Whether there is a script among them, which only a workspace can run.
    pub fn has_script(&self) -> bool {
        self.scripts().next().is_some()
    }

    /// The hash of the files. The record of where a tile came from, `from` in its manifest, holds the hash itself
    /// and so does not count: a tile whose hash is the one in its record is as it was taken.
    pub fn hash(&self) -> Sha256 {
        let mut all = Vec::new();
        for File { path, content } in &self.files {
            let bare = if path == MANIFEST { without_from(content) } else { None };
            let text = bare.as_ref().unwrap_or(content);
            all.extend_from_slice(format!("{path}\0{}\0", text.len()).as_bytes());
            all.extend_from_slice(text.as_bytes());
        }
        Sha256::of(all)
    }

    /// The same with a record of where it is from, which says besides what these files are ([`Self::hash`]): what a take
    /// writes. `None` without a manifest that is one.
    pub fn recorded(mut self, mut from: TakenFrom) -> Option<Self> {
        from.by = first_units(&from.by, BY_MAX).to_owned();
        from.hash = Some(self.hash().into());
        let file = self.files.iter_mut().find(|file| file.path == MANIFEST)?;
        let mut manifest = object(&file.content).ok()?;
        manifest.shift_remove("from");
        manifest.insert("from".to_owned(), serde_json::to_value(from).ok()?);
        file.content = written(manifest);
        Some(self)
    }

    /// What an update compares: of the tile as it is, and of the version it would get.
    pub fn facts(&self) -> Facts {
        let manifest = self.text(MANIFEST).and_then(|text| object(text).ok()).unwrap_or_default();
        let parts = ["refresh", "connect"].iter().filter_map(|part| manifest.get(*part));
        let jobs = manifest.get("jobs").and_then(Value::as_object).into_iter().flat_map(|jobs| jobs.values());
        let secrets = parts.chain(jobs).filter_map(|part| part.get("secrets")?.as_array()).flatten().filter_map(Value::as_str).filter(|name| is_variable(name));
        Facts {
            hash: self.hash().into(),
            page: self.text(PAGE).map(sha256),
            scripts: self.scripts().map(|file| (file.path.clone(), sha256(&file.content))).collect(),
            secrets: secrets.map(str::to_owned).collect(),
            hosts: hosts(self.scripts().map(|file| file.content.as_str())),
            project: manifest.get("project").and_then(Value::as_str).map(str::to_owned),
            data_version: manifest.get("dataVersion").and_then(whole).filter(|version| *version >= 1).unwrap_or(1),
        }
    }

    fn text(&self, name: &str) -> Option<&str> {
        self.files.iter().find(|file| file.path == name).map(|file| file.content.as_str())
    }

    fn scripts(&self) -> impl Iterator<Item = &File> {
        self.files.iter().filter(|file| Script::named(&file.path).is_some())
    }

    /// The scripts are exactly those that the manifest names; all jobs name the same one.
    fn check_scripts(&self, manifest: &Map<String, Value>) -> Result<(), String> {
        let mut named = Vec::new();
        let mut name = |script: String| {
            if self.text(&script).is_none() {
                return Err(format!("widget.json names {script}, which is not among the files"));
            }
            named.push(script);
            Ok(())
        };
        for kind in [Script::Refresh, Script::Connect] {
            if let Some(part) = manifest.get(kind.name()) {
                name(script_of(part, kind).ok_or_else(|| format!("widget.json's {0} names no {0}.* script", kind.name()))?)?;
            }
        }
        if let Some(jobs) = manifest.get("jobs") {
            let jobs = jobs.as_object().ok_or("widget.json's jobs is not an object of named jobs")?;
            let mut first = None;
            for (_, job) in json::entries(jobs) {
                let script = script_of(job, Script::Job).ok_or("a job of widget.json names no job.* script")?;
                if *first.get_or_insert_with(|| script.clone()) != script {
                    return Err("the jobs of widget.json name more than one job.* script".into());
                }
                name(script)?;
            }
        }
        match self.scripts().find(|file| !named.contains(&file.path)) {
            Some(File { path, .. }) => Err(format!("{path} is a script widget.json does not name")),
            None => Ok(()),
        }
    }
}

/// Why the page and the manifest of somebody else's tile on the hub's board are not written into a workspace:
/// they are judged as a take is, but the hub never has its scripts, and never takes a tile with a project.
pub(crate) fn judge_shown(page: Option<&str>, manifest: Option<&str>) -> Result<(), String> {
    let (Some(page), Some(manifest)) = (page, manifest) else { return Err("a tile from the library lacks index.html or widget.json".into()) };
    judge_manifest(manifest, |_| false)?;
    check_size(PAGE, page)?;
    check_size(MANIFEST, manifest)?;
    check_sizes([page, manifest])
}

fn check_size(path: &str, content: &str) -> Result<(), String> {
    if content.len() > FILE_MAX_BYTES { Err(format!("{path} is larger than 256 KB")) } else { Ok(()) }
}

fn check_sizes<'a>(contents: impl IntoIterator<Item = &'a str>) -> Result<(), String> {
    if contents.into_iter().map(str::len).sum::<usize>() > MAX_BYTES { Err("the files are larger than 512 KB together".into()) } else { Ok(()) }
}

/// The manifest of a tile from elsewhere, or what in it no such tile may have.
fn judge_manifest(text: &str, vouched: impl Fn(&str) -> bool) -> Result<Map<String, Value>, &'static str> {
    let manifest = object(text)?;
    let kind = Kind::of(&manifest);
    let has = |key: &str| manifest.contains_key(key);
    if has("queries") {
        return Err("widget.json declares queries, which an entry may not have");
    }
    if has("actions") {
        return Err("widget.json declares actions, which an entry may not have yet");
    }
    if has("intake") {
        return Err("widget.json declares a script that reads files (intake), which an entry may not have yet");
    }
    if kind == Kind::Embed || has("embed") {
        return Err("widget.json is an embed, which an entry cannot be");
    }
    if kind == Kind::Site || has("site") {
        return Err("widget.json is a site, which an entry cannot be");
    }
    if !kind.has_own_page() {
        return Err("widget.json is a tile without a page of its own, which an entry cannot be");
    }
    // It carries the word that it is made to know its people, never more.
    if manifest.get("people").is_some_and(|people| people != true) {
        return Err("widget.json says \"people\" other than true, which an entry may not");
    }
    let with_project = manifest.get("project").and_then(Value::as_str).is_some_and(vouched);
    if has("project") && !with_project {
        return Err("widget.json names a project that is not a project of packages that goes with it, which an entry may not");
    }
    if has("jobs") && !with_project {
        return Err("widget.json declares jobs, which only an entry with a project of packages may have");
    }
    Ok(manifest)
}

fn object(text: &str) -> Result<Map<String, Value>, &'static str> {
    match json::parse(text) {
        Ok(Value::Object(object)) => Ok(object),
        Ok(_) => Err("widget.json is not a JSON object"),
        Err(_) => Err("widget.json is not JSON"),
    }
}

/// The script that a part of a manifest names in its `command`, when it is of this kind.
fn script_of(part: &Value, kind: Script) -> Option<String> {
    kind.in_command(part.get("command")?.as_str()?).map(str::to_owned)
}

/// The manifest without the record of where the tile came from, written as a take writes it.
fn without_from(text: &str) -> Option<String> {
    let mut manifest = object(text).ok()?;
    manifest.shift_remove("from");
    Some(written(manifest))
}

fn written(manifest: Map<String, Value>) -> String {
    format!("{}\n", json::stringify_indented(&Value::Object(manifest)))
}

/// At most this many hosts are told.
const HOSTS_MAX: usize = 20;

/// The hosts that scripts name in an address (`http`, `https`, `ws`, `wss`), at most 20 of them.
pub fn hosts<'a>(scripts: impl IntoIterator<Item = &'a str>) -> BTreeSet<String> {
    static ADDRESS: LazyLock<Regex> = LazyLock::new(|| {
        let user = r#"(?:[[^\s\x{feff}/@"'`]\x{85}]{0,64}@)?"#;
        let host = r"\[[0-9a-fA-F:.]{2,45}\]|[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?";
        Regex::new(&format!(r"(?-u:\b)(?i-u:https?|wss?)://{user}({host})")).unwrap()
    });
    let mut hosts = BTreeSet::new();
    for found in scripts.into_iter().flat_map(|script| ADDRESS.captures_iter(script)) {
        hosts.insert(found[1].to_ascii_lowercase());
        if hosts.len() >= HOSTS_MAX {
            break;
        }
    }
    hosts
}

/// What an update compares of a tile. A workspace answers with it too, and what it sends is read only when
/// each part is of the form it has here.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", try_from = "Answered")]
pub struct Facts {
    /// The hash of the files ([`Tile::hash`]).
    pub hash: String,
    /// The page's hash.
    pub page: Option<String>,
    /// Each script by its name, with its hash.
    pub scripts: BTreeMap<String, String>,
    /// The secrets that the manifest names for its scripts.
    pub secrets: BTreeSet<String>,
    /// The hosts that the scripts name in an address.
    pub hosts: BTreeSet<String>,
    /// The project that the manifest names.
    pub project: Option<String>,
    pub data_version: i64,
}

/// [`Facts`] as somebody sent them. None of them may be left out.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Answered {
    hash: String,
    #[serde(deserialize_with = "Option::deserialize")]
    page: Option<String>,
    scripts: BTreeMap<String, String>,
    secrets: Vec<String>,
    hosts: Vec<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    project: Option<String>,
    data_version: Value,
}

impl TryFrom<Answered> for Facts {
    type Error = &'static str;

    fn try_from(Answered { hash, page, scripts, secrets, hosts, project, data_version }: Answered) -> Result<Self, Self::Error> {
        let is_hash = |text: &String| text.len() == 64 && text.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'));
        let is_host = |text: &String| (1..=253).contains(&text.len()) && text.bytes().all(|c| matches!(c, b'a'..=b'z' | b'0'..=b'9' | b'.' | b':' | b'[' | b']' | b'-'));
        let data_version = whole(&data_version).filter(|version| *version >= 1).ok_or("dataVersion is a whole number from 1")?;
        let fault = if !is_hash(&hash) || !page.iter().all(is_hash) || !scripts.values().all(is_hash) {
            "a hash is 64 hexadecimal digits"
        } else if scripts.len() > 8 || !scripts.keys().all(|name| Script::named(name).is_some()) {
            "scripts are at most 8 of a tile's scripts"
        } else if secrets.len() > 64 || !secrets.iter().all(|name| is_variable(name)) {
            "secrets are at most 64 names of secrets"
        } else if hosts.len() > HOSTS_MAX || !hosts.iter().all(is_host) {
            "hosts are at most 20 names of hosts"
        } else if project.as_ref().is_some_and(|project| units(project) > 64) {
            "a project's name has at most 64 characters"
        } else {
            return Ok(Self { hash, page, scripts, secrets: secrets.into_iter().collect(), hosts: hosts.into_iter().collect(), project, data_version });
        };
        Err(fault)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn file(path: &str, content: impl Into<String>) -> File {
        File { path: path.into(), content: content.into() }
    }

    /// A page and a manifest with these fields, and further files.
    fn files(fields: Value, more: &[(&str, &str)]) -> Vec<File> {
        let mut manifest = json!({ "version": 1, "title": "T", "size": { "w": 4, "h": 3 } });
        manifest.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
        let mut files = vec![file(PAGE, "<p>hi</p>"), file(MANIFEST, manifest.to_string())];
        files.extend(more.iter().map(|(path, content)| file(path, *content)));
        files
    }

    /// Why a tile is not taken where a project `coach` goes with it.
    fn fault(files: Vec<File>) -> Option<String> {
        Tile::read(files, |name| name == "coach").err()
    }

    #[test]
    fn takes_a_page_its_manifest_and_the_scripts_it_names() {
        assert_eq!(fault(files(json!({}), &[])), None);
        assert_eq!(
            fault(files(
                json!({ "people": true, "refresh": { "command": " ./refresh.mjs --all " }, "connect": { "command": "connect.py" } }),
                &[("refresh.mjs", "x"), ("connect.py", "y")]
            )),
            None
        );
        let job = ("job.py", "print(1)");
        assert_eq!(fault(files(json!({ "project": "coach" }), &[])), None);
        assert_eq!(fault(files(json!({ "project": "coach", "jobs": { "a": { "command": "./job.py sync" }, "b": { "command": "job.py report", "every": "1d" } } }), &[job])), None);
        assert_eq!(
            fault(files(json!({ "project": "coach", "refresh": { "command": "./refresh.mjs" }, "jobs": { "a": { "command": "./job.py" } } }), &[("refresh.mjs", "x"), job])),
            None
        );
    }

    #[test]
    fn refuses_what_a_tile_from_elsewhere_may_not_be() {
        let job = ("job.py", "print(1)");
        let refresh = ("refresh.mjs", "x");
        for (fields, more, why) in [
            (json!({ "queries": { "a": { "sql": "select 1" } } }), vec![], "queries"),
            (json!({ "project": "coach", "queries": {} }), vec![], "queries"),
            (json!({ "actions": { "command": "./action.mjs" } }), vec![], "actions"),
            (json!({ "intake": {} }), vec![], "reads files"),
            (json!({ "kind": "embed" }), vec![], "an embed"),
            (json!({ "embed": { "url": "https://example.org" } }), vec![], "an embed"),
            (json!({ "kind": "site", "site": "x" }), vec![], "a site"),
            (json!({ "kind": "memory" }), vec![], "without a page"),
            (json!({ "people": false }), vec![], "\"people\""),
            (json!({ "project": "other" }), vec![], "names a project"),
            (json!({ "project": 1 }), vec![], "names a project"),
            (json!({ "jobs": { "a": { "command": "./job.py" } } }), vec![job], "declares jobs"),
            (json!({}), vec![refresh], "refresh.mjs is a script widget.json does not name"),
            (json!({ "project": "coach" }), vec![job], "job.py is a script widget.json does not name"),
            (json!({ "refresh": { "command": "./refresh.mjs" } }), vec![], "names refresh.mjs, which is not among the files"),
            (json!({ "refresh": { "command": "./connect.mjs" } }), vec![("connect.mjs", "x")], "refresh names no refresh.* script"),
            (json!({ "connect": true }), vec![], "connect names no connect.* script"),
            (json!({ "project": "coach", "jobs": [] }), vec![], "not an object of named jobs"),
            (json!({ "project": "coach", "jobs": { "a": { "command": "./job.py" } } }), vec![], "names job.py, which is not among the files"),
            (
                json!({ "project": "coach", "refresh": { "command": "./refresh.mjs" }, "jobs": { "a": { "command": "./refresh.mjs" } } }),
                vec![refresh],
                "a job of widget.json names no job.* script",
            ),
            (json!({ "project": "coach", "jobs": { "a": { "command": "./job.py" }, "b": { "command": "./job.sh" } } }), vec![job, ("job.sh", "x")], "more than one job.* script"),
            (json!({}), vec![("../x", "x")], "\"../x\" is not a file"),
            (json!({}), vec![("example.json", "{}")], "\"example.json\" is not a file"),
            (json!({}), vec![(PAGE, "x")], "index.html is there twice"),
        ] {
            let found = fault(files(fields.clone(), &more)).unwrap_or_default();
            assert!(found.contains(why), "{fields}: {found:?}");
        }
        assert_eq!(fault(vec![]).unwrap(), "a take has 1 to 5 files");
        assert_eq!(fault(vec![file(PAGE, "x")]).unwrap(), "a take needs index.html and widget.json");
        assert_eq!(fault(vec![file(PAGE, "x"), file(MANIFEST, "{")]).unwrap(), "widget.json is not JSON");
        assert_eq!(fault(vec![file(PAGE, "x"), file(MANIFEST, "[]")]).unwrap(), "widget.json is not a JSON object");
    }

    #[test]
    fn a_tile_has_its_sizes() {
        let manifest = || file(MANIFEST, r#"{ "refresh": { "command": "./refresh.sh" } }"#);
        let sized = |page: usize, script: usize| fault(vec![file(PAGE, "x".repeat(page)), manifest(), file("refresh.sh", "ä".repeat(script / 2))]);
        assert_eq!(sized(FILE_MAX_BYTES, FILE_MAX_BYTES - 100), None);
        assert_eq!(sized(FILE_MAX_BYTES + 1, 0).unwrap(), "index.html is larger than 256 KB");
        assert_eq!(sized(1, FILE_MAX_BYTES + 2).unwrap(), "refresh.sh is larger than 256 KB");
        assert_eq!(sized(FILE_MAX_BYTES, FILE_MAX_BYTES).unwrap(), "the files are larger than 512 KB together");
    }

    #[test]
    fn a_file_says_by_its_name_what_it_is() {
        assert_eq!(Script::named("job.py"), Some(Script::Job));
        for name in ["refresh", "refresh.", "refresh.PY", "refresh.tar.gz", "refresh.123456789", "x/refresh.py", "index.html"] {
            assert_eq!(Script::named(name), None, "{name}");
        }
        assert!(is_file("widget.json") && !is_file("playbook.md") && is_entry_file("playbook.md") && is_entry_file("connect.sh") && !is_entry_file("notes.md"));
    }

    #[test]
    fn the_hash_is_of_the_taken_files_without_the_record() {
        let tile = files(json!({ "dataVersion": 2 }), &[("refresh.mjs", "x")]);
        let hash = |files: &[File]| Tile::of_folder(files.to_vec()).hash().to_string();
        let mut recorded =
            files(json!({ "dataVersion": 2, "from": { "entry": "le_aaaaaaaaaaaa", "version": 1, "by": "Alice Example" } }), &[("refresh.mjs", "x"), ("notes.md", "mine")]);
        recorded.reverse();
        assert_eq!(hash(&recorded), hash(&tile));
        let mut changed = tile.clone();
        changed[0].content.push(' ');
        assert_ne!(hash(&changed), hash(&tile));
        let taken = Tile::of_folder(recorded).recorded(TakenFrom::new("st_todo", 3, "ü".repeat(130))).unwrap();
        assert_eq!(*taken.hash(), hash(&tile));
        let from = json::parse(taken.text(MANIFEST).unwrap()).unwrap()["from"].clone();
        assert_eq!(from, json!({ "entry": "st_todo", "version": 3, "by": "ü".repeat(120), "hash": hash(&tile) }));
        // As the hub of today reckons it.
        assert_eq!(hash(&[file(PAGE, "<p>ü</p>\n"), file(MANIFEST, r#"{"b":1.0,"2":"x","from":{},"1":[]}"#)]), "cb3daa01969adb1e67a4271bfb7bec5d7a718731b4d0d8553fabdf3b8fa499a2");
    }

    #[test]
    fn tells_what_an_update_compares() {
        let fields = json!({ "dataVersion": 3, "project": "coach", "refresh": { "command": "./refresh.mjs", "secrets": ["B_KEY", "b", 1] }, "jobs": { "a": { "secrets": ["A_KEY", "B_KEY"] } } });
        let tile = Tile::of_folder(files(fields, &[("refresh.mjs", "fetch('https://api.example.org/x')"), ("notes.md", "http://no.example.org")]));
        let facts = tile.facts();
        assert_eq!(facts.page, Some(sha256("<p>hi</p>")));
        assert_eq!(facts.scripts.keys().collect::<Vec<_>>(), ["refresh.mjs"]);
        assert_eq!(facts.secrets.iter().collect::<Vec<_>>(), ["A_KEY", "B_KEY"]);
        assert_eq!(facts.hosts.iter().collect::<Vec<_>>(), ["api.example.org"]);
        assert_eq!((facts.project.as_deref(), facts.data_version), (Some("coach"), 3));
        assert_eq!(serde_json::from_value::<Facts>(serde_json::to_value(&facts).unwrap()).unwrap(), facts);
        // A folder without a manifest that can be read has facts as well.
        let bare = Tile::of_folder([file(MANIFEST, "{")]).facts();
        assert_eq!((bare.page, bare.project, bare.data_version), (None, None, 1));
    }

    #[test]
    fn takes_no_answer_that_holds_anything_but_facts() {
        let facts = serde_json::to_value(Tile::of_folder(files(json!({}), &[("refresh.mjs", "x")])).facts()).unwrap();
        for (field, value) in [
            ("hash", json!("x")),
            ("hash", json!(null)),
            ("page", json!("A".repeat(64))),
            ("scripts", json!({ "index.html": "a".repeat(64) })),
            ("scripts", json!({ "job.py": "a" })),
            ("secrets", json!(["path"])),
            ("hosts", json!(["Example.org"])),
            ("hosts", json!([""])),
            ("project", json!("x".repeat(65))),
            ("dataVersion", json!(0)),
            ("dataVersion", json!("1")),
        ] {
            let mut answer = facts.clone();
            answer[field] = value;
            assert!(serde_json::from_value::<Facts>(answer.clone()).is_err(), "{answer}");
            answer.as_object_mut().unwrap().remove(field);
            assert!(serde_json::from_value::<Facts>(answer.clone()).is_err(), "{answer}");
        }
    }

    #[test]
    fn finds_the_hosts_of_addresses() {
        let scripts = [
            "fetch('https://API.open-meteo.com/v1/forecast?x=1')",
            "const u = `https://user:pw@example.org:8443/x`; ws://live.example.net/socket",
            "http://[::1]:9/ xhttp://no.example.org ftp://no.example.org",
        ];
        assert_eq!(hosts(scripts).into_iter().collect::<Vec<_>>(), ["[::1]", "api.open-meteo.com", "example.org", "live.example.net"]);
        let many: Vec<_> = (0..30).map(|n| format!("https://h{n}.example.org ")).collect();
        assert_eq!(hosts([many.concat().as_str(), "https://last.example.org"]).len(), HOSTS_MAX);
    }
}

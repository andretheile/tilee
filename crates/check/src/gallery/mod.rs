//! What a gallery has: ideas, which are whole tiles, and the projects of packages that these run. A gallery is a folder
//! of plain files, which anybody can serve:
//!
//! ```text
//! index.json                     everything there is, with the hash of each file
//! tiles/<name>/idea.json         what a card says of the idea, its version and its licence
//! tiles/<name>/…                 the files of the tile
//! projects/<name>/project.json   what the project is for, its main package and the hosts it reaches
//! projects/<name>/lock.txt       its packages, each at one version and with its hashes
//! looks.json                     all its looks, whole; a gallery that has no such file has no looks
//! looks/<name>.json              a look of a board: its values, what a card says of it, its version and its licence
//! ```
//!
//! A gallery is read from its [`Index`] and its [`Looks`]. The two are apart because a server from before there were looks
//! takes no index with a field that it does not know. Each thing in a gallery is judged alone, so one that is wrong keeps
//! nothing else from being shown. Whether a gallery has the project that an idea names is for whoever knows all of the
//! gallery to say.

mod idea;
mod look;
mod project;

use std::collections::{BTreeMap, HashSet};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tilee_rules::hash::Sha256;
use tilee_rules::json::{entries, parse, stringify, stringify_indented, whole};
use tilee_rules::names::TileName;
use tilee_rules::projects::{self, Lock};
use tilee_rules::said::Sentence;
use tilee_rules::{Language, say, taken, text};

use crate::copy::place;
use crate::problem::{Problem, Reason};

pub use idea::{Card, Idea};
pub use look::{After, Look, Looks};
pub use project::{About, Project};

/// Which rules judge. Whoever keeps a judgment judges anew what other rules than these had judged.
pub const RULES: i64 = 5;

/// The licence of all that is in the product's gallery, by the name that SPDX has for it.
pub const LICENCE: &str = "Apache-2.0";

/// Files by their names in the folder that they are in.
pub type Files = BTreeMap<String, Vec<u8>>;

/// What a gallery says it has.
#[derive(Clone, Debug, PartialEq)]
pub struct Index {
    pub ideas: Vec<Result<Listed, NotListed>>,
    pub projects: Vec<Result<Listed, NotListed>>,
}

/// An idea or a project, as the index of its gallery describes it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Listed {
    pub name: String,
    /// It grows with every change.
    pub version: u32,
    /// What a card says of an idea. A project has none here.
    #[serde(flatten)]
    pub words: Option<Worded<Words>>,
    pub files: Vec<ListedFile>,
}

/// A file of something that is listed, by its name in the folder of that.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ListedFile {
    pub path: String,
    pub sha256: Sha256,
    pub size: usize,
}

/// Something in an index that is not described as it should be.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NotListed {
    /// Its name, if that is one.
    pub name: Option<String>,
    pub problems: Vec<Problem>,
}

/// Something said in English, and perhaps in German.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Worded<T> {
    pub en: T,
    #[serde(default = "Option::default", skip_serializing_if = "Option::is_none")]
    pub de: Option<T>,
}

impl<T> Worded<T> {
    /// It in this language, or in English.
    pub fn to(&self, language: Language) -> &T {
        self.de.as_ref().filter(|_| language == Language::De).unwrap_or(&self.en)
    }
}

/// What a card says of an idea.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "CardWords")]
pub struct Words {
    pub title: String,
    pub description: String,
}

/// What is wrong with a file that somebody wrote for a gallery, for that person and in English.
type Wrong = Vec<String>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Idea,
    Project,
}

const VERSION: &str = "\"version\" must be a whole number from 1";

impl Index {
    pub const FILE: &str = "index.json";
    pub const MAX_BYTES: usize = 1024 * 1024;
    const FORMAT: i64 = 1;
    const IDEAS_MAX: usize = 500;
    const PROJECTS_MAX: usize = 100;

    /// Reads an `index.json`. The error is for the administrator of a server that follows the gallery.
    pub fn read(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() > Self::MAX_BYTES {
            return Err("index.json is larger than 1 MB".into());
        }
        let value = std::str::from_utf8(bytes).ok().and_then(|text| parse(text).ok()).ok_or("index.json is not JSON in UTF-8")?;
        let form = || format!("index.json is not {{ \"format\": {}, \"ideas\": [...], \"projects\": [...] }}", Self::FORMAT);
        let fields = value.as_object().filter(|fields| other_field(fields, &["format", "ideas", "projects"]).is_none()).ok_or_else(form)?;
        let list = |name: &str| fields.get(name).unwrap_or(&Value::Null).as_array().ok_or_else(form);
        if fields.get("format").and_then(whole) != Some(Self::FORMAT) {
            return Err(form());
        }
        let ideas = list("ideas")?;
        let projects = if fields.get("projects").is_none_or(Value::is_null) { &Vec::new() } else { list("projects")? };
        for (all, what, max) in [(ideas, "ideas", Self::IDEAS_MAX), (projects, "projects", Self::PROJECTS_MAX)] {
            if all.len() > max {
                return Err(format!("index.json lists {} {what}; a hub takes at most {max} from one gallery", all.len()));
            }
        }
        Ok(Self { ideas: Kind::Idea.read_all(ideas)?, projects: Kind::Project.read_all(projects)? })
    }

    /// The `index.json` of a gallery that has these.
    pub fn text(ideas: &[Listed], projects: &[Listed]) -> String {
        let all = |listed: &[Listed]| {
            let mut all: Vec<_> = listed.iter().map(Listed::with_addresses).collect();
            all.sort_by(|a, b| a.name.cmp(&b.name));
            json!(all)
        };
        let index = json!({ "format": Self::FORMAT, "ideas": all(ideas), "projects": all(projects) });
        format!("{}\n", stringify_indented(&index))
    }
}

impl Listed {
    /// Where a file of it is, below the address of its gallery.
    #[must_use]
    pub fn address(&self, file: &str) -> String {
        self.kind().address(&self.name, file)
    }

    /// The bytes of its files.
    #[must_use]
    pub fn size(&self) -> usize {
        self.files.iter().map(|file| file.size).sum()
    }

    /// What tells it from every other state of itself.
    #[must_use]
    pub fn digest(&self) -> Sha256 {
        let mut all = json!({ "name": self.name, "version": self.version });
        if let Some(words) = &self.words {
            all["en"] = json!(words.en);
            all["de"] = json!(words.de);
        }
        all["files"] = self.files.iter().map(|file| json!([file.path, file.sha256, file.size])).collect();
        Sha256::of(stringify(&all))
    }

    /// What is wrong with it for whoever has this version of it already.
    #[must_use]
    pub fn older_than(&self, version: u32) -> Option<Problem> {
        let (file, sentence) = match self.kind() {
            _ if self.version >= version => return None,
            Kind::Idea => (Card::FILE, say!("gallery.problem.version_lower", listed = version, version = self.version)),
            Kind::Project => (Project::FILE, say!("gallery.problem.project_version_lower", listed = version, version = self.version)),
        };
        Some(Problem::new(file, None, Reason::Version, sentence))
    }

    fn kind(&self) -> Kind {
        if self.words.is_some() { Kind::Idea } else { Kind::Project }
    }

    fn with_addresses(&self) -> Self {
        let files = self.files.iter().map(|file| ListedFile { path: self.address(&file.path), ..file.clone() });
        Self { files: files.collect(), ..self.clone() }
    }

    /// The texts of its files among those that came. Each has to be the very one that is listed.
    fn texts(&self, mut files: Files) -> (Texts, Vec<Problem>) {
        let mut wrong = Vec::new();
        let listed = self.files.iter().filter_map(|listed| {
            let (reason, sentence) = match files.remove(&listed.path) {
                None => (Reason::Missing, say!("gallery.problem.missing_file")),
                Some(bytes) if bytes.len() != listed.size || Sha256::of(&bytes) != listed.sha256 => (Reason::Hash, say!("gallery.problem.hash")),
                Some(bytes) => return Some((listed.path.clone(), bytes)),
            };
            wrong.push(Problem::new(&listed.path, None, reason, sentence));
            None
        });
        let texts = texts(listed.collect::<Vec<_>>(), &mut wrong);
        (texts, wrong)
    }

    fn read(kind: Kind, value: &Value) -> Result<Self, NotListed> {
        let name = value.get("name").and_then(Value::as_str).filter(|name| kind.is_name(name));
        Self::described(kind, name, value).map_err(|problem| NotListed { name: name.map(str::to_owned), problems: vec![kind.not_as_listed(Index::FILE, &problem)] })
    }

    fn described(kind: Kind, name: Option<&str>, value: &Value) -> Result<Self, String> {
        let a_kind = kind.a_kind();
        let fields = value.as_object().ok_or_else(|| format!("{a_kind} of the index must be an object"))?;
        let name = name.ok_or(match kind {
            Kind::Idea => "\"name\" must be an idea's name: lowercase letters, digits and hyphens, at most 40 characters",
            Kind::Project => "\"name\" must be a project's name: lowercase letters, digits and _, starting with a letter, at most 32 characters",
        })?;
        let known: &[&str] = if kind == Kind::Idea { &["name", "version", "files", "en", "de"] } else { &["name", "version", "files"] };
        if let Some(other) = other_field(fields, known) {
            return Err(format!("it has a field \"{other}\", which the index does not have for {a_kind}"));
        }
        let version = version(fields).ok_or(VERSION)?;
        let mut wrong = Wrong::new();
        let words = if kind == Kind::Idea { Worded::read(fields, Words::TITLE_MAX, &mut wrong) } else { None };
        if let Some(first) = wrong.into_iter().next() {
            return Err(first);
        }
        let mut files = Vec::new();
        let listed = fields.get("files").and_then(Value::as_array).filter(|files| kind.may_have(files.len()));
        for file in listed.ok_or(if kind == Kind::Idea { "\"files\" must list 1 to 8 files" } else { "\"files\" must list project.json and lock.txt" })? {
            let file = ListedFile::read(kind, name, file)?;
            if files.iter().any(|other: &ListedFile| other.path == file.path) {
                return Err(format!("{} is named twice", kind.address(name, &file.path)));
            }
            files.push(file);
        }
        if kind == Kind::Idea && !files.iter().any(|file| file.path == Card::FILE) {
            return Err("the files must include idea.json".into());
        }
        if kind == Kind::Idea && files.iter().filter(|file| file.path != Card::FILE).map(|file| file.size).sum::<usize>() > taken::MAX_BYTES {
            return Err("the files are larger together than an entry may be".into());
        }
        files.sort_by(|a, b| order(&a.path).cmp(&order(&b.path)));
        Ok(Self { name: name.to_owned(), version, words, files })
    }

    /// How an index has something with these files.
    fn of(name: &str, version: u32, words: Option<Worded<Words>>, files: &Files) -> Self {
        let mut files: Vec<_> = files.iter().map(|(path, bytes)| ListedFile { path: path.clone(), sha256: Sha256::of(bytes), size: bytes.len() }).collect();
        files.sort_by(|a, b| order(&a.path).cmp(&order(&b.path)));
        Self { name: name.to_owned(), version, words, files }
    }
}

impl ListedFile {
    fn read(kind: Kind, name: &str, value: &Value) -> Result<Self, String> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Written {
            path: String,
            sha256: String,
            size: Value,
        }
        let form = "each file is { \"path\", \"sha256\", \"size\" }";
        let Written { path, sha256, size } = Written::deserialize(value).map_err(|_| form)?;
        let size = whole(&size).ok_or(form)?;
        let (what, folder) = (kind.a_kind(), kind.address(name, ""));
        let shown = text::first_units(&path, 80);
        let file = path.strip_prefix(&folder).ok_or_else(|| format!("\"{shown}\" is not in its folder, {folder}"))?;
        let room = kind.room(file).ok_or_else(|| format!("\"{shown}\" is not a file {what} may have"))?;
        let sha256 = sha256.try_into().map_err(|_| format!("the sha256 of {path} must be 64 lowercase hexadecimal digits"))?;
        let size = usize::try_from(size).ok().filter(|size| *size <= room).ok_or_else(|| format!("{path} is larger than {what}'s file may be"))?;
        Ok(Self { path: file.to_owned(), sha256, size })
    }
}

impl Kind {
    fn a_kind(self) -> &'static str {
        match self {
            Self::Idea => "an idea",
            Self::Project => "a project",
        }
    }

    fn address(self, name: &str, file: &str) -> String {
        let folder = match self {
            Self::Idea => "tiles",
            Self::Project => "projects",
        };
        format!("{folder}/{name}/{file}")
    }

    fn is_name(self, name: &str) -> bool {
        match self {
            Self::Idea => TileName::try_from(name).is_ok(),
            Self::Project => projects::Name::try_from(name).is_ok(),
        }
    }

    /// Whether a folder may have so many files: `idea.json` and the seven of a tile, or both of a project.
    fn may_have(self, files: usize) -> bool {
        match self {
            Self::Idea => (1..=8).contains(&files),
            Self::Project => files == 2,
        }
    }

    /// The most bytes of a file of this name; none if a folder has no such file.
    fn room(self, file: &str) -> Option<usize> {
        match (self, file) {
            (Self::Idea, Card::FILE) => Some(16 * 1024),
            (Self::Idea, taken::PLAYBOOK) => Some(tilee_rules::playbook::MAX_BYTES),
            (Self::Idea, file) => taken::is_entry_file(file).then_some(taken::FILE_MAX_BYTES),
            (Self::Project, Project::FILE) => Some(8 * 1024),
            (Self::Project, Project::LOCK) => Some(Lock::MAX_BYTES),
            (Self::Project, _) => None,
        }
    }

    /// Reads all of one kind. A name that stands twice would leave open which of the two is meant.
    fn read_all(self, values: &[Value]) -> Result<Vec<Result<Listed, NotListed>>, String> {
        let all: Vec<_> = values.iter().map(|value| Listed::read(self, value)).collect();
        let mut names = HashSet::new();
        for name in all.iter().filter_map(|one| one.as_ref().map_or_else(|not| not.name.as_deref(), |listed| Some(&listed.name))) {
            if !names.insert(name) {
                return Err(format!("index.json lists {}{name} twice", if self == Self::Idea { "" } else { "the project " }));
            }
        }
        Ok(all)
    }

    /// The index says something else than what is there.
    fn not_as_listed(self, file: &str, problem: &str) -> Problem {
        let sentence = match self {
            Self::Idea => say!("gallery.problem.index", problem = problem),
            Self::Project => say!("gallery.problem.project_index", problem = problem),
        };
        Problem::new(file, None, Reason::Index, sentence)
    }

    /// The texts of a folder that no index describes.
    fn texts(self, name: &str, files: &Files) -> (Texts, Vec<Problem>) {
        let (no_name, no_file) = match self {
            Self::Idea => (say!("gallery.problem.name", name = text::first_units(name, 60)), say!("gallery.problem.not_allowed")),
            Self::Project => (say!("gallery.problem.project_name", name = text::first_units(name, 60)), say!("gallery.problem.project_files")),
        };
        let mut wrong = Vec::new();
        if !self.is_name(name) {
            wrong.push(Problem::new(".", None, Reason::Name, no_name));
        }
        let mut fitting = Vec::new();
        for (file, bytes) in files {
            match self.room(file) {
                None => wrong.push(Problem::new(&crate::problem::shown_name(file), None, Reason::NotAllowed, no_file.clone())),
                // What a playbook may be, its own rules say with the size that it has.
                Some(room) if bytes.len() > room && file != taken::PLAYBOOK => wrong.push(Problem::new(file, None, Reason::TooLarge, too_large(file, room))),
                Some(_) => fitting.push((file.clone(), bytes.clone())),
            }
        }
        let texts = texts(fitting, &mut wrong);
        (texts, wrong)
    }
}

/// Files that are text, by their names.
type Texts = BTreeMap<String, String>;

fn texts(files: impl IntoIterator<Item = (String, Vec<u8>)>, wrong: &mut Vec<Problem>) -> Texts {
    let mut texts = Texts::new();
    for (file, bytes) in files {
        match String::from_utf8(bytes) {
            Ok(text) => _ = texts.insert(file, text),
            Err(_) => wrong.push(Problem::new(&file, None, Reason::NotText, say!("library.problem.not_text"))),
        }
    }
    texts
}

fn too_large(file: &str, room: usize) -> Sentence {
    let kb = room / 1024;
    match file {
        Card::FILE => say!("gallery.problem.idea_json", problem = format!("it is larger than {kb} KB")),
        Project::FILE | Project::LOCK => say!("gallery.problem.project_too_large", kb = kb.to_string(), file = file),
        _ => say!("library.problem.too_large"),
    }
}

/// Where a file stands in a folder: first what the folder is, then the files of a tile in their order.
fn order(file: &str) -> (bool, (u8, &str)) {
    (!matches!(file, Card::FILE | Project::FILE), place(file))
}

fn version(fields: &Map<String, Value>) -> Option<u32> {
    fields.get("version").and_then(whole).filter(|version| (1..=1_000_000).contains(version)).and_then(|version| version.try_into().ok())
}

/// Whether a licence is named as SPDX does it.
fn is_licence(name: &str) -> bool {
    (1..=40).contains(&name.len()) && name.starts_with(|c: char| c.is_ascii_alphanumeric()) && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'+' | b'-'))
}

/// The first field that is none of these, as a message names it.
fn other_field(fields: &Map<String, Value>, known: &[&str]) -> Option<String> {
    let (name, _) = entries(fields).find(|(name, _)| !known.contains(&name.as_str()))?;
    Some(text::first_units(name, 40).to_owned())
}

impl Worded<Words> {
    fn read(fields: &Map<String, Value>, title_max: usize, wrong: &mut Wrong) -> Option<Self> {
        let mut read = |language: &str| fields.get(language).map(|value| Words::read(language, value, title_max, wrong));
        let (en, de) = (read("en"), read("de"));
        if en.is_none() {
            wrong.push("\"en\" is required: the card's title and description in English".into());
        }
        wrong.is_empty().then_some(Self { en: en.flatten()?, de: de.flatten() })
    }
}

impl Words {
    /// Of an idea.
    const TITLE_MAX: usize = 80;
    const DESCRIPTION_MAX: usize = 500;

    fn read(language: &str, value: &Value, title_max: usize, wrong: &mut Wrong) -> Option<Self> {
        let Some(Self { title, description }) = value.as_object().filter(|fields| other_field(fields, &["title", "description"]).is_none()).map(|fields| {
            let text = |name| fields.get(name).and_then(Value::as_str).unwrap_or_default().to_owned();
            Self { title: text("title"), description: text("description") }
        }) else {
            wrong.push(format!("\"{language}\" must be {{ \"title\", \"description\" }}"));
            return None;
        };
        for (field, text, max) in [("title", &title, title_max), ("description", &description, Self::DESCRIPTION_MAX)] {
            if text::trim(text).is_empty() || text::units(text) > max {
                wrong.push(format!("\"{language}\".{field} must be 1 to {max} characters"));
            } else if text::hides_beside_emoji(text) {
                wrong.push(format!("\"{language}\".{field} has a control character, one that changes the direction of text, or another that does not show"));
            }
        }
        Some(Self { title, description })
    }
}

#[cfg(test)]
mod tests;

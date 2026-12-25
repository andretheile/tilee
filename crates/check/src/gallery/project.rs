//! A project of a gallery: packages that tiles of the gallery run, as somebody's workspace sets them up.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_rules::json::{parse, stringify_indented};
use tilee_rules::projects::{Host, Hosts, Lock, Name, PackageName, Packages};
use tilee_rules::taken::File;
use tilee_rules::{Language, say, text};

use super::{Files, Kind, Listed, Texts, VERSION, Worded, Wrong, other_field, version};
use crate::private::private_lines;
use crate::problem::{MOST, Problem, Reason};

/// A project that is as it should be.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Project {
    pub about: About,
    /// Its `project.json`, as it came.
    pub about_text: String,
    pub packages: Packages,
}

/// What a `project.json` says.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct About {
    pub version: u32,
    /// The package whose commands the project has.
    pub package: PackageName,
    pub hosts: Hosts,
    pub purpose: Worded<String>,
}

impl Project {
    pub const FILE: &str = "project.json";
    pub const LOCK: &str = "lock.txt";

    /// Judges the files that came for a project which the index of a gallery lists.
    pub fn judge(listed: &Listed, files: Files) -> Result<Self, Vec<Problem>> {
        let (texts, wrong) = listed.texts(files);
        Self::read(texts, wrong, |about| {
            let differ = about.version != listed.version;
            differ.then(|| format!("its version is {}, and project.json says {}", listed.version, about.version))
        })
    }

    /// Judges a folder that no index describes yet, such as somebody proposes, and says how one would list it.
    pub fn of_folder(name: &str, files: &Files) -> Result<(Listed, Self), Vec<Problem>> {
        let (texts, wrong) = Kind::Project.texts(name, files);
        let project = Self::read(texts, wrong, |_| None)?;
        Ok((Listed::of(name, project.about.version, None, files), project))
    }

    /// What goes with a tile for this project, for somebody who speaks this language.
    #[must_use]
    pub fn for_tile(&self, name: Name, language: Language) -> crate::Project {
        crate::Project {
            name,
            packages: self.packages.clone(),
            hosts: self.about.hosts.clone(),
            purpose: self.about.purpose.to(language).clone(),
            gallery_version: Some(self.about.version),
        }
    }

    fn read(mut texts: Texts, mut wrong: Vec<Problem>, compared: impl FnOnce(&About) -> Option<String>) -> Result<Self, Vec<Problem>> {
        let not_accepted = |problem: &str| Problem::new(Self::FILE, None, Reason::ProjectJson, say!("gallery.problem.project_json", problem = problem));
        for file in [Self::FILE, Self::LOCK] {
            if !texts.contains_key(file) && !wrong.iter().any(|problem| problem.file == file) {
                wrong.push(Problem::new(file, None, Reason::Missing, say!("gallery.problem.project_files")));
            }
        }
        let about_text = texts.remove(Self::FILE);
        let about = about_text.as_deref().and_then(|text| About::read(text).map_err(|problems| wrong.extend(problems.iter().map(|problem| not_accepted(problem)))).ok());
        if let Some(problem) = about.as_ref().and_then(compared) {
            wrong.push(Kind::Project.not_as_listed(Self::FILE, &problem));
        }
        let lock = texts.remove(Self::LOCK).and_then(|text| {
            let lock = Lock::try_from(text);
            lock.map_err(|error| wrong.push(Problem::new(Self::LOCK, None, Reason::Lock, say!("gallery.problem.lock", problem = error.to_string())))).ok()
        });
        let packages = about.as_ref().zip(lock).and_then(|(about, lock)| {
            let packages = Packages::new(about.package.clone(), lock);
            packages.map_err(|error| wrong.push(not_accepted(&format!("\"package\" is {}, which is not a line of lock.txt", error.0)))).ok()
        });
        // The lock is not searched: each hash in it looks like a key.
        let about_text = about_text.unwrap_or_default();
        wrong.extend(private_lines(&[File { path: Self::FILE.into(), content: about_text.clone() }], &Value::Null));
        wrong.truncate(MOST);
        match (about, packages) {
            (Some(about), Some(packages)) if wrong.is_empty() => Ok(Self { about, about_text, packages }),
            _ => Err(wrong),
        }
    }
}

impl About {
    const PURPOSE_MAX: usize = 300;

    /// The text of the `project.json` that says this.
    #[must_use]
    pub fn text(&self) -> String {
        format!("{}\n", stringify_indented(&json!(self)))
    }

    /// What a project is for, in this language. The error says what is wrong with it.
    pub fn purpose<'a>(language: &str, purpose: &'a str) -> Result<&'a str, String> {
        if text::trim(purpose).is_empty() || text::code_points(purpose) > Self::PURPOSE_MAX {
            Err(format!("\"purpose\".{language} must be 1 to {} characters", Self::PURPOSE_MAX))
        } else if purpose.contains(text::is_hidden) {
            Err(format!("\"purpose\".{language} has a control character, one that changes the direction of text, or another that does not show"))
        } else {
            Ok(purpose)
        }
    }

    fn read(text: &str) -> Result<Self, Wrong> {
        let value = parse(text).map_err(|error| vec![format!("it is not valid JSON: {error}")])?;
        let fields = value.as_object().ok_or_else(|| vec!["it must be an object".into()])?;
        let mut wrong = Wrong::new();
        if let Some(other) = other_field(fields, &["version", "package", "hosts", "purpose"]) {
            wrong.push(format!("it has a field \"{other}\", which project.json does not have"));
        }
        let version = version(fields);
        if version.is_none() {
            wrong.push(VERSION.into());
        }
        let package = fields.get("package").and_then(Value::as_str).and_then(|name| PackageName::try_from(name).ok());
        if package.is_none() {
            wrong.push("\"package\" must be the name of the main package, as a line of lock.txt names it".into());
        }
        let hosts = read_hosts(fields.get("hosts").unwrap_or(&Value::Null), &mut wrong);
        let purpose = read_purpose(fields.get("purpose").unwrap_or(&Value::Null), &mut wrong);
        match (version, package, purpose) {
            (Some(version), Some(package), Some(purpose)) if wrong.is_empty() => Ok(Self { version, package, hosts, purpose }),
            _ => Err(wrong),
        }
    }
}

fn read_hosts(value: &Value, wrong: &mut Wrong) -> Hosts {
    let Some(names) = value.as_array().filter(|hosts| hosts.len() <= Hosts::MAX) else {
        wrong.push(format!("\"hosts\" must be a list of at most {} hosts the project may reach (an empty list for none)", Hosts::MAX));
        return Hosts::default();
    };
    let mut hosts = Vec::new();
    for name in names {
        match read_host(name) {
            Ok(host) => hosts.push(host),
            Err(problem) => wrong.push(format!("\"hosts\": {problem}")),
        }
    }
    if names.iter().enumerate().any(|(at, name)| names[..at].contains(name)) {
        wrong.push("\"hosts\" names a host twice".into());
    }
    hosts.try_into().unwrap_or_default()
}

/// The last parts of names that stand for something else in every network, or for nothing: what everybody gets reaches
/// hosts that everybody has (RFC 2606, 6761, 6762, 7686, 8375, 9476, and what private networks use without one).
const PRIVATE: [&str; 14] = ["localhost", "local", "internal", "intranet", "lan", "home", "corp", "private", "test", "invalid", "example", "onion", "alt", "arpa"];

fn read_host(value: &Value) -> Result<Host, String> {
    let name = value.as_str().filter(|name| name.len() <= 253).ok_or("each host is a name of at most 253 characters")?;
    let shown = text::first_units(name, 60);
    if name.contains(':') || (!name.is_empty() && name.bytes().all(|b| b.is_ascii_digit() || b == b'.')) {
        return Err(format!("{shown} is an address; a project names the hosts it reaches by their names"));
    }
    let host = Host::try_from(name).map_err(|_| format!("{shown} is not a host's name: lowercase letters, digits, hyphens and dots, or *. before a name"))?;
    if host.rsplit('.').next().is_some_and(|last| PRIVATE.contains(&last)) {
        return Err(format!("{shown} is a name of a private network, of the machine itself or of a test; a project shared with everyone reaches public hosts only"));
    }
    Ok(host)
}

fn read_purpose(value: &Value, wrong: &mut Wrong) -> Option<Worded<String>> {
    let Some(fields) = value.as_object().filter(|fields| other_field(fields, &["en", "de"]).is_none()) else {
        wrong.push("\"purpose\" must be { \"en\": \"<what the project is for>\", \"de\": \"<the same in German>\" }, the German wanted".into());
        return None;
    };
    let mut read = |language: &str, value: &Value| {
        let purpose = About::purpose(language, value.as_str().unwrap_or_default());
        purpose.map(str::to_owned).map_err(|problem| wrong.push(problem)).ok()
    };
    let en = read("en", fields.get("en").unwrap_or(&Value::Null));
    let de = fields.get("de").and_then(|value| read("de", value));
    Some(Worded { en: en?, de })
}

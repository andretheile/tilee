//! A tile that its owner offers to others: what others would get, what its owner is shown before they say yes, and what
//! is wrong with it.

use std::collections::{BTreeSet, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tilee_rules::hash::{Sha256, sha256};
use tilee_rules::json::{parse, stringify};
use tilee_rules::manifest::Manifest;
use tilee_rules::problems::Problems;
use tilee_rules::projects::{Hosts, Name, Packages};
use tilee_rules::said::Sentence;
use tilee_rules::secrets::SecretName;
use tilee_rules::taken::{self, EXAMPLE, File, MANIFEST, PAGE, PLAYBOOK, Script};
use tilee_rules::{playbook, say, text};

use crate::cover::cover_warnings;
use crate::private::private_lines;
use crate::problem::{MOST, Problem, Reason, shown_name};

/// A tile as others would get it.
#[derive(Clone, Debug, PartialEq)]
pub struct Copy {
    /// Its page, its `widget.json`, an example of its contents, the scripts that its `widget.json` names, and instructions
    /// for the assistant, in this order.
    pub files: Vec<File>,
    /// Its `widget.json`, if that describes a tile.
    pub manifest: Option<Manifest>,
    /// Contents that somebody made up, for its preview.
    pub example: Value,
    pub title: String,
    pub description: String,
    /// The hosts that its scripts name.
    pub contacts: BTreeSet<String>,
    /// The secrets that its scripts ask for.
    pub wants_secrets: BTreeSet<String>,
    /// What it runs of its owner's projects, and brings along.
    pub project: Option<Project>,
    faults: Vec<Problem>,
}

/// A project of packages that goes with a tile, as its owner's record had it when they offered the tile.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(into = "WrittenProject")]
pub struct Project {
    pub name: Name,
    #[serde(flatten)]
    pub packages: Packages,
    pub hosts: Hosts,
    /// What it is for, in the words its owner agreed to.
    pub purpose: String,
    /// Its version in the gallery it is from.
    #[serde(rename = "galleryVersion", default)]
    pub gallery_version: Option<u32>,
}

/// The lock's hash is written down with it, for whoever reads the record without this crate.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WrittenProject {
    name: Name,
    #[serde(flatten)]
    packages: Packages,
    lock_sha256: Sha256,
    hosts: Hosts,
    purpose: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    gallery_version: Option<u32>,
}

impl From<Project> for WrittenProject {
    fn from(Project { name, packages, hosts, purpose, gallery_version }: Project) -> Self {
        Self { name, lock_sha256: packages.lock().sha256(), packages, hosts, purpose, gallery_version }
    }
}

/// Something that only the workspace can say, because the hub never gets it: a file that it left out, or the value of a
/// secret, which it took out.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Left {
    file: String,
    line: Option<u32>,
    reason: Reason,
    #[serde(skip_serializing_if = "Option::is_none")]
    secret: Option<SecretName>,
}

impl Left {
    /// What a workspace says it left out, as it sends that. What is not of the form is dropped.
    #[must_use]
    pub fn read(said: &Value) -> Vec<Self> {
        let said = said.as_array().map(Vec::as_slice).unwrap_or_default();
        said.iter().take(MOST).filter_map(Self::of).collect()
    }

    fn of(said: &Value) -> Option<Self> {
        use Reason::{Link, NotAllowed, NotText, SecretValue, TooLarge, TooLargeTotal};
        let file = shown_name(said.get("file")?.as_str()?);
        let reason = Reason::deserialize(said.get("reason")?).ok()?;
        let may_say = !file.is_empty() && matches!(reason, NotAllowed | TooLarge | TooLargeTotal | NotText | Link | SecretValue);
        let line = said.get("line").and_then(tilee_rules::json::whole).filter(|line| (1..=10_000_000).contains(line));
        let secret = said.get("secret").and_then(Value::as_str).filter(|_| reason == SecretValue).and_then(|name| name.try_into().ok());
        may_say.then_some(Self { file, line: line.and_then(|line| line.try_into().ok()), reason, secret })
    }

    fn problem(&self) -> Problem {
        let sentence = match self.reason {
            Reason::TooLarge => say!("library.problem.too_large"),
            Reason::TooLargeTotal => say!("library.problem.too_large_total"),
            Reason::NotText => say!("library.problem.not_text"),
            Reason::Link => say!("library.problem.link"),
            Reason::SecretValue => say!("library.problem.secret_value", secret = self.secret.as_deref().unwrap_or("?")),
            _ if self.file.ends_with('/') => say!("library.problem.folder"),
            _ => say!("library.problem.not_allowed"),
        };
        let line = self.line.filter(|_| self.reason == Reason::SecretValue);
        Problem::new(&self.file, line.map(|line| line as usize), self.reason, sentence)
    }
}

impl Copy {
    /// Reads a copy from the files that were made for it and what the workspace `left` out. `name` is what the tile is
    /// called when it does not say so itself.
    ///
    /// A tile may name a project of its owner's. `project` says what goes with the tile for it, or why it does not go:
    /// whoever asks has that on record, and no file of the tile decides it.
    #[must_use]
    pub fn read(given: Vec<File>, left: &[Left], name: &str, project: impl FnOnce(&Name) -> Result<Option<Project>, Sentence>) -> Self {
        let mut faults: Vec<_> = left.iter().map(Left::problem).collect();
        let mut files = Vec::new();
        let mut seen = HashSet::new();
        for File { path, content } in given {
            let path = shown_name(&path);
            if !seen.insert(path.clone()) {
                continue;
            }
            if !taken::is_entry_file(&path) {
                faults.push(Problem::new(&path, None, Reason::NotAllowed, say!("library.problem.not_allowed")));
            } else if content.len() > taken::FILE_MAX_BYTES {
                faults.push(Problem::new(&path, None, Reason::TooLarge, say!("library.problem.too_large")));
            } else {
                files.push(File { path, content });
            }
        }
        let Described { manifest, project, scripts } = Described::read(&files, project, &mut faults);
        files.retain(|file| {
            let belongs = Script::named(&file.path).is_none() || scripts.contains(&file.path);
            if !belongs {
                faults.push(Problem::new(&file.path, None, Reason::NotAllowed, say!("library.problem.not_named")));
            }
            belongs
        });
        files.sort_by(|a, b| place(&a.path).cmp(&place(&b.path)));

        let mut copy = Self {
            title: manifest.as_ref().map(|manifest| text::trim(&manifest.title)).filter(|title| !title.is_empty()).unwrap_or(name).to_owned(),
            description: manifest.as_ref().and_then(|manifest| manifest.description.as_deref()).map(text::trim).unwrap_or_default().to_owned(),
            contacts: taken::hosts(files.iter().filter(|file| Script::named(&file.path).is_some()).map(|file| file.content.as_str())),
            wants_secrets: manifest.as_ref().map(secrets).unwrap_or_default(),
            files,
            manifest,
            example: Value::Null,
            project,
            faults,
        };
        copy.judge_files();
        copy
    }

    /// What is wrong with its files besides what its `widget.json` says.
    fn judge_files(&mut self) {
        let mut found = Vec::new();
        if self.size() > taken::MAX_BYTES && !self.faults.iter().any(|fault| fault.reason == Reason::TooLargeTotal) {
            found.push(Problem::new(".", None, Reason::TooLargeTotal, say!("library.problem.too_large_total")));
        }
        for (file, sentence) in
            [(PAGE, say!("library.problem.missing_index")), (MANIFEST, say!("library.problem.missing_widget_json")), (EXAMPLE, say!("library.problem.missing_example"))]
        {
            if self.file(file).is_none() && !self.faults.iter().any(|fault| fault.file == file) {
                found.push(Problem::new(file, None, Reason::Missing, sentence));
            }
        }
        match self.file(EXAMPLE).map(parse) {
            Some(Ok(example)) => self.example = example,
            Some(Err(error)) => found.push(no_json(EXAMPLE, &error)),
            None => {}
        }
        for problem in self.file(PLAYBOOK).map(playbook::problems).unwrap_or_default() {
            found.push(Problem::new(PLAYBOOK, problem.line, Reason::Playbook, say!("library.problem.playbook", problem = problem.fault.to_string())));
        }
        self.faults.extend(found);
    }

    /// The text of one of its files.
    #[must_use]
    pub fn file(&self, name: &str) -> Option<&str> {
        self.files.iter().find(|file| file.path == name).map(|file| file.content.as_str())
    }

    #[must_use]
    pub fn has_script(&self) -> bool {
        self.files.iter().any(|file| Script::named(&file.path).is_some())
    }

    /// The bytes of its files.
    #[must_use]
    pub fn size(&self) -> usize {
        self.files.iter().map(|file| file.content.len()).sum()
    }

    /// The hash of all that its owner is shown of it. With their yes they send it back, so that they say yes to nothing
    /// they did not see. It is kept with what is offered.
    #[must_use]
    pub fn hash(&self) -> String {
        let files: Vec<_> = self.files.iter().map(|file| [&file.path, &file.content]).collect();
        let mut shown = json!({
            "files": files,
            "title": self.title,
            "description": self.description,
            "contacts": self.contacts,
            "wantsSecrets": self.wants_secrets,
            "hasScript": self.has_script(),
        });
        if let Some(Project { name, packages, hosts, purpose, .. }) = &self.project {
            shown["project"] = json!([name, packages.main().name, packages.lock().sha256(), hosts, purpose]);
        }
        sha256(stringify(&shown))
    }

    /// Every line of its files that holds something private: an email address, something like a key, or a text that its
    /// owner has in the tile, whose contents `data` is. It reads every character, so it is worth remembering for as long
    /// as neither the copy nor the contents change.
    #[must_use]
    pub fn private_lines(&self, data: &Value) -> Vec<Problem> {
        private_lines(&self.files, data)
    }

    /// All that is wrong with it, by its files and their lines, and at most a hundred things: with any of them nobody
    /// else gets it. `private` is what [`Self::private_lines`] found.
    #[must_use]
    pub fn problems(&self, private: &[Problem]) -> Vec<Problem> {
        let mut all: Vec<_> = self.faults.iter().chain(private).collect();
        all.sort_by_key(|problem| (place(&problem.file), problem.line));
        all.into_iter().take(MOST).cloned().collect()
    }

    /// What would make it better. It is offered all the same.
    #[must_use]
    pub fn warnings(&self) -> Vec<Problem> {
        cover_warnings(self.file(PAGE).unwrap_or_default(), self.manifest.as_ref().map(|manifest| (manifest.size.w, manifest.size.h)))
    }
}

/// Where a file stands among those of a tile.
pub(crate) fn place(file: &str) -> (u8, &str) {
    let place = match file {
        PAGE => 0,
        MANIFEST => 1,
        EXAMPLE => 2,
        PLAYBOOK => 4,
        _ => 3,
    };
    (place, file)
}

/// The secrets that the scripts of a tile get.
fn secrets(manifest: &Manifest) -> BTreeSet<String> {
    let refresh = manifest.refresh.iter().flat_map(|refresh| &refresh.secrets);
    let connect = manifest.connect.iter().flat_map(|connect| &connect.secrets);
    let jobs = manifest.jobs.values().flat_map(|job| &job.secrets);
    refresh.chain(connect).chain(jobs).map(|name| name.to_string()).collect()
}

/// What a copy's `widget.json` says of it.
#[derive(Default)]
struct Described {
    manifest: Option<Manifest>,
    project: Option<Project>,
    /// The scripts that it names and that are there.
    scripts: BTreeSet<String>,
}

impl Described {
    fn read(files: &[File], project: impl FnOnce(&Name) -> Result<Option<Project>, Sentence>, faults: &mut Vec<Problem>) -> Self {
        let mut described = Self::default();
        let Some(file) = files.iter().find(|file| file.path == MANIFEST) else { return described };
        let mut add = |reason, sentence| faults.push(Problem::new(MANIFEST, None, reason, sentence));
        let value = match parse(&file.content) {
            Ok(value) => value,
            Err(error) => {
                faults.push(no_json(MANIFEST, &error));
                return described;
            }
        };
        let (manifest, wrong) = read_manifest(&value);
        for problem in wrong {
            add(Reason::WidgetJson, say!("library.problem.widget_json", problem = problem));
        }
        let Some(raw) = value.as_object() else { return described };
        match shows_elsewhere(raw) {
            Some(Reason::Site) => add(Reason::Embed, say!("library.problem.site")),
            Some(Reason::Embed) => add(Reason::Embed, say!("library.problem.embed")),
            Some(Reason::Memory) => add(Reason::Embed, say!("library.problem.memory")),
            Some(_) => add(Reason::Embed, say!("library.problem.script_tile")),
            None => {}
        }
        if raw.contains_key("queries") {
            add(Reason::Queries, say!("library.problem.queries"));
        }
        if raw.contains_key("intake") {
            add(Reason::NotAllowed, say!("library.problem.intake"));
        }
        // The name of a project alone is never enough: it goes with the tile, or the tile does not go.
        let mut has_project = false;
        if raw.contains_key("project") {
            let name = manifest.as_ref().and_then(|manifest| Name::try_from(manifest.project.as_deref()?).ok());
            match name.map_or_else(|| Err(say!("library.problem.project")), |name| project(&name)) {
                Ok(goes_along) => {
                    described.project = goes_along;
                    has_project = true;
                }
                Err(why) => add(Reason::Project, why),
            }
        }
        for (field, sentence) in [("title", say!("library.problem.control_characters.title")), ("description", say!("library.problem.control_characters.description"))] {
            if hides_in(raw, field) {
                add(Reason::ControlCharacters, sentence);
            }
        }

        let mut runs = |script: Script, command: &str| {
            let file = script.in_command(command).filter(|script| files.iter().any(|file| file.path == *script));
            match file {
                Some(file) => _ = described.scripts.insert(file.to_owned()),
                None => add(Reason::ScriptMissing, say!("library.problem.script_missing", command = text::first_units(command, 120))),
            }
        };
        if let Some(manifest) = &manifest {
            if let Some(refresh) = &manifest.refresh {
                runs(Script::Refresh, &refresh.command);
            }
            if let Some(connect) = &manifest.connect {
                runs(Script::Connect, &connect.command);
            }
            // Jobs only with a project, and all of them run by one script.
            if has_project {
                for job in manifest.jobs.values() {
                    runs(Script::Job, &job.command);
                }
            }
        }
        if raw.contains_key("jobs") && !has_project {
            add(Reason::Jobs, say!("library.problem.jobs"));
        }
        if described.scripts.iter().filter(|script| Script::named(script) == Some(Script::Job)).count() > 1 {
            add(Reason::Jobs, say!("library.problem.jobs_one_script"));
        }
        described.manifest = manifest;
        described
    }
}

/// The tile that a `widget.json` describes, and all that is wrong with it. A field that nobody knows is wrong too: on a
/// board it is ignored, but nobody is given what nobody understands.
pub(crate) fn read_manifest(value: &Value) -> (Option<Manifest>, Vec<Sentence>) {
    let mut problems = Problems::default();
    let manifest = Manifest::of(value, MANIFEST, &mut problems);
    (manifest, problems.list().into_iter().map(|problem| Sentence { text: problem.message, said: problem.message_said }).collect())
}

/// What a tile shows that has no page of its own, so that there is nothing to give to anybody.
pub(crate) fn shows_elsewhere(manifest: &Map<String, Value>) -> Option<Reason> {
    let is = |kind| manifest.get("kind").is_some_and(|named| named == kind);
    if is("site") || manifest.contains_key("site") {
        Some(Reason::Site)
    } else if is("embed") || manifest.contains_key("embed") {
        Some(Reason::Embed)
    } else if is("memory") {
        Some(Reason::Memory)
    } else if is("script") {
        Some(Reason::ScriptTile)
    } else {
        None
    }
}

/// Whether a title or a description, in any language, would print as something else than it is.
pub(crate) fn hides_in(manifest: &Map<String, Value>, field: &str) -> bool {
    let words = ["en", "de"].map(|language| manifest.get(language).and_then(Value::as_object));
    let mut texts = words.into_iter().flatten().chain([manifest]).filter_map(|words| words.get(field)?.as_str());
    texts.any(|text| text.contains(text::is_control_or_bidi))
}

/// A file that has to be JSON and is not, with the line where it stops to be.
fn no_json(file: &str, error: &serde_json::Error) -> Problem {
    Problem::new(file, Some(error.line()).filter(|line| *line > 0), Reason::InvalidJson, say!("library.problem.invalid_json", error = error.to_string()))
}

#[cfg(test)]
mod tests;

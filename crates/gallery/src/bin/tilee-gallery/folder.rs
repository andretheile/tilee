//! A gallery as a folder of files.

use std::collections::BTreeMap;
use std::fmt::{self, Display};
use std::fs::{self, File, FileType};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::Regex;
use tilee_check::Problem;
use tilee_check::gallery::{Files, Idea, Index, Listed, Project};
use tilee_rules::taken::PLAYBOOK;

use crate::Stopped;

/// The licence of all that is in the product's gallery.
const LICENCE: &str = "Apache-2.0";
const TILES: &str = "tiles";
const PROJECTS: &str = "projects";
/// What a repository has at its top besides, with whatever begins with a dot.
const OWN: [&str; 2] = ["README.md", "LICENSE"];
/// No file of a gallery is as large, so nothing beyond this is read.
const FILE_MAX: u64 = 1024 * 1024;

/// A gallery with nothing wrong in it.
pub struct Gallery {
    folder: PathBuf,
    ideas: Vec<Listed>,
    projects: Vec<Listed>,
}

/// What there is to say about a gallery that is no fault.
#[derive(Default)]
pub struct Remarks {
    pub notes: Vec<String>,
    /// For GitHub, which shows them beside the files that they name.
    pub notices: Vec<String>,
}

impl Gallery {
    /// Reads all of a folder. `beside` names files that may stand next to the ideas and projects.
    pub fn read(folder: &Path, beside: &[&str], remarks: &mut Remarks) -> Result<Self, Stopped> {
        let mut faults = Vec::new();
        for Found { name, kind, .. } in found(folder).map_err(Stopped::at(folder))? {
            let belongs = name.starts_with('.') || OWN.contains(&name.as_str()) || beside.contains(&name.as_str()) || (kind.is_dir() && [TILES, PROJECTS].contains(&name.as_str()));
            if !belongs && kind.is_dir() {
                faults.push(format!("{name}/ is at the top of the gallery: the folder of an idea belongs into {TILES}/ ({TILES}/{name}/), and that of a project into {PROJECTS}/"));
            } else if !belongs {
                faults.push(format!(
                    "{name} is at the top of the gallery, which has only {TILES}/, {PROJECTS}/, {} and what begins with a dot: the files of an idea belong into {TILES}/<name>/",
                    OWN.join(", ")
                ));
            }
        }

        // By their names, with what the index says of each that passed.
        let mut projects = BTreeMap::new();
        for (name, files) in folders(folder, PROJECTS, &mut faults)? {
            let place = format!("{PROJECTS}/{name}");
            let listed = match Project::of_folder(&name, &files) {
                Ok((listed, project)) => {
                    if project.about.purpose.de.is_none() {
                        remarks.notes.push(format!("{place}: {} does not say in German what the project is for; the product's gallery wants both languages", Project::FILE));
                    }
                    Some(listed)
                }
                Err(problems) => {
                    faults.extend(problems.iter().map(|problem| told(&place, problem)));
                    None
                }
            };
            projects.insert(name, listed);
        }

        let mut ideas = Vec::new();
        let mut unnamed: Vec<_> = projects.keys().cloned().collect();
        let mut all_read = true;
        for (name, files) in folders(folder, TILES, &mut faults)? {
            let place = format!("{TILES}/{name}");
            if let Some(playbook) = files.get(PLAYBOOK) {
                remarks.notices.push(notice(&place, &String::from_utf8_lossy(playbook)));
            }
            match Idea::of_folder(&name, &files, Some(LICENCE)) {
                Ok((listed, idea)) => {
                    if idea.card.words.de.is_none() {
                        remarks.notes.push(format!("{place}: idea.json has no German title and description; the product's gallery wants both languages"));
                    }
                    remarks.notes.extend(idea.copy.warnings().iter().map(|warning| told(&place, warning)));
                    faults.extend(idea.without_project(|project| projects.get(project).map(Option::is_some)).map(|problem| told(&place, &problem)));
                    unnamed.retain(|project| Some(project.as_str()) != idea.project());
                    ideas.push(listed);
                }
                Err(problems) => {
                    faults.extend(problems.iter().map(|problem| told(&place, problem)));
                    all_read = false;
                }
            }
        }
        // An idea that is not as it should be may name one of them.
        if all_read {
            faults.extend(unnamed.iter().map(|project| format!("{PROJECTS}/{project}: no idea runs this project; a gallery has a project only for its ideas")));
        }

        let gallery = Self { folder: folder.to_owned(), ideas, projects: projects.into_values().flatten().collect() };
        if faults.is_empty()
            && let Err(problem) = Index::read(gallery.index().as_bytes())
        {
            faults.push(problem);
        }
        if faults.is_empty() { Ok(gallery) } else { Err(Stopped::Faults(faults)) }
    }

    /// The text of its `index.json`.
    pub fn index(&self) -> String {
        Index::text(&self.ideas, &self.projects)
    }

    /// Makes `other` have the ideas and projects of this one, with their index, and no others.
    pub fn write_to(&self, other: &Path) -> Result<(), Stopped> {
        for kind in [TILES, PROJECTS] {
            let old = other.join(kind);
            if old.exists() {
                fs::remove_dir_all(&old).map_err(Stopped::at(&old))?;
            }
        }
        for listed in self.ideas.iter().chain(&self.projects) {
            let folder = other.join(listed.address(""));
            fs::create_dir_all(&folder).map_err(Stopped::at(&folder))?;
            for file in &listed.files {
                let address = listed.address(&file.path);
                fs::copy(self.folder.join(&address), other.join(&address)).map_err(Stopped::at(&other.join(&address)))?;
            }
        }
        fs::create_dir_all(other).map_err(Stopped::at(other))?;
        let index = other.join(Index::FILE);
        fs::write(&index, self.index()).map_err(Stopped::at(&index))
    }
}

impl Display for Gallery {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let count = |all: &[Listed], what: &str| format!("{} {what}{}", all.len(), if all.len() == 1 { "" } else { "s" });
        write!(f, "{}: {} and {}, no faults", self.folder.display(), count(&self.ideas, "idea"), count(&self.projects, "project"))
    }
}

/// A problem in one line, as a person at a terminal reads it, or a program that opens the place.
pub fn told(folder: &str, problem: &Problem) -> String {
    let file = if problem.file == "." { String::new() } else { format!("/{}", problem.file) };
    let line = problem.line.map(|line| format!(":{line}")).unwrap_or_default();
    format!("{folder}{file}{line}: {}", problem.message)
}

struct Found {
    name: String,
    path: PathBuf,
    /// What it is itself, also when it is a link to something else.
    kind: FileType,
}

/// What is in a folder, by its names.
fn found(folder: &Path) -> io::Result<Vec<Found>> {
    let entries = fs::read_dir(folder)?.map(|entry| {
        let entry = entry?;
        Ok(Found { name: entry.file_name().to_string_lossy().into_owned(), path: entry.path(), kind: entry.file_type()? })
    });
    let mut found = entries.collect::<io::Result<Vec<_>>>()?;
    found.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(found)
}

/// The folders in one of the two that a gallery has, each with its files. What is something else is a fault, and
/// nothing of it is read.
fn folders(gallery: &Path, kind: &str, faults: &mut Vec<String>) -> Result<Vec<(String, Files)>, Stopped> {
    let all = gallery.join(kind);
    if !fs::symlink_metadata(&all).is_ok_and(|all| all.is_dir()) {
        return Ok(vec![]);
    }
    let mut folders = Vec::new();
    for Found { name, path, kind: of } in found(&all).map_err(Stopped::at(&all))? {
        if !of.is_dir() {
            faults.push(format!("{kind}/{name}: {kind}/ has only folders, {kind}/<name>/"));
            continue;
        }
        let mut files = Files::new();
        for file in found(&path).map_err(Stopped::at(&path))? {
            if file.kind.is_file() {
                let mut bytes = Vec::new();
                File::open(&file.path).and_then(|open| open.take(FILE_MAX).read_to_end(&mut bytes)).map_err(Stopped::at(&file.path))?;
                files.insert(file.name, bytes);
            } else {
                faults.push(format!("{kind}/{name}/{}: this folder has files only, no folders and no links", file.name));
            }
        }
        folders.push((name, files));
    }
    Ok(folders)
}

/// What GitHub shows beside a playbook: the assistant of everybody who takes the tile follows it, so somebody has to read
/// it as that. The commands that it seems to name are listed, because nothing here opens a package to see whether it
/// has them.
fn notice(place: &str, playbook: &str) -> String {
    const LISTED: usize = 20;
    let commands = commands(playbook);
    let mut named = if commands.is_empty() {
        "It names nothing in backticks that looks like a command".to_owned()
    } else {
        format!("Names in backticks that look like commands, to be compared with those of the project that the tile names: {}", commands[..commands.len().min(LISTED)].join(", "))
    };
    if commands.len() > LISTED {
        named += &format!(", and {} more", commands.len() - LISTED);
    }
    format!(
        "::notice file={place}/{PLAYBOOK}::{place}/{PLAYBOOK} ({} bytes) is followed by the assistant of everybody who takes this tile, with all that the assistant may do: read it as instructions. {named}.",
        playbook.len()
    )
}

/// The first word of all that stands in backticks, if it looks like a command, each once.
fn commands(playbook: &str) -> Vec<&str> {
    static FENCE: LazyLock<Regex> = LazyLock::new(|| Regex::new("^ {0,3}```").expect("the expression is one"));
    static TICKS: LazyLock<Regex> = LazyLock::new(|| Regex::new("`+").expect("the expression is one"));
    static COMMAND: LazyLock<Regex> = LazyLock::new(|| Regex::new("^[A-Za-z][A-Za-z0-9._/-]{0,63}$").expect("the expression is one"));
    let mut commands = Vec::new();
    let mut fenced = false;
    for line in playbook.lines() {
        if FENCE.is_match(line) {
            fenced = !fenced;
            continue;
        }
        let codes: Vec<_> = if fenced { vec![line] } else { TICKS.split(line).skip(1).step_by(2).collect() };
        for command in codes.iter().filter_map(|code| code.split_whitespace().next()).filter(|word| COMMAND.is_match(word)) {
            if !commands.contains(&command) {
                commands.push(command);
            }
        }
    }
    commands
}

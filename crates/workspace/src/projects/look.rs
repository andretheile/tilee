//! What is said of a repository before anything of it is installed: to the person who is asked for a yes, and to
//! whoever builds with it. All its words are a stranger's, and none of them hides anything.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_rules::projects::{ChangedFile, Commit, History, Licence, LockFile, Repository, Subject, Text};
use tilee_rules::text::{first, is_hidden, spaced, spelled_out, trim};

use super::git::{DEPTH, Remote, Stage};
use super::{MIB, Slot, lock_file};
use crate::refusal::{Refusal, Result};

/// The most that a project may hold.
const FILES: u64 = 50_000;
const BYTES: u64 = 512 * MIB;
/// How much is shown of a change to whoever builds with the project.
const DIFF: usize = 512 * 1024;
const MANIFEST: u64 = 256 * 1024;
const SUBJECTS: usize = 200;
const CHANGED: usize = 300;
const LOCK_DIFF: usize = 64 * 1024;

/// What git shows between two commits.
#[derive(Debug, Serialize, Deserialize)]
pub struct Difference {
    pub from: Commit,
    pub to: Commit,
    pub text: String,
    /// There is more of it.
    pub cut: bool,
}

/// What a request says of a repository, whose project is at the commit `current` or new.
pub(super) fn look(slot: &Slot, remote: &Remote<'_>, named: &str, current: Option<Commit>) -> Result<Repository> {
    let commit = remote.named(named)?;
    if current.as_ref() == Some(&commit) {
        return Err(Refusal::new("same", format!("it is at {} already", &commit[..12])));
    }
    let depth = if current.is_some() { DEPTH + 1 } else { 1 };
    let stage = remote.fetch(slot, &commit, depth, current.as_ref())?;
    let (bytes, files) = check_size(&stage)?;

    let mut seen = Repository::at(remote.address().clone(), commit.clone());
    let names = stage.names(&commit)?;
    let locks = lock_files(&names);
    seen.how = Some(said(if named == &*commit { "commit".to_owned() } else { format!("tag {named}") })?);
    seen.committed_at = Some(said(stage.committed_at()?)?);
    seen.licence = licence(&stage, &names)?;
    seen.hashed = Some(match locks.first() {
        Some(&file) => stage.file(file.as_str(), lock_file::most(file))?.is_some_and(|text| lock_file::is_hashed(file, &text)),
        None => false,
    });
    match current {
        Some(current) => {
            compare(&stage, &current, &names, &mut seen)?;
            seen.from = Some(current);
        }
        None if locks.iter().all(|&file| file == LockFile::Pnpm) => {
            return Err(Refusal::new(
                "no_lock",
                if locks.is_empty() {
                    "it has no lock file (requirements.txt with exact versions, uv.lock, package-lock.json or yarn.lock): a project's packages come from its lock file"
                } else {
                    "its lock file is pnpm-lock.yaml: pnpm is not in this workspace"
                },
            ));
        }
        None => {
            seen.bytes = Some(bytes);
            seen.file_count = Some(files);
            seen.locks = listed(locks)?;
        }
    }
    Ok(seen)
}

/// What lies between the commit that a project is at and the one that was fetched, whose top holds `names`.
fn compare(stage: &Stage<'_>, current: &Commit, names: &[String], seen: &mut Repository) -> Result<()> {
    if !stage.has(current)? {
        seen.history = Some(History::Gone);
        return Ok(());
    }
    let (history, commits) = stage.history(current)?;
    seen.history = Some(history);
    seen.commits = commits;
    if let Some(commits) = commits {
        let subjects = stage.subjects(current, SUBJECTS)?;
        seen.subjects_more = commits.saturating_sub(subjects.len() as u64);
        let subjects = subjects.into_iter().map(|(commit, subject)| Ok(Subject { commit, subject: said(line(&subject, 200))? }));
        seen.subjects = listed(subjects.collect::<Result<_>>()?)?;
    }
    let changed = stage.changed(current)?;
    seen.changed_more = changed.len().saturating_sub(CHANGED) as u64;
    let changed = changed.into_iter().take(CHANGED).map(|file| Ok(ChangedFile { path: said(line(&file.path, 300))?, added: file.added, removed: file.removed }));
    seen.changed = listed(changed.collect::<Result<_>>()?)?;

    let locks = lock_files(&[names, &stage.names(current)?].concat());
    if !locks.is_empty() {
        let (diff, _) = stage.change(current, &locks.iter().map(|file| file.as_str()).collect::<Vec<_>>(), 32 * MIB as usize)?;
        let text = spelled_out(&String::from_utf8_lossy(&diff));
        let shown = first(&text, LOCK_DIFF);
        seen.lock_diff_bytes = diff.len() as u64;
        seen.lock_diff_cut = shown.len() < text.len();
        seen.lock_diff = if shown.is_empty() { None } else { Some(said(shown.to_owned())?) };
    }
    seen.lock_files = listed(locks)?;
    Ok(())
}

/// The change between two commits or tags, in the files that are named or in all.
pub(super) fn diff(slot: &Slot, remote: &Remote<'_>, [from, to]: [&str; 2], paths: &[String]) -> Result<Difference> {
    let is_path = |path: &str| {
        let is_plain = (1..=200).contains(&path.len()) && path.bytes().all(|b| b.is_ascii_alphanumeric() || b"._/@+-".contains(&b));
        is_plain && !path.starts_with(['-', '/']) && path.split('/').all(|part| part != "..")
    };
    if paths.len() > 20 || !paths.iter().all(|path| is_path(path)) {
        return Err(Refusal::new("bad_request", "name at most 20 files of the repository, by their paths"));
    }
    let (to, from) = (remote.named(to)?, remote.named(from)?);
    let stage = remote.fetch(slot, &to, 1, Some(&from))?;
    if !stage.has(&from)? {
        return Err(Refusal::new("missing", format!("the commit {} could not be fetched", &from[..12])));
    }
    let (text, is_whole) = stage.change(&from, &paths.iter().map(String::as_str).collect::<Vec<_>>(), DIFF)?;
    Ok(Difference { from, to, text: spelled_out(&String::from_utf8_lossy(&text)), cut: !is_whole })
}

/// How many bytes and files a commit holds, when a project may.
pub(super) fn check_size(stage: &Stage<'_>) -> Result<(u64, u64)> {
    let most = format!("a project may hold at most {FILES} files and {} MB", BYTES / MIB);
    match stage.extent()? {
        Some(extent) if extent.files <= FILES && extent.bytes <= BYTES => Ok((extent.bytes, extent.files)),
        Some(extent) => Err(Refusal::new("too_large", format!("the commit holds {} files and {} MB; {most}", extent.files, extent.bytes / MIB))),
        None => Err(Refusal::new("too_large", format!("the commit holds more files than are counted; {most}"))),
    }
}

/// Those of the names that are a lock file's, the one that counts first.
fn lock_files(names: &[String]) -> Vec<LockFile> {
    LockFile::ALL.into_iter().filter(|file| names.iter().any(|name| name == file.as_str())).collect()
}

/// The licence as the repository states it: a file and its first line, and the field of its manifest.
fn licence(stage: &Stage<'_>, names: &[String]) -> Result<Option<Licence>> {
    let mut licence = Licence::default();
    if let Some(name) = names.iter().find(|name| is_licence(name)) {
        let text = stage.file(name, MANIFEST)?.unwrap_or_default();
        licence.file = Some(said(line(name, 100))?);
        licence.line = Some(said(line(text.lines().find(|line| !line.trim().is_empty()).unwrap_or_default(), 160))?);
    }
    let node = || Ok::<_, Refusal>(stage.file("package.json", MANIFEST)?.and_then(|text| Some(serde_json::from_str::<Value>(&text).ok()?.get("license")?.as_str()?.to_owned())));
    let python = || {
        let project = stage.file("pyproject.toml", MANIFEST)?.and_then(|text| Some(text.parse::<toml::Table>().ok()?.get("project")?.get("license")?.clone()));
        Ok::<_, Refusal>(project.and_then(|field| Some(field.as_str().or_else(|| field.get("text")?.as_str())?.to_owned())))
    };
    let field = match node()? {
        None => python()?,
        field => field,
    };
    let field = field.map(|field| line(&field, 80)).filter(|field| !field.is_empty());
    licence.spdx = field.map(said).transpose()?;
    Ok(Some(licence).filter(|licence| *licence != Licence::default()))
}

/// `LICENSE`, `licence.md`, `COPYING`, `UNLICENSE-MIT.txt`
fn is_licence(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    let rest = ["licence", "license", "copying", "unlicence", "unlicense"].iter().find_map(|word| name.strip_prefix(word));
    rest.is_some_and(|rest| rest.is_empty() || (rest.len() > 1 && rest.starts_with(['.', '-']) && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))))
}

/// A stranger's text on one line, with a space for what does not show, and cut.
fn line(text: &str, most: usize) -> String {
    first(trim(&spaced(text, is_hidden)), most).to_owned()
}

/// A text as a request has it. What this program made of it is within its bounds.
fn said<const MAX: usize, const LINES: bool>(text: String) -> Result<Text<MAX, LINES>> {
    Text::try_from(text).map_err(|error| Refusal::new("too_large", format!("what the repository says of itself {error}")))
}

fn listed<T, const MAX: usize>(all: Vec<T>) -> Result<tilee_rules::projects::List<T, MAX>> {
    all.try_into().map_err(|error| Refusal::new("too_large", format!("what the repository holds {error}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_licence_is_found_by_its_name() {
        assert!(["LICENSE", "licence.md", "COPYING", "Unlicense", "LICENSE-MIT.txt"].into_iter().all(is_licence));
        assert!(["LICENSES", "license_old", "licensing", "my-license", "LICENSE.", "copying ä"].into_iter().all(|name| !is_licence(name)));
    }
}

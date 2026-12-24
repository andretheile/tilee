//! Which commit of which repository a copy of a gallery is.

use std::fs;
use std::path::Path;
use std::process::Command;

use serde::{Deserialize, Serialize};
use tilee_rules::json::stringify_indented;

use crate::Stopped;

/// What the `source.json` of a copy says.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Source {
    /// The address of the repository; empty if nobody said it.
    pub repository: String,
    /// Empty in a copy that was not made from a commit.
    pub commit: String,
}

impl Source {
    pub const FILE: &str = "source.json";

    pub fn new(repository: String, commit: String) -> Result<Self, String> {
        let is_address = repository.strip_prefix("https://").is_some_and(|rest| !rest.is_empty() && !rest.contains(|c: char| c.is_whitespace() || "@?#".contains(c)));
        if !repository.is_empty() && !is_address {
            Err("the repository must be an https address without a name or a password in it, or empty".into())
        } else if !commit.is_empty() && !is_commit(&commit) {
            Err("the commit must be a full commit id, or empty".into())
        } else {
            Ok(Self { repository, commit })
        }
    }

    pub fn read(copy: &Path) -> Result<Self, Stopped> {
        let text = fs::read_to_string(copy.join(Self::FILE)).map_err(|error| error.to_string());
        let read = text.and_then(|text| serde_json::from_str(&text).map_err(|error| format!("it must be {{ \"repository\", \"commit\" }}: {error}")));
        let source = read.and_then(|Self { repository, commit }| Self::new(repository, commit));
        source.map_err(|problem| Stopped::because(format!("{}: {problem}", Self::FILE)))
    }

    pub fn write_to(&self, copy: &Path) -> Result<(), Stopped> {
        let file = copy.join(Self::FILE);
        fs::write(&file, format!("{}\n", stringify_indented(&serde_json::json!(self)))).map_err(Stopped::at(&file))
    }
}

fn is_commit(id: &str) -> bool {
    matches!(id.len(), 40 | 64) && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// The commit that a checkout is, with every file as the commit has it and no other.
pub fn commit_of(checkout: &Path) -> Result<String, Stopped> {
    let commit = git(checkout, &["rev-parse", "--verify", "HEAD^{commit}"]).filter(|id| is_commit(id));
    let commit = commit.ok_or_else(|| Stopped::because(format!("{} is not a checkout of a git repository with a commit", checkout.display())))?;
    match git(checkout, &["status", "--porcelain", "--ignored", "--untracked-files=all"]) {
        Some(changed) if changed.is_empty() => Ok(commit),
        _ => Err(Stopped::because(format!("{} has files that are not its commit's (git status shows them): a copy is exactly a commit", checkout.display()))),
    }
}

/// What git says of a checkout. Nothing that the checkout's own settings name is run for it.
fn git(checkout: &Path, words: &[&str]) -> Option<String> {
    let said = Command::new("git").arg("-C").arg(checkout).args(["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"]).args(words).output().ok()?;
    said.status.success().then(|| String::from_utf8_lossy(&said.stdout).trim().to_owned())
}

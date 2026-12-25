//! What a workspace keeps, each on a volume of its own, and how it says that it is prepared for this image.

use std::fmt::Write as _;

use serde_json::Value;

use crate::agents::CLIS;
use crate::folder::{Folder, Writing};
use crate::ids::Account;
use crate::refusal::Result;

/// A home for each user of the image that needs one to stay.
pub const HOMES: &str = "/home";
/// The workspace's repository.
pub const REPO: &str = "/workspace";
/// The file space, and the folder of kept originals in it, which the container mounts once more, as a volume.
pub const FILES: &str = "/files";
pub const KEPT: &str = "kept";
pub const DATABASE: &str = "/var/lib/board/db";
/// A folder for each project's user.
pub const PROJECTS: &str = "/var/lib/board/projects";
/// The folder in the runner's home with the token and what else it alone reads.
pub const RUNNERS: &str = ".board";

/// What the preparation leaves among the homes when it is done.
pub const MARKER: &str = ".board-homes";
const PREPARED: &str = "{\n \"layout\": \"users\",\n \"phase\": \"done\",\n \"manifest\": {}\n}\n";

/// What is said of the volumes by their marker.
#[derive(Debug, PartialEq, Eq)]
pub enum Marked {
    Prepared,
    /// Nothing: they are new, or none of ours.
    Not,
    /// Something else, as it says it, which only a person can judge.
    Otherwise(String),
}

pub fn marked(homes: &Folder) -> Result<Marked> {
    const MOST: u64 = 4096;
    if homes.look(MARKER)?.is_none() {
        return Ok(Marked::Not);
    }
    let text = homes.open_file(MARKER)?.read(MOST)?.unwrap_or_default();
    let is = |value: &Value| value["layout"] == "users" && value["phase"] == "done" && value["manifest"].is_object();
    if serde_json::from_slice(&text).is_ok_and(|value| is(&value)) {
        return Ok(Marked::Prepared);
    }
    Ok(Marked::Otherwise(String::from_utf8_lossy(&text).trim().chars().take(200).collect()))
}

/// Marks them as prepared, for good: whatever was changed before is on the disk then.
pub fn mark(homes: &Folder) -> Result<()> {
    homes.write(MARKER, PREPARED.as_bytes(), Writing { mode: 0o600, synced: true, over_folder: false })?;
    rustix::fs::sync();
    Ok(())
}

/// Everybody with a home there.
pub fn residents() -> Result<Vec<Account>> {
    ["runner"].into_iter().chain(CLIS.map(|cli| cli.user)).chain(["work", "quiet", "script", "job"]).map(Account::of).collect()
}

/// The first of some names, and how many more there are.
pub fn few(names: &[String]) -> String {
    const SHOWN: usize = 20;
    let mut text = names[..names.len().min(SHOWN)].join(", ");
    if names.len() > SHOWN {
        let _ = write!(text, " and {} more", names.len() - SHOWN);
    }
    text
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn only_the_marker_of_prepared_volumes_counts_as_one() {
        let folder = tempfile::tempdir().unwrap();
        let homes = Folder::open(folder.path()).unwrap();
        let write = |text: &str| fs::write(folder.path().join(MARKER), text).unwrap();
        assert_eq!(marked(&homes).unwrap(), Marked::Not);
        mark(&homes).unwrap();
        assert_eq!(marked(&homes).unwrap(), Marked::Prepared);
        // As the image has it, and with a list of what was moved.
        write(r#"{"layout": "users", "phase": "done", "manifest": {".claude": "0123"}}"#);
        assert_eq!(marked(&homes).unwrap(), Marked::Prepared);
        for text in [
            r#"{"layout": "users", "phase": "copied", "manifest": {}}"#,
            r#"{"layout": "users", "phase": "done"}"#,
            r#"{"layout": "agent", "phase": "done", "manifest": {}}"#,
            r#"["done"]"#,
            "done",
            "",
        ] {
            write(text);
            assert_eq!(marked(&homes).unwrap(), Marked::Otherwise(text.to_owned()));
        }
    }
}

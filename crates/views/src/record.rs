//! `.snapshot.json`, a view's record of itself: where it came from, and each file's SHA-256 and size.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use serde_json::value::RawValue;

use crate::disk::{below, regular_file};

pub const RECORD: &str = ".snapshot.json";
/// The hex of a SHA-256.
const HASH_LEN: usize = 64;

/// What is recorded with a view's files.
pub struct Head {
    pub commit: Option<String>,
    /// As `2026-12-23T20:15:00.123Z`.
    pub uploaded_at: String,
    /// The problems that whoever sent the files reported with them, as JSON.
    pub problems: String,
}

/// What a file should be.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Recorded {
    pub sha256: String,
    pub bytes: u64,
}

/// A record as it was found. Without its files it still says what else it has.
pub struct Record {
    pub commit: Option<String>,
    pub uploaded_at: Option<String>,
    pub problems: Option<String>,
    /// Each file by its path; or what was found in the place of that.
    pub files: Result<Vec<(String, Recorded)>, String>,
}

pub fn text<'a>(head: &Head, files: impl Iterator<Item = (&'a str, &'a Recorded)>) -> serde_json::Result<String> {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Written<'a> {
        commit: Option<&'a str>,
        uploaded_at: &'a str,
        problems: &'a RawValue,
        files: BTreeMap<&'a str, &'a Recorded>,
    }
    let problems: &RawValue = serde_json::from_str(&head.problems)?;
    serde_json::to_string(&Written { commit: head.commit.as_deref(), uploaded_at: &head.uploaded_at, problems, files: files.collect() })
}

/// What a view takes on the disk with its record, before it is written: its files' paths and sizes.
pub fn size_on_disk(head: &Head, files: &[(String, u64)]) -> serde_json::Result<u64> {
    let recorded: Vec<Recorded> = files.iter().map(|(_, bytes)| Recorded { sha256: "0".repeat(HASH_LEN), bytes: *bytes }).collect();
    let record = text(head, files.iter().map(|(path, _)| path.as_str()).zip(&recorded))?;
    Ok(record.len() as u64 + files.iter().map(|(_, bytes)| bytes).sum::<u64>())
}

pub fn read(folder: &Path) -> Record {
    let unread = |why: String| Record { commit: None, uploaded_at: None, problems: None, files: Err(why) };
    let Some((file, _)) = regular_file(folder, RECORD) else {
        return unread(format!("there is no {RECORD}"));
    };
    let text = match fs::read(file) {
        Ok(text) => text,
        Err(error) => return unread(format!("{RECORD} cannot be read ({error})")),
    };
    let Ok(found) = serde_json::from_slice::<Value>(&text) else {
        return unread(format!("{RECORD} is not JSON"));
    };
    if !found.is_object() {
        return unread(format!("{RECORD} is not a JSON object"));
    }
    let string = |key: &str| found[key].as_str().map(str::to_owned);
    Record {
        commit: string("commit"),
        uploaded_at: string("uploadedAt"),
        problems: found.get("problems").map(Value::to_string),
        files: match found.get("files") {
            None => Err(format!("{RECORD} has no record of the view's files")),
            Some(files) => read_files(folder, files).ok_or_else(|| format!("{RECORD} has a record of the view's files that cannot be read")),
        },
    }
}

fn read_files(folder: &Path, files: &Value) -> Option<Vec<(String, Recorded)>> {
    let files = BTreeMap::<String, Recorded>::deserialize(files).ok()?;
    let is_hash = |text: &str| text.len() == HASH_LEN && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    let sound = files.iter().all(|(path, file)| below(folder, path).is_some() && is_hash(&file.sha256));
    sound.then(|| files.into_iter().collect())
}

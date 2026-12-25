//! The record beside the database: the file `takedowns` in the data folder. It has a line for each thing with what an
//! administrator did about it last, `{ kind, subject, down, at, sha }`, and is written whole each time. Whoever changes it
//! is in a change of what is between the accounts. So no two do at once, and neither do the hub and an operator's command.

use std::cmp::Reverse;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::{fs, io};

use serde::{Deserialize, Serialize};
use tilee_kit::{Kit, Time};
use tilee_rules::hash::Sha256;

use super::Subject;

const FILE: &str = "takedowns";
/// A larger one is not read, and none is written.
const MOST: usize = 4 * 1024 * 1024;

pub struct Record {
    file: PathBuf,
    pub notes: BTreeMap<Subject, Note>,
    /// How many of its lines were none.
    pub skipped: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Note {
    /// Whether it was taken down, or that was lifted.
    pub is_down: bool,
    pub at: Time,
    /// The hash of a script's bytes, if it is known.
    pub sha256: Option<Sha256>,
}

/// The file and what is wrong with it, as an administrator is told: `/data/takedowns (Permission denied)`.
pub type Unkept = String;

#[derive(Serialize, Deserialize)]
struct Line {
    kind: String,
    subject: String,
    down: bool,
    at: Time,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sha: Option<Sha256>,
}

impl Record {
    /// Reads it. There is none before anything was taken down. One that cannot be read has to stay as it is: written anew,
    /// it would lose what it has.
    pub fn read(kit: &Kit) -> Result<Self, Unkept> {
        let mut record = Self { file: kit.settings.data_dir.join(FILE), notes: BTreeMap::new(), skipped: 0 };
        let bytes = match fs::metadata(&record.file) {
            Ok(file) if file.len() > MOST as u64 => Err(io::Error::other(format!("it is larger than {MOST} bytes"))),
            Ok(_) => fs::read(&record.file),
            Err(error) => Err(error),
        };
        let bytes = tilee_disk::unless_gone(bytes, Vec::new()).map_err(|error| record.unkept(&error))?;
        for line in bytes.split(|byte| *byte == b'\n').filter(|line| !line.trim_ascii().is_empty()) {
            match note(line) {
                Some((subject, note)) => _ = record.notes.insert(subject, note),
                None => record.skipped += 1,
            }
        }
        Ok(record)
    }

    pub fn write(&self) -> Result<(), Unkept> {
        // If there are too many, the last ones are left out. What was lifted goes first, as nothing depends on it, and
        // then what was taken down longest ago, as the fewest backups are older than that.
        let mut lines: Vec<_> = self.notes.iter().collect();
        lines.sort_by_key(|(_, note)| Reverse((note.is_down, note.at)));
        let mut text = String::new();
        for (subject, note) in lines {
            let line = line(subject, note);
            if text.len() + line.len() > MOST {
                break;
            }
            text.push_str(&line);
        }
        tilee_disk::replace(&self.file, text.as_bytes()).map_err(|error| self.unkept(&error))
    }

    fn unkept(&self, error: &io::Error) -> Unkept {
        format!("{} ({error})", self.file.display())
    }
}

fn line(subject: &Subject, note: &Note) -> String {
    let line = Line { kind: subject.kind().into(), subject: subject.to_string(), down: note.is_down, at: note.at, sha: note.sha256.clone() };
    format!("{}\n", serde_json::to_string(&line).expect("a line is JSON"))
}

fn note(line: &[u8]) -> Option<(Subject, Note)> {
    let Line { kind, subject, down, at, sha } = serde_json::from_slice(line).ok()?;
    Some((Subject::read(&kind, subject)?, Note { is_down: down, at, sha256: sha }))
}

//! The small things of an account, such as its routines or what waits for its yes: records of the hub's own,
//! each of a kind and with an id, of which the store knows no more than when each is to be looked at next.
//!
//! The hub has an account's records in its memory while the account is in use, all of them, and writes each
//! change here. The version says whether what it has is still what is kept: whoever makes a change gives them a
//! new one, a number drawn at random, and a change of any other version than the kept one is refused, as another
//! process wrote in between.

use rusqlite::{OptionalExtension, params};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::json::Json;
use crate::question::{Account, Answer, Own, said};
use crate::time::Time;

/// A kind of record. The part whose record it is has its rules.
pub trait Record: Serialize + DeserializeOwned {
    /// Its name in the file.
    const KIND: &'static str;

    /// What it is found by among those of its kind.
    fn id(&self) -> &str;

    /// When it is to be looked at next ([`crate::Store::due`]); `None`: not before it changes.
    fn due(&self) -> Option<Time> {
        None
    }
}

/// What can be asked of an account's records.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum Question {
    /// All of them in the order they were made, or null where `version` is theirs.
    Read { version: i64 },
    /// Changes some of them, all at once, from the version `from` to `to`.
    Change { from: i64, to: i64, changes: Vec<Change> },
}

impl Question {
    pub fn writes(&self) -> bool {
        matches!(self, Self::Change { .. })
    }
}

/// What becomes of a record: it goes where there is none.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Change {
    kind: String,
    id: String,
    due: Option<Time>,
    record: Option<Json>,
}

#[derive(Debug, Serialize)]
struct Records {
    version: i64,
    /// Kind, id and record of each.
    records: Vec<(String, String, Json)>,
}

/// A record that is to be looked at.
#[derive(Clone, Debug, PartialEq)]
pub struct Due {
    pub kind: String,
    pub id: String,
    pub at: Time,
}

fn read<R: Record>(record: &str) -> Result<R> {
    serde_json::from_str(record).map_err(|error| Error::Record { kind: R::KIND, error })
}

impl Account<'_> {
    /// The account's records of a kind, in the order they were made.
    pub fn all<R: Record>(&self) -> Result<Vec<R>> {
        let mut rows = self.db().prepare_cached("SELECT record FROM records WHERE kind = ? ORDER BY seq")?;
        let mut rows = rows.query([R::KIND])?;
        let mut found = Vec::new();
        while let Some(row) = rows.next()? {
            found.push(read(row.get_ref(0)?.as_str().map_err(rusqlite::Error::from)?)?);
        }
        Ok(found)
    }

    pub fn get<R: Record>(&self, id: &str) -> Result<Option<R>> {
        let mut row = self.db().prepare_cached("SELECT record FROM records WHERE kind = ? AND id = ?")?;
        let record: Option<String> = row.query_one([R::KIND, id], |row| row.get(0)).optional()?;
        record.as_deref().map(read).transpose()
    }
}

impl Own<'_> {
    /// Adds the record, or puts it in the place of the one with its id.
    pub fn put<R: Record>(&self, record: &R) -> Result<()> {
        let json = serde_json::to_string(record).map_err(|error| Error::Record { kind: R::KIND, error })?;
        self.db().prepare_cached(PUT)?.execute(params![R::KIND, record.id(), record.due(), json])?;
        self.records_changed.set(true);
        Ok(())
    }

    /// Whether there was one.
    pub fn delete<R: Record>(&self, id: &str) -> Result<bool> {
        let gone = self.db().prepare_cached(DELETE)?.execute([R::KIND, id])?;
        self.records_changed.set(self.records_changed.get() || gone > 0);
        Ok(gone > 0)
    }
}

const PUT: &str = "INSERT INTO records (kind, id, due, record) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET due = excluded.due, record = excluded.record";
const DELETE: &str = "DELETE FROM records WHERE kind = ? AND id = ?";

impl Account<'_> {
    pub(crate) fn answer_records(&self, question: &Question) -> Result<Answer> {
        match question {
            Question::Read { version } => said(self.records(*version)?),
            Question::Change { from, to, changes } => said(self.change_records(*from, *to, changes)?),
        }
    }

    fn records(&self, known: i64) -> Result<Option<Records>> {
        let version = self.version()?;
        if known == version {
            return Ok(None);
        }
        let mut rows = self.db().prepare_cached("SELECT kind, id, record FROM records ORDER BY seq")?;
        let records = rows.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?.collect::<rusqlite::Result<_>>()?;
        Ok(Some(Records { version, records }))
    }

    fn change_records(&self, from: i64, to: i64, changes: &[Change]) -> Result<()> {
        self.file.change(|| {
            // What is written of an account that is deleted goes nowhere, whatever it had.
            if self.version()? != from && !self.file.is_nowhere() {
                return Err(Error::Outdated);
            }
            for Change { kind, id, due, record } in changes {
                match record {
                    Some(record) => self.db().prepare_cached(PUT)?.execute(params![kind, id, due, record])?,
                    None => self.db().prepare_cached(DELETE)?.execute([kind, id])?,
                };
            }
            self.db().prepare_cached("UPDATE records_version SET version = ?")?.execute([to])?;
            Ok(())
        })
    }

    fn version(&self) -> Result<i64> {
        Ok(self.db().prepare_cached("SELECT version FROM records_version")?.query_one([], |row| row.get(0))?)
    }

    /// Those that are to be looked at, now or later.
    pub(crate) fn due(&self) -> Result<Vec<Due>> {
        let mut rows = self.db().prepare_cached("SELECT kind, id, due FROM records WHERE due IS NOT NULL")?;
        Ok(rows.query_map([], |row| Ok(Due { kind: row.get(0)?, id: row.get(1)?, at: row.get(2)? }))?.collect::<rusqlite::Result<_>>()?)
    }
}

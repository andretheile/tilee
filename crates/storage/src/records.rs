//! The small things of an account, such as its routines or what waits for its yes: records of the hub's own,
//! each of a kind and with an id, of which the store knows no more than when each is to be looked at next.
//!
//! The hub has an account's records in its memory while the account is in use, all of them, and writes each
//! change here. The version says whether what it has is still what is kept: whoever makes a change gives them a
//! new one, a number drawn at random, and a change of any other version than the kept one is refused, as another
//! process wrote in between.

use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::json::Json;
use crate::question::{Account, Answer, said};
use crate::time::Time;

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

impl Account<'_> {
    pub fn answer_records(&self, question: &Question) -> Result<Answer> {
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
                    Some(record) => self
                        .db()
                        .prepare_cached("INSERT INTO records (kind, id, due, record) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET due = excluded.due, record = excluded.record")?
                        .execute(params![kind, id, due, record])?,
                    None => self.db().prepare_cached("DELETE FROM records WHERE kind = ? AND id = ?")?.execute([kind, id])?,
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
    pub fn due(&self) -> Result<Vec<Due>> {
        let mut rows = self.db().prepare_cached("SELECT kind, id, due FROM records WHERE due IS NOT NULL")?;
        Ok(rows.query_map([], |row| Ok(Due { kind: row.get(0)?, id: row.get(1)?, at: row.get(2)? }))?.collect::<rusqlite::Result<_>>()?)
    }
}

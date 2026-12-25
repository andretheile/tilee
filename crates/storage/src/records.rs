//! The small things of an account, such as its routines or what waits for its yes: records of the hub's own,
//! each of a kind and with an id, of which the store knows no more than when each is to be looked at next.

use rusqlite::{OptionalExtension, params};
use serde::Serialize;
use serde::de::DeserializeOwned;
use tilee_clock::Time;

use crate::account::{Account, Own};
use crate::error::{Error, Result};

/// A kind of record. The part whose record it is has its rules.
pub trait Record: Serialize + DeserializeOwned {
    /// Its name in the file.
    const KIND: &'static str;

    /// What it is found by among those of its kind.
    fn id(&self) -> &str;

    /// When it is to be looked at next ([`crate::Store::due_now`]); `None`: not before it changes.
    fn due(&self) -> Option<Time> {
        None
    }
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
    /// Those that are to be looked at, now or later.
    pub(crate) fn due(&self) -> Result<Vec<Due>> {
        let mut rows = self.db().prepare_cached("SELECT kind, id, due FROM records WHERE due IS NOT NULL")?;
        Ok(rows.query_map([], |row| Ok(Due { kind: row.get(0)?, id: row.get(1)?, at: row.get(2)? }))?.collect::<rusqlite::Result<_>>()?)
    }
}

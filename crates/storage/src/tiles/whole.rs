//! What is done to all of an account's file: its data as an archive holds it, what is too old in it, and a
//! person who is deleted.

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tilee_clock::Time;

use super::contents::{Kind, row_bytes};
use crate::error::{Error, Result};
use crate::question::Account;
use crate::store::Person;

/// An account's data as an archive holds it.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Data {
    widgets: Vec<Archived>,
    now_zone: Option<Entries>,
}

/// What a tile holds, as an archive has it.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Archived {
    pub widget: String,
    pub json: String,
    pub updated_at: Time,
    /// The owner wrote it. An archive names nobody else.
    pub by_self: bool,
    /// The tile was not on the board any more since then.
    pub gone_since: Option<Time>,
}

impl Archived {
    /// What it counts toward an account's limit.
    #[must_use]
    pub fn bytes(&self) -> i64 {
        row_bytes(&self.json)
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Entries {
    entries: String,
    updated_at: Time,
}

#[derive(Serialize)]
pub struct Imported {
    /// The tiles whose own contents stayed.
    kept: Vec<String>,
}

impl Account<'_> {
    pub fn has_data(&self) -> Result<bool> {
        Ok(self.db().prepare_cached("SELECT 1 FROM tiles UNION ALL SELECT 1 FROM today WHERE kind = 'entries'")?.exists([])?)
    }

    pub fn export(&self) -> Result<Data> {
        let mut entries = self.db().prepare_cached("SELECT text, updated_at FROM today WHERE kind = 'entries'")?;
        Ok(Data { widgets: self.export_contents()?, now_zone: entries.query_one([], |row| Ok(Entries { entries: row.get(0)?, updated_at: row.get(1)? })).optional()? })
    }

    /// What all tiles hold, for an archive.
    pub fn export_contents(&self) -> Result<Vec<Archived>> {
        let mut rows = self.db().prepare_cached("SELECT tile, updated_at, by_id = ?, gone_since, json FROM tiles ORDER BY tile")?;
        let tiles = rows.query_map([self.id], |row| {
            Ok(Archived { widget: row.get(0)?, updated_at: row.get(1)?, by_self: row.get::<_, Option<bool>>(2)?.unwrap_or(false), gone_since: row.get(3)?, json: row.get(4)? })
        })?;
        Ok(tiles.collect::<rusqlite::Result<_>>()?)
    }

    /// Puts an archive's data in the place of the account's, all of it or, over the limit, nothing. What was
    /// written since `keep_since` stays over the archive's.
    pub fn import(&self, Data { widgets, now_zone }: &Data, keep_since: Option<Time>) -> Result<Imported> {
        self.file.change(|| {
            let (db, since) = (self.db(), keep_since.unwrap_or(Time(i64::MAX)));
            db.execute("DELETE FROM today WHERE kind = 'order' OR (kind = 'entries' AND updated_at < ?)", [since])?;
            if let Some(Entries { entries, updated_at }) = now_zone {
                db.execute("INSERT OR IGNORE INTO today (kind, tile, updated_at, text) VALUES ('entries', '', ?, ?)", params![updated_at, entries])?;
            }
            Ok(Imported { kept: self.import_contents(widgets, keep_since)? })
        })
    }

    /// Puts what an archive has of the tiles in the place of what all tiles hold, and answers those whose own contents
    /// stayed: they were written since `keep_since`, as the workspace's own runner may write before this. What belongs to the
    /// replaced contents goes with them, as an archive holds none of that.
    pub fn import_contents(&self, all: &[Archived], keep_since: Option<Time>) -> Result<Vec<String>> {
        let kept = self.file.change(|| {
            let (db, since) = (self.db(), keep_since.unwrap_or(Time(i64::MAX)));
            db.execute("DELETE FROM tiles WHERE updated_at < ?", [since])?;
            db.execute_batch("DELETE FROM earlier; DELETE FROM proposed; DELETE FROM answers; DELETE FROM shown;")?;
            let kept: Vec<String> = db.prepare("SELECT tile FROM tiles ORDER BY tile")?.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?;
            let mut put = db
                .prepare("INSERT OR IGNORE INTO tiles (tile, updated_at, size, gone_since, writer, by_id, other, change_since, json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?2, ?7)")?;
            for tile in all {
                put.execute(params![tile.widget, tile.updated_at, tile.bytes(), tile.gone_since, Kind::Unknown, tile.by_self.then_some(self.id), tile.json])?;
            }
            self.file.recount();
            let total = self.file.used()?;
            if total > self.options.data_limit {
                return Err(Error::OverLimit { total, limit: self.options.data_limit });
            }
            Ok(kept)
        })?;
        self.file.unnamed.borrow_mut().clear();
        Ok(kept)
    }

    /// Deletes the earlier and the proposed contents that are older than they are kept, and answers how many.
    pub fn drop_old(&self) -> Result<usize> {
        Ok(self.drop_old_earlier()? + self.drop_old_proposed()?)
    }

    /// A person whose account is deleted is named nowhere in this one any longer, and what was proposed for
    /// their tiles goes. Answers how many rows changed.
    pub fn forget_person(&self, person: &Person) -> Result<usize> {
        self.file.unnamed.borrow_mut().clear();
        self.file.change(|| {
            let (last, earlier) = self.forget_names(std::slice::from_ref(&person.id), None)?;
            let proposed = self.db().prepare_cached("DELETE FROM proposed WHERE substr(tile, 1, length(?1)) = ?1")?.execute([format!("@{}/", person.handle)])?;
            Ok(last + earlier + proposed + self.forget_sender(&person.id)?)
        })
    }
}

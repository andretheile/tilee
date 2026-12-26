//! What is done to all of an account's file: its data as an archive holds it, what is too old in it, and a
//! person who is deleted.

use rusqlite::params;
use serde::{Deserialize, Serialize};
use tilee_clock::Time;

use super::contents::{Kind, row_bytes};
use crate::account::{Account, Own};
use crate::error::{Error, Result};
use crate::store::Person;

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

impl Own<'_> {
    /// Puts what an archive has of the tiles in the place of what all tiles hold, and answers those whose own contents
    /// stayed: they were written since `keep_since`, as the workspace's own runner may write before this. What belongs to the
    /// replaced contents goes with them, as an archive holds none of that.
    pub fn import_contents(&self, all: &[Archived], keep_since: Option<Time>) -> Result<Vec<String>> {
        let (db, since) = (self.db(), keep_since.unwrap_or(Time(i64::MAX)));
        db.execute("DELETE FROM tiles WHERE updated_at < ?", [since])?;
        db.execute_batch("DELETE FROM earlier; DELETE FROM proposed; DELETE FROM answers; DELETE FROM shown;")?;
        let kept: Vec<String> = db.prepare("SELECT tile FROM tiles ORDER BY tile")?.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?;
        let mut put =
            db.prepare("INSERT OR IGNORE INTO tiles (tile, updated_at, size, gone_since, writer, by_id, other, change_since, json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?2, ?7)")?;
        for tile in all {
            put.execute(params![tile.widget, tile.updated_at, tile.bytes(), tile.gone_since, Kind::Unknown, tile.by_self.then_some(self.id), tile.json])?;
        }
        self.file.recount();
        let total = self.file.used()?;
        if total > self.options.data_limit {
            return Err(Error::OverLimit { total, limit: self.options.data_limit });
        }
        self.file.unnamed.borrow_mut().clear();
        Ok(kept)
    }
}

impl Account<'_> {
    /// How many bytes all that the tiles hold takes, of the most that an account may keep.
    pub fn size_of_contents(&self) -> Result<i64> {
        self.file.used()
    }

    /// What all tiles hold, for an archive.
    pub fn export_contents(&self) -> Result<Vec<Archived>> {
        let mut rows = self.db().prepare_cached("SELECT tile, updated_at, by_id = ?, gone_since, json FROM tiles ORDER BY tile")?;
        let tiles = rows.query_map([self.id], |row| {
            Ok(Archived { widget: row.get(0)?, updated_at: row.get(1)?, by_self: row.get::<_, Option<bool>>(2)?.unwrap_or(false), gone_since: row.get(3)?, json: row.get(4)? })
        })?;
        Ok(tiles.collect::<rusqlite::Result<_>>()?)
    }

    /// Deletes the earlier and the proposed contents that are older than they are kept, and answers how many.
    pub(crate) fn drop_old(&self) -> Result<usize> {
        Ok(self.drop_old_earlier()? + self.drop_old_proposed()?)
    }

    /// A person whose account is deleted is named nowhere in this one any longer, also not as who sent the message of a run,
    /// and what was proposed for their tiles goes. Answers how many rows changed.
    pub fn forget_person(&self, person: &Person) -> Result<usize> {
        self.file.unnamed.borrow_mut().clear();
        self.file.change(|| {
            let (last, earlier) = self.forget_names(std::slice::from_ref(&person.id), None)?;
            let proposed = self.db().prepare_cached("DELETE FROM proposed WHERE substr(tile, 1, length(?1)) = ?1")?.execute([format!("@{}/", person.handle)])?;
            let sent = self.db().prepare_cached("UPDATE runs SET run = json_remove(run, '$.sentBy') WHERE run ->> '$.sentBy' = ?")?.execute([&person.id])?;
            Ok(last + earlier + proposed + sent)
        })
    }
}

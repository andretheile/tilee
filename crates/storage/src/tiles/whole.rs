//! What is done to all of an account's file: its data as an archive holds it, what is too old in it, and a
//! person who is deleted.

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::contents::{Kind, row_bytes};
use crate::error::{Error, Result};
use crate::question::Account;
use crate::store::Person;
use crate::time::Time;

/// An account's data as an archive holds it.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Data {
    widgets: Vec<Contents>,
    now_zone: Option<Entries>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Contents {
    widget: String,
    json: String,
    updated_at: Time,
    /// The owner wrote it. An archive names nobody else.
    by_self: bool,
    gone_since: Option<Time>,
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
        let mut rows = self.db().prepare_cached("SELECT tile, updated_at, by_id = ?, gone_since, json FROM tiles ORDER BY tile")?;
        let widgets = rows.query_map([self.id], |row| {
            Ok(Contents { widget: row.get(0)?, updated_at: row.get(1)?, by_self: row.get::<_, Option<bool>>(2)?.unwrap_or(false), gone_since: row.get(3)?, json: row.get(4)? })
        })?;
        let mut entries = self.db().prepare_cached("SELECT text, updated_at FROM today WHERE kind = 'entries'")?;
        Ok(Data {
            widgets: widgets.collect::<rusqlite::Result<_>>()?,
            now_zone: entries.query_one([], |row| Ok(Entries { entries: row.get(0)?, updated_at: row.get(1)? })).optional()?,
        })
    }

    /// Puts an archive's data in the place of the account's, all of it or, over the limit, nothing. What was
    /// written since `keep_since` stays over the archive's: the workspace's own runner may write before this.
    /// What belongs to the replaced data goes with it, as an archive holds none of that.
    pub fn import(&self, data: &Data, keep_since: Option<Time>) -> Result<Imported> {
        let kept = self.file.change(|| {
            let (db, since) = (self.db(), keep_since.unwrap_or(Time(i64::MAX)));
            db.execute("DELETE FROM tiles WHERE updated_at < ?", [since])?;
            db.execute("DELETE FROM today WHERE kind = 'order' OR (kind = 'entries' AND updated_at < ?)", [since])?;
            db.execute_batch("DELETE FROM earlier; DELETE FROM proposed; DELETE FROM answers; DELETE FROM shown;")?;
            let kept: Vec<String> = db.prepare("SELECT tile FROM tiles ORDER BY tile")?.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?;
            let mut put = db
                .prepare("INSERT OR IGNORE INTO tiles (tile, updated_at, size, gone_since, writer, by_id, other, change_since, json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?2, ?7)")?;
            for Contents { widget, json, updated_at, by_self, gone_since } in &data.widgets {
                put.execute(params![widget, updated_at, row_bytes(json), gone_since, Kind::Unknown, by_self.then_some(self.id), json])?;
            }
            if let Some(Entries { entries, updated_at }) = &data.now_zone {
                db.execute("INSERT OR IGNORE INTO today (kind, tile, updated_at, text) VALUES ('entries', '', ?, ?)", params![updated_at, entries])?;
            }
            self.file.recount();
            let total = self.file.used()?;
            if total > self.options.data_limit {
                return Err(Error::OverLimit { total, limit: self.options.data_limit });
            }
            Ok(kept)
        })?;
        self.file.unnamed.borrow_mut().clear();
        Ok(Imported { kept })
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

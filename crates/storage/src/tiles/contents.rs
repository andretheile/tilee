//! What a tile holds: one row per tile, with who wrote it and the change it came with. What it held
//! before is in earlier.rs.

use std::collections::BTreeMap;

use rusqlite::types::{Assign, FromSql, FromSqlError, FromSqlResult, ValueRef};
use rusqlite::{OptionalExtension, Row, ToSql, params};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::value::RawValue;

use super::earlier::RunChanges;
use super::json::Json;
use super::question::{Account, Answer, said};
use crate::error::Result;
use crate::time::Time;

/// What a row counts toward an account's limit besides its contents: its name, its times, itself.
const ROW_BYTES: i64 = 100;
/// What a tile held is deleted this many days after it left the board.
const GONE_DAYS: i64 = 7;
const NAMED: i64 = 1000;

/// What a row with these contents counts toward an account's limit.
pub(super) fn row_bytes(json: &str) -> i64 {
    json.len() as i64 + ROW_BYTES
}

/// What kind of writer changed a tile's contents.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Kind {
    Person,
    Assistant,
    Routine,
    Builder,
    App,
    Script,
    Push,
    Unknown,
}

impl Kind {
    const ALL: [(Self, &'static str); 8] = [
        (Self::Person, "person"),
        (Self::Assistant, "assistant"),
        (Self::Routine, "routine"),
        (Self::Builder, "builder"),
        (Self::App, "app"),
        (Self::Script, "script"),
        (Self::Push, "push"),
        (Self::Unknown, "unknown"),
    ];

    /// Its contents come again by themselves.
    pub fn is_machine(self) -> bool {
        matches!(self, Self::Script | Self::Push)
    }
}

impl ToSql for Kind {
    fn to_sql(&self, to: Assign<'_>) -> rusqlite::Result<()> {
        let named = Self::ALL.iter().find(|(kind, _)| kind == self);
        named.map_or("unknown", |(_, name)| name).to_sql(to)
    }
}

impl FromSql for Kind {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        let text = value.as_str()?;
        Self::ALL.iter().find(|(_, name)| *name == text).map(|(kind, _)| *kind).ok_or(FromSqlError::InvalidType)
    }
}

/// Who wrote: `by` is a person's id, `None` for nobody or for somebody the tile may not name. `other`: a
/// person other than the owner, or what acts for them.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(super) struct Writer {
    pub kind: Kind,
    pub by: Option<String>,
    pub other: bool,
}

/// Contents to be written.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct NewContents {
    pub tile: String,
    pub kind: Kind,
    /// The person who writes, or whose assistant or app does. Never stored from here.
    pub person: Option<String>,
    /// The person as the tile may name them.
    pub by: Option<String>,
    pub run: Option<String>,
    /// The form the contents have.
    pub data_version: Option<i64>,
    /// Earlier contents are put back: when those had been stored.
    pub put_back: Option<Time>,
    /// It is a change of its own, never joined with the one before or after it. So is what is put back.
    #[serde(default)]
    pub alone: bool,
    /// The version it was made from, null for a tile without contents; left out, it replaces any.
    #[serde(default, deserialize_with = "given")]
    pub base: Option<Option<String>>,
}

fn given<'de, D: Deserializer<'de>>(value: D) -> std::result::Result<Option<Option<String>>, D::Error> {
    Option::deserialize(value).map(Some)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Version {
    pub updated_at: Time,
    pub by: Option<String>,
}

/// What became of a write.
#[derive(Serialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
enum Written {
    /// `replaced`: the earlier contents that hold what was there before, if any were kept; `changed`: what
    /// the run that writes changed so far.
    Done {
        ok: bool,
        updated_at: Time,
        replaced: Option<i64>,
        changed: Option<RunChanges>,
    },
    /// Somebody else changed them meanwhile: what is there now, its contents beside it.
    Changed {
        ok: bool,
        reason: &'static str,
        current: Option<Version>,
    },
    Full {
        ok: bool,
        reason: &'static str,
        used: i64,
        limit: i64,
    },
}

/// A tile's row without its contents.
pub(super) struct Present {
    pub updated_at: Time,
    pub size: i64,
    pub writer: Writer,
    pub run: Option<String>,
    pub data_version: Option<i64>,
    /// The first write of the change the contents came with, and its last while another may join it.
    pub since: Time,
    pub last: Option<Time>,
    /// The earlier contents that change replaced.
    pub change: Option<i64>,
}

impl Present {
    fn of(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            updated_at: row.get("updated_at")?,
            size: row.get("size")?,
            writer: Writer { kind: row.get("writer")?, by: row.get("by_id")?, other: row.get("other")? },
            run: row.get("run")?,
            data_version: row.get("data_version")?,
            since: row.get("change_since")?,
            last: row.get("change_last")?,
            change: row.get("change_id")?,
        })
    }
}

/// Names for `IN (SELECT value FROM json_each(?))`.
pub(super) fn list(names: &[String]) -> Result<String> {
    Ok(serde_json::to_string(names)?)
}

impl Account<'_> {
    pub(super) fn present(&self, tile: &str) -> Result<Option<Present>> {
        let mut row =
            self.db().prepare_cached("SELECT updated_at, size, writer, by_id, other, run, data_version, change_since, change_last, change_id FROM tiles WHERE tile = ?")?;
        Ok(row.query_one([tile], Present::of).optional()?)
    }

    pub fn contents(&self, tile: &str) -> Result<Option<(Version, Option<String>)>> {
        let mut row = self.db().prepare_cached("SELECT updated_at, by_id, json FROM tiles WHERE tile = ?")?;
        Ok(row.query_one([tile], |row| Ok((Version { updated_at: row.get(0)?, by: row.get(1)? }, row.get(2)?))).optional()?)
    }

    pub fn tiles_with_data(&self) -> Result<Vec<String>> {
        let mut rows = self.db().prepare_cached("SELECT tile FROM tiles ORDER BY tile LIMIT ?")?;
        Ok(rows.query_map([NAMED], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    /// Writes a tile's contents with who wrote them. The new version is later than any the tile had, so
    /// that a base names one version and a page can put what it hears in order.
    pub fn write(&self, new: &NewContents, json: &str) -> Result<Answer> {
        self.file.change(|| {
            let before = self.present(&new.tile)?;
            if let Some(base) = &new.base
                && *base != before.as_ref().map(|before| before.updated_at.to_string())
            {
                let (current, contents) = self.contents(&new.tile)?.unzip();
                return Ok(Answer { contents: contents.flatten(), ..said(Written::Changed { ok: false, reason: "changed", current })? });
            }
            let (size, was, used) = (row_bytes(json), before.as_ref().map_or(0, |before| before.size), self.file.used()?);
            if size > was && used - was + size > self.options.data_limit {
                return said(Written::Full { ok: false, reason: "full", used, limit: self.options.data_limit });
            }
            let at = before.as_ref().map_or(self.now, |before| self.now.max(Time(before.updated_at.0 + 1)));
            let replaced = self.replace(new, before, json, at)?;
            self.file.use_more(size - was);
            let changed = new.run.as_deref().map(|run| self.changes_of_run(&new.tile, run, new.by.as_deref())).transpose()?.flatten();
            said(Written::Done { ok: true, updated_at: at, replaced, changed })
        })
    }

    /// The tiles that are there, after an upload: what every other one holds is marked as left behind, or
    /// deleted once it has been for long enough, with all that belongs to it. Answers which were deleted.
    pub fn keep_only(&self, tiles: &[String]) -> Result<Vec<String>> {
        let (db, there) = (self.db(), list(tiles)?);
        let gone = self.file.change(|| {
            db.prepare_cached("UPDATE tiles SET gone_since = ? WHERE gone_since IS NULL AND tile NOT IN (SELECT value FROM json_each(?))")?.execute(params![self.now, there])?;
            db.prepare_cached("UPDATE tiles SET gone_since = NULL WHERE gone_since IS NOT NULL AND tile IN (SELECT value FROM json_each(?))")?.execute([&there])?;
            let mut left = db.prepare_cached("DELETE FROM tiles WHERE gone_since <= ? RETURNING tile")?;
            let gone: Vec<String> = left.query_map([self.now.days_before(GONE_DAYS)], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?;
            for table in ["earlier", "proposed"] {
                db.prepare_cached(&format!("DELETE FROM {table} WHERE tile IN (SELECT value FROM json_each(?))"))?.execute([list(&gone)?])?;
            }
            self.drop_old()?;
            // An own tile's lines in Today go at once: its code says them again. Those of other people's
            // tiles go when the hub sees that they are no longer on the board.
            db.prepare_cached("DELETE FROM today WHERE kind IN ('page', 'script') AND tile NOT LIKE '@%' AND tile NOT IN (SELECT value FROM json_each(?))")?.execute([&there])?;
            Ok(gone)
        })?;
        if !gone.is_empty() {
            self.file.recount();
        }
        Ok(gone)
    }

    /// Of each of these tiles whose contents have an object `setup`, that object.
    pub fn setup_marks(&self, tiles: &[String]) -> Result<BTreeMap<String, Json>> {
        #[derive(Deserialize)]
        struct Contents<'a> {
            #[serde(borrow)]
            setup: &'a RawValue,
        }
        let mut rows = self.db().prepare_cached("SELECT tile, json FROM tiles WHERE tile IN (SELECT value FROM json_each(?))")?;
        let mut rows = rows.query([list(tiles)?])?;
        let mut marks = BTreeMap::new();
        while let Some(row) = rows.next()? {
            let json = row.get_ref(1)?.as_str().map_err(rusqlite::Error::from)?;
            if let Ok(Contents { setup }) = serde_json::from_str(json)
                && setup.get().starts_with('{')
            {
                marks.insert(row.get(0)?, setup.to_owned().into());
            }
        }
        Ok(marks)
    }

    /// The last writer of a tile's contents becomes nobody where it is one of `persons`, and so do they
    /// among its earlier contents; the contents and their version stay. Answers whether it was one of them.
    pub fn forget_writers(&self, tile: &str, persons: &[String]) -> Result<bool> {
        self.file.unnamed.borrow_mut().remove(tile);
        let (present, earlier) = self.file.change(|| self.forget_names(persons, Some(tile)))?;
        if present + earlier > 0 {
            self.file.empty_log()?;
        }
        Ok(present > 0)
    }

    /// `persons` are named nowhere any longer, for one tile or for all, and neither are the runs that wrote
    /// for them. Answers how many tiles they had written last, and how many earlier contents named them.
    pub fn forget_names(&self, persons: &[String], tile: Option<&str>) -> Result<(usize, usize)> {
        let persons = list(persons)?;
        let forget = |table: &str, columns: &str, by: &str| -> Result<usize> {
            let sql = format!("UPDATE {table} SET {columns} WHERE {by} IN (SELECT value FROM json_each(?1)) AND (?2 IS NULL OR tile = ?2)");
            Ok(self.db().prepare_cached(&sql)?.execute(params![persons, tile])?)
        };
        Ok((
            forget("tiles", "by_id = NULL, run = NULL", "by_id")?,
            forget("earlier", "by_id = NULL", "by_id")? + forget("earlier", "changed_by = NULL, changed_run = NULL", "changed_by")?,
        ))
    }
}

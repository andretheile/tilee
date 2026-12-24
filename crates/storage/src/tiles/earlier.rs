//! What a tile held before, which makes a change of it something that can be undone.
//!
//! Not every write is a change of its own. The contents before a write are kept, unless
//! - nothing changed: they still count as written by whoever wrote them first; or
//! - a script or another system replaces what a script or another system wrote: such contents come again
//!   by themselves, and their copies would fill the file; or
//! - the same person wrote just before, or the same run did whenever that was: the first contents stay, and
//!   what is told of the change is made anew.
//!
//! What is kept has a limit per tile, one in days and one per account; the oldest go first.
//!
//! A writer the tile may not name is stored as nobody, and without the run, as the hub knows whose run it
//! was. Such a person's writes in a row are told apart in memory alone ([`Unnamed`]).

use rusqlite::{OptionalExtension, Row, params};
use serde::Serialize;
use tilee_clock::Time;
use tilee_rules::data_changes::{Detail, changes};

use super::contents::{Kind, NewContents, Present, Writer, row_bytes};
use crate::error::Result;
use crate::file::Unnamed;
use crate::json::Json;
use crate::question::Account;

/// A person's writes at most this far apart are one change, which lasts at most this long.
const PAUSE: i64 = 2 * 60_000;
const LASTS: i64 = 10 * 60_000;

/// What is told of a change whose writes together changed nothing.
const NOTHING: &str = "null";

/// What a row takes besides its contents and what is told of the change.
const ROW_BYTES: i64 = 200;

/// Earlier contents, without the contents.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Earlier {
    pub id: i64,
    pub stored_at: Time,
    pub writer: Writer,
    /// The form the contents have; `None` for contents from before the hub kept it.
    pub data_version: Option<i64>,
    pub change: Change,
}

/// The change that replaced them.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub at: Time,
    pub until: Time,
    pub writer: Writer,
    /// It put earlier contents back: when those had been stored.
    pub put_back: Option<Time>,
    /// `None` when it cannot be told.
    pub changes: Option<Json>,
}

impl Earlier {
    const COLUMNS: &str = "id, stored_at, writer, by_id, other, data_version, changed_at, changed_until, changed_writer, changed_by, changed_other, put_back, changes";

    fn of(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get("id")?,
            stored_at: row.get("stored_at")?,
            writer: Writer { kind: row.get("writer")?, by: row.get("by_id")?, other: row.get("other")? },
            data_version: row.get("data_version")?,
            change: Change {
                at: row.get("changed_at")?,
                until: row.get("changed_until")?,
                writer: Writer { kind: row.get("changed_writer")?, by: row.get("changed_by")?, other: row.get("changed_other")? },
                put_back: row.get("put_back")?,
                changes: row.get("changes")?,
            },
        })
    }

    fn came_to_nothing(&self) -> bool {
        self.change.changes.as_ref().is_some_and(|changes| changes.text() == NOTHING)
    }
}

/// Who wrote what a tile holds, and what it held before, the newest first.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct History {
    pub updated_at: Option<Time>,
    /// `None` when it is not known who wrote what is there.
    pub present: Option<PresentWriter>,
    pub earlier: Vec<Earlier>,
}

#[derive(Debug, Serialize)]
pub struct PresentWriter {
    pub writer: Writer,
    pub run: Option<String>,
    /// The earlier contents that were replaced by what is there.
    pub replaced: Option<i64>,
}

#[derive(Debug, Default, Serialize)]
pub struct ChangesSince {
    pub changes: Vec<ChangeSince>,
    /// A change that counts is no longer kept, or may not be, so that these are not all.
    pub gone: bool,
}

#[derive(Debug, Serialize)]
pub struct ChangeSince {
    pub by: Option<String>,
    pub changes: Option<Json>,
}

/// What a run changed in a tile so far; `changes` is `None` when that cannot be told in one, as when
/// somebody else's change stands between two of its.
#[derive(Clone, Debug, Serialize)]
pub struct RunChanges {
    pub changes: Option<Json>,
}

/// How a run's change of a tile stands.
#[derive(Debug, Serialize)]
pub struct RunChange {
    /// What was there before was put back, and nothing changed since.
    pub back: bool,
    /// The earlier contents that undoing it puts back and the version they replace; `None` when somebody
    /// changed the tile since, as that would go with it.
    pub undo: Option<Undo>,
}

#[derive(Debug, Serialize)]
pub struct Undo {
    pub id: i64,
    pub base: Time,
}

/// A run's kept changes of a tile (?1, ?2), of all or only those recorded as a person's (?3), the first first.
const OF_RUN: &str = "tile = ?1 AND changed_run = ?2 AND (?3 IS NULL OR changed_by = ?3) AND changed_until > ?4 AND changes IS NOT 'null' ORDER BY id";

impl Account<'_> {
    fn oldest_kept(&self) -> Time {
        self.now.days_before(self.options.earlier_days)
    }

    /// Puts new contents in the place of a tile's present ones, `before`, and keeps those as the rule at the
    /// top says. Answers which earlier contents hold what was replaced, if any were kept.
    pub fn replace(&self, new: &NewContents, before: Option<Present>, json: &str, at: Time) -> Result<Option<i64>> {
        let other = new.person.as_deref().is_some_and(|person| person != self.id);
        let nameless = other && new.by.is_none();
        let alone = new.alone || new.put_back.is_some();
        let mut now = Present {
            updated_at: at,
            size: row_bytes(json),
            writer: Writer { kind: new.kind, by: new.by.clone(), other },
            run: new.run.clone().filter(|_| !nameless),
            data_version: new.data_version,
            since: self.now,
            last: (!alone).then_some(self.now),
            change: None,
        };
        if let Some(before) = before {
            if !alone && self.goes_on(new, nameless, &before) {
                now.since = before.since;
                now.change = before.change.map(|change| self.tell_anew(change, json)).transpose()?.flatten();
            } else {
                let was: String = self.db().prepare_cached("SELECT json FROM tiles WHERE tile = ?")?.query_one([&new.tile], |row| row.get(0))?;
                let machines = before.writer.kind.is_machine() && new.kind.is_machine();
                let told = if was == json { Some(NOTHING.to_owned()) } else { (!machines).then(|| tell(&was, json)).flatten() };
                if told.as_deref() == Some(NOTHING) {
                    let data_version = new.data_version.or(before.data_version);
                    self.put(&new.tile, &Present { updated_at: at, size: now.size, data_version, ..before }, json)?;
                    return Ok(None);
                }
                if !machines {
                    now.change = self.keep(new, &before, &was, &now, told)?;
                }
            }
        }
        self.put(&new.tile, &now, json)?;
        let mut unnamed = self.file.unnamed.borrow_mut();
        match new.person.clone().filter(|_| nameless) {
            Some(person) => unnamed.insert(new.tile.clone(), Unnamed { person, run: new.run.clone() }),
            None => unnamed.remove(&new.tile),
        };
        Ok(now.change)
    }

    /// Whether a write goes on with the change the present contents came with.
    fn goes_on(&self, new: &NewContents, nameless: bool, before: &Present) -> bool {
        let unnamed = self.file.unnamed.borrow();
        let unnamed = unnamed.get(&new.tile).filter(|unnamed| Some(&unnamed.person) == new.person.as_ref());
        let Some(last) = before.last.filter(|_| before.writer.kind == new.kind) else {
            return false;
        };
        if new.run.is_some() {
            return if nameless { unnamed.is_some_and(|unnamed| unnamed.run == new.run) } else { before.run == new.run };
        }
        let same = if nameless { unnamed.is_some() } else { new.by.is_some() && before.writer.by == new.by };
        let (pause, lasts) = (self.now.0 - last.0, self.now.0 - before.since.0);
        new.kind == Kind::Person && same && (0..=PAUSE).contains(&pause) && lasts <= LASTS
    }

    /// What a change that goes on did, from the contents it replaced to the newest. `None` when those are gone.
    fn tell_anew(&self, change: i64, json: &str) -> Result<Option<i64>> {
        let was: Option<String> = self.db().prepare_cached("SELECT json FROM earlier WHERE id = ?")?.query_one([change], |row| row.get(0)).optional()?;
        let Some(was) = was else { return Ok(None) };
        let told = tell(&was, json);
        let mut row = self.db().prepare_cached("UPDATE earlier SET changes = ?, size = ?, changed_until = ? WHERE id = ?")?;
        row.execute(params![told, size(&was, told.as_deref()), self.now, change])?;
        Ok(Some(change))
    }

    /// Keeps the contents that `now` replaces, unless they are more than an account may keep.
    fn keep(&self, new: &NewContents, before: &Present, was: &str, now: &Present, told: Option<String>) -> Result<Option<i64>> {
        // A change whose writes came to nothing was kept only as long as more could follow.
        self.db().prepare_cached("DELETE FROM earlier WHERE id = ? AND changes = 'null'")?.execute([before.change])?;
        let size = size(was, told.as_deref());
        if size > self.options.budgets.earlier {
            return Ok(None);
        }
        let mut row = self.db().prepare_cached(
            "INSERT INTO earlier (tile, stored_at, writer, by_id, other, data_version, changed_at, changed_until, changed_writer, changed_by, changed_other, changed_run, put_back, size, changes, json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
        )?;
        let id = row.insert(params![
            new.tile,
            before.updated_at,
            before.writer.kind,
            before.writer.by,
            before.writer.other,
            before.data_version,
            self.now,
            now.writer.kind,
            now.writer.by,
            now.writer.other,
            now.run,
            new.put_back,
            size,
            told,
            was,
        ])?;
        self.keep_within(&new.tile)?;
        Ok(Some(id))
    }

    fn keep_within(&self, tile: &str) -> Result<()> {
        let db = self.db();
        self.drop_old_earlier()?;
        db.prepare_cached("DELETE FROM earlier WHERE id IN (SELECT id FROM earlier WHERE tile = ? ORDER BY id DESC LIMIT -1 OFFSET ?)")?
            .execute(params![tile, self.options.earlier_per_tile])?;
        let mut bytes: i64 = db.prepare_cached("SELECT COALESCE(SUM(size), 0) FROM earlier")?.query_one([], |row| row.get(0))?;
        let mut last = None;
        let mut rows = db.prepare_cached("SELECT id, size FROM earlier ORDER BY id")?;
        let mut rows = rows.query([])?;
        while bytes > self.options.budgets.earlier
            && let Some(row) = rows.next()?
        {
            last = Some(row.get::<_, i64>(0)?);
            bytes -= row.get::<_, i64>(1)?;
        }
        drop(rows);
        db.prepare_cached("DELETE FROM earlier WHERE id <= ?")?.execute([last])?;
        Ok(())
    }

    pub fn drop_old_earlier(&self) -> Result<usize> {
        Ok(self.db().prepare_cached("DELETE FROM earlier WHERE changed_until <= ?")?.execute([self.oldest_kept()])?)
    }

    fn put(&self, tile: &str, row: &Present, json: &str) -> Result<()> {
        // A tile that is written is there: whatever said that it left is over.
        let mut put = self.db().prepare_cached(
            "INSERT INTO tiles (tile, updated_at, size, gone_since, writer, by_id, other, run, data_version, change_since, change_last, change_id, json) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (tile) DO UPDATE SET updated_at = excluded.updated_at, size = excluded.size, gone_since = NULL, writer = excluded.writer, by_id = excluded.by_id, other = excluded.other,
               run = excluded.run, data_version = excluded.data_version, change_since = excluded.change_since, change_last = excluded.change_last, change_id = excluded.change_id, json = excluded.json",
        )?;
        let Writer { kind, by, other } = &row.writer;
        put.execute(params![tile, row.updated_at, row.size, kind, by, other, row.run, row.data_version, row.since, row.last, row.change, json])?;
        Ok(())
    }

    /// Who wrote what a tile holds, and what can be put back, the newest first.
    pub fn history(&self, tile: &str) -> Result<History> {
        let present = self.present(tile)?;
        let sql = format!("SELECT {} FROM earlier WHERE tile = ? AND changed_until > ? AND changes IS NOT 'null' ORDER BY id DESC", Earlier::COLUMNS);
        let earlier: Vec<Earlier> = self.db().prepare_cached(&sql)?.query_map(params![tile, self.oldest_kept()], Earlier::of)?.collect::<rusqlite::Result<_>>()?;
        let updated_at = present.as_ref().map(|present| present.updated_at);
        let present = present.filter(|present| present.writer.kind != Kind::Unknown).map(|Present { writer, run, change, .. }| PresentWriter {
            writer,
            run,
            replaced: change.filter(|change| earlier.iter().any(|kept| kept.id == *change)),
        });
        Ok(History { updated_at, present, earlier })
    }

    pub fn earlier(&self, tile: &str, id: i64) -> Result<Option<(Earlier, Option<String>)>> {
        let sql = format!("SELECT {}, json FROM earlier WHERE id = ? AND tile = ? AND changed_until > ? AND changes IS NOT 'null'", Earlier::COLUMNS);
        let mut row = self.db().prepare_cached(&sql)?;
        Ok(row.query_one(params![id, tile, self.oldest_kept()], |row| Ok((Earlier::of(row)?, row.get("json")?))).optional()?)
    }

    /// Deletes a tile's earlier contents, their bytes included, and answers how many there were.
    pub fn drop_earlier(&self, tile: &str) -> Result<usize> {
        let gone = self.db().prepare_cached("DELETE FROM earlier WHERE tile = ?")?.execute([tile])?;
        if gone > 0 {
            self.file.empty_log()?;
        }
        Ok(gone)
    }

    /// What was changed in a tile since a moment by others than `reader`, the first first. Of a change that
    /// began before it, `changes` is `None`, as it holds what was there already.
    pub fn changes_since(&self, tile: &str, since: Time, reader: &str) -> Result<ChangesSince> {
        let counts = |writer: &Writer| self.is_news(writer, reader);
        // Most tiles were not written at all since then, and a board asks for all of its tiles at once.
        let Some(present) = self.present(tile)?.filter(|present| present.updated_at > since) else {
            return Ok(ChangesSince::default());
        };
        // Also what came to nothing: it is no news, but it says that nothing before it is missing.
        let sql = format!("SELECT {} FROM earlier WHERE tile = ? AND changed_until > ? ORDER BY id", Earlier::COLUMNS);
        let kept: Vec<Earlier> = self.db().prepare_cached(&sql)?.query_map(params![tile, since], Earlier::of)?.collect::<rusqlite::Result<_>>()?;
        let gone = self.misses_some(tile, since, &present, &kept, counts)?;
        let changes = kept
            .into_iter()
            .filter(|kept| !kept.came_to_nothing() && counts(&kept.change.writer))
            .map(|Earlier { change, .. }| ChangeSince { by: change.writer.by, changes: change.changes.filter(|_| change.at > since) })
            .collect();
        Ok(ChangesSince { changes, gone })
    }

    fn misses_some(&self, tile: &str, since: Time, present: &Present, kept: &[Earlier], counts: impl Fn(&Writer) -> bool) -> Result<bool> {
        let db = self.db();
        // What is there was written since by somebody who counts, and what it replaced was not kept: the
        // first contents of a tile, contents too large to keep, or the person deleted them.
        if present.last.unwrap_or(present.since) > since && counts(&present.writer) && !db.prepare_cached("SELECT 1 FROM earlier WHERE id = ?")?.exists([present.change])? {
            return Ok(true);
        }
        // The oldest go first: while one from before that moment is kept, or the first since then replaced
        // contents from before it, none between them is missing.
        let Some(first) = kept.first().filter(|first| first.stored_at > since) else {
            return Ok(false);
        };
        if db.prepare_cached("SELECT 1 FROM earlier WHERE tile = ? AND changed_until <= ? LIMIT 1")?.exists(params![tile, since])? {
            return Ok(false);
        }
        Ok(counts(&first.writer) || kept.len() as i64 >= self.options.earlier_per_tile || since <= self.oldest_kept())
    }

    /// Whether what somebody wrote is news for `reader`: written by a person, or for one in that moment, who
    /// is not the reader.
    fn is_news(&self, writer: &Writer, reader: &str) -> bool {
        if !matches!(writer.kind, Kind::Person | Kind::Assistant | Kind::App) {
            return false;
        }
        if reader == self.id {
            return writer.other;
        }
        match &writer.by {
            _ if !writer.other => true,
            // Somebody the tile may not name. What a person did themselves is never asked for by them, as it
            // counts as a look at the tile; what their assistant or an app did for them may be, so it is not told.
            None => writer.kind == Kind::Person,
            Some(by) => by != reader,
        }
    }

    pub fn changes_of_run(&self, tile: &str, run: &str, by: Option<&str>) -> Result<Option<RunChanges>> {
        let mut rows = self.db().prepare_cached(&format!("SELECT changes FROM earlier WHERE {OF_RUN}"))?;
        let mut kept: Vec<Option<Json>> = rows.query_map(params![tile, run, by, self.oldest_kept()], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?;
        let only = kept.len() == 1;
        Ok(kept.pop().map(|changes| RunChanges { changes: changes.filter(|_| only) }))
    }

    /// How a run's change of a tile stands; `None` when nothing is kept of it.
    pub fn run_change(&self, tile: &str, run: &str, by: Option<&str>) -> Result<Option<RunChange>> {
        let mut rows = self.db().prepare_cached(&format!("SELECT id, stored_at FROM earlier WHERE {OF_RUN}"))?;
        let kept: Vec<(i64, Time)> = rows.query_map(params![tile, run, by, self.oldest_kept()], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        let (Some((first, stored_at)), Some(present)) = (kept.first(), self.present(tile)?) else {
            return Ok(None);
        };
        let back = self.db().prepare_cached("SELECT 1 FROM earlier WHERE id = ? AND id > ? AND put_back = ?")?.exists(params![present.change, first, stored_at])?;
        let last = kept.len() == 1 && present.run.as_deref() == Some(run) && present.change == Some(*first);
        Ok(Some(RunChange { back, undo: last.then_some(Undo { id: *first, base: present.updated_at }) }))
    }
}

/// What changed, as a row holds it; `None` when it cannot be told.
fn tell(was: &str, is: &str) -> Option<String> {
    serde_json::to_string(&changes(was, is, Detail::Brief).ok()?).ok()
}

fn size(json: &str, told: Option<&str>) -> i64 {
    json.len() as i64 + told.map_or(0, |told| told.len() as i64) + ROW_BYTES
}

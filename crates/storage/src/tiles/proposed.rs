//! Contents that the assistant or a tile's own reader made for a tile, kept in the file of the person who
//! decides until they take them over or say no, also for a tile that somebody else shares with them.
//!
//! Once a proposal is answered its contents go, with their bytes; the row stays as long as a proposal is
//! kept, so that the card under the answer can say what became of it. One made by the same run or the same
//! routine, or from the same source, takes the place of the one before it for that tile.

use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use tilee_clock::Time;
use tilee_rules::data_changes::{Changes, Detail, changes};

use crate::error::Result;
use crate::json::Json;
use crate::question::Account;

/// What a row takes besides its contents and what is told of them.
const ROW_BYTES: usize = 200;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewProposal {
    pub tile: String,
    /// The version they were made from, and what it holds.
    pub base: Option<Time>,
    pub before: Option<String>,
    /// What they came from, such as a file's name.
    pub from: String,
    pub run: String,
    pub routine: Option<String>,
    pub conversation: String,
    pub data_version: Option<i64>,
    /// What the tile's own reader said of the file it read.
    pub read: Option<Json>,
}

/// A proposal without its contents.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Proposal {
    pub id: i64,
    pub tile: String,
    pub at: Time,
    pub base: Option<Time>,
    pub from: String,
    pub run: String,
    pub routine: Option<String>,
    pub conversation: String,
    pub data_version: Option<i64>,
    /// `open` while it waits; then what became of it.
    pub state: String,
    pub taken: Option<Taken>,
    /// What taking it over changes, or changed; `None` when that cannot be told, and once the answer was no.
    pub changes: Option<Json>,
    pub read: Option<Json>,
}

/// The version that taking a proposal over stored, and the earlier contents with what was there before.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Taken {
    pub at: Time,
    pub earlier: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProposalAnswer {
    Taken(Taken),
    No,
    /// It is to be made again.
    Again,
    /// The tile is no longer the person's to change.
    Gone,
    /// What was there before it was taken over is there again.
    Back,
}

/// What was kept of a new proposal.
#[derive(Debug, Serialize)]
pub struct Proposed {
    pub id: i64,
    /// How many that waited it took the place of.
    pub replaced: usize,
    pub changes: Option<Changes>,
}

impl Proposal {
    const COLUMNS: &str = "id, tile, made_at, base, source, run, routine, conversation, data_version, state, taken_at, earlier_id, changes, reader";

    fn of(row: &Row<'_>) -> rusqlite::Result<Self> {
        let earlier = row.get("earlier_id")?;
        Ok(Self {
            id: row.get("id")?,
            tile: row.get("tile")?,
            at: row.get("made_at")?,
            base: row.get("base")?,
            from: row.get("source")?,
            run: row.get("run")?,
            routine: row.get("routine")?,
            conversation: row.get("conversation")?,
            data_version: row.get("data_version")?,
            state: row.get("state")?,
            taken: row.get::<_, Option<_>>("taken_at")?.map(|at| Taken { at, earlier }),
            changes: row.get("changes")?,
            read: row.get("reader")?,
        })
    }
}

/// Closes proposals: what they hold goes, and what they would change is told no longer.
const CLOSE: &str = "UPDATE proposed SET state = ?1, json = NULL, changes = NULL, reader = NULL, size = 0 WHERE state = 'open' AND";

impl Account<'_> {
    fn oldest_proposed(&self) -> Time {
        self.now.days_before(self.options.proposed_days)
    }

    /// Keeps contents proposed for a tile; `None` when they are what it holds already.
    pub fn propose(&self, new: &NewProposal, json: &str) -> Result<Option<Proposed>> {
        let changes = match changes(new.before.as_deref().unwrap_or("null"), json, Detail::Full) {
            Ok(None) => return Ok(None),
            Ok(changes) => changes,
            Err(_) => None,
        };
        let told = changes.as_ref().map(serde_json::to_string).transpose()?;
        let size = json.len() + told.as_ref().map_or(0, String::len) + new.read.as_ref().map_or(0, |read| read.text().len()) + ROW_BYTES;
        self.file.change(|| {
            let db = self.db();
            self.drop_old_proposed()?;
            let replaced = db.prepare_cached(&format!("{CLOSE} tile = ?2 AND (run = ?3 OR source = ?4 OR routine = ?5)"))?.execute(params![
                "replaced",
                new.tile,
                new.run,
                new.from,
                new.routine
            ])?;
            let id = db
                .prepare_cached(
                    "INSERT INTO proposed (tile, made_at, base, source, run, routine, conversation, data_version, state, size, changes, reader, json)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)",
                )?
                .insert(params![new.tile, self.now, new.base, new.from, new.run, new.routine, new.conversation, new.data_version, size as i64, told, new.read, json])?;
            self.keep_proposed_within(&new.tile, id)?;
            Ok(Some(Proposed { id, replaced, changes }))
        })
    }

    /// The limits: as many as may wait for a tile, as much as an account's may hold, and as many as are
    /// kept in all. The oldest go first, and never the newest one, `id`.
    fn keep_proposed_within(&self, tile: &str, id: i64) -> Result<()> {
        let db = self.db();
        db.prepare_cached(&format!("{CLOSE} id IN (SELECT id FROM proposed WHERE tile = ?2 AND state = 'open' ORDER BY id DESC LIMIT -1 OFFSET ?3)"))?.execute(params![
            "gone",
            tile,
            self.options.budgets.proposed_per_tile
        ])?;
        let mut bytes: i64 = db.prepare_cached("SELECT COALESCE(SUM(size), 0) FROM proposed")?.query_one([], |row| row.get(0))?;
        if bytes > self.options.budgets.proposed {
            let mut waiting = db.prepare_cached("SELECT id, size FROM proposed WHERE state = 'open' AND id <> ? ORDER BY id")?;
            let waiting: Vec<(i64, i64)> = waiting.query_map([id], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
            for (id, size) in waiting {
                if bytes > self.options.budgets.proposed {
                    db.prepare_cached(&format!("{CLOSE} id = ?2"))?.execute(params!["gone", id])?;
                    bytes -= size;
                }
            }
        }
        db.prepare_cached("DELETE FROM proposed WHERE id IN (SELECT id FROM proposed ORDER BY id DESC LIMIT -1 OFFSET ?)")?.execute([self.options.budgets.proposed_rows])?;
        Ok(())
    }

    pub fn drop_old_proposed(&self) -> Result<usize> {
        Ok(self.db().prepare_cached("DELETE FROM proposed WHERE made_at <= ?")?.execute([self.oldest_proposed()])?)
    }

    /// Every one that is kept, the newest first.
    pub fn proposed(&self) -> Result<Vec<Proposal>> {
        let sql = format!("SELECT {} FROM proposed WHERE made_at > ? ORDER BY id DESC", Proposal::COLUMNS);
        Ok(self.db().prepare_cached(&sql)?.query_map([self.oldest_proposed()], Proposal::of)?.collect::<rusqlite::Result<_>>()?)
    }

    pub fn proposal(&self, id: i64) -> Result<Option<(Proposal, Option<String>)>> {
        let sql = format!("SELECT {}, json FROM proposed WHERE id = ? AND made_at > ?", Proposal::COLUMNS);
        Ok(self.db().prepare_cached(&sql)?.query_one(params![id, self.oldest_proposed()], |row| Ok((Proposal::of(row)?, row.get("json")?))).optional()?)
    }

    /// Answers whether the proposal still waited for this answer.
    pub fn answer_proposal(&self, id: i64, answer: &ProposalAnswer) -> Result<bool> {
        let db = self.db();
        let close = |state: &str| -> Result<usize> { Ok(db.prepare_cached(&format!("{CLOSE} id = ?2"))?.execute(params![state, id])?) };
        let answered = match answer {
            ProposalAnswer::Back => return Ok(db.prepare_cached("UPDATE proposed SET state = 'back' WHERE id = ? AND state = 'taken'")?.execute([id])? > 0),
            // What it changed stays told.
            ProposalAnswer::Taken(Taken { at, earlier }) => db
                .prepare_cached("UPDATE proposed SET state = 'taken', json = NULL, size = 0, taken_at = ?, earlier_id = ? WHERE id = ? AND state = 'open'")?
                .execute(params![at, earlier, id])?,
            ProposalAnswer::No => close("no")?,
            ProposalAnswer::Again => close("again")?,
            ProposalAnswer::Gone => close("gone")?,
        };
        if answered > 0 {
            self.file.empty_log()?;
        }
        Ok(answered > 0)
    }
}

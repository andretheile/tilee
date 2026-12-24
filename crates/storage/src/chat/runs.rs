use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tilee_clock::Time;

use super::Session;
use crate::error::Result;
use crate::json::Json;
use crate::question::Account;

/// What is looked for in a run.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Run {
    id: String,
    conversation: String,
    status: String,
    routine: Option<Routine>,
    ended_at: Option<Time>,
}

#[derive(Debug, Deserialize)]
struct Routine {
    id: String,
}

/// A run that waits or goes, with the message it answers.
#[derive(Debug, Serialize)]
pub struct Underway {
    pub run: Json,
    pub message: Option<Json>,
}

#[derive(Debug, Serialize)]
pub struct Report {
    pub run: Json,
    pub message: Option<Json>,
    /// What its message was sent with.
    pub key: Option<String>,
    pub answer: Option<Json>,
    /// The notice that it left no answer.
    pub failure: Option<Json>,
}

/// A run with the id of its answer.
#[derive(Debug, Serialize)]
pub struct Marked {
    pub run: Json,
    pub answer: Option<String>,
}

/// A run with its answer.
#[derive(Debug, Serialize)]
pub struct Answered {
    pub run: Json,
    pub answer: Json,
}

impl Account<'_> {
    /// Keeps a new run, in its agent session.
    pub(super) fn queue(&self, run: &Json, session: &Session) -> Result<()> {
        self.put_run(run)?;
        let Run { id, .. } = serde_json::from_str(run.text())?;
        self.db().prepare_cached("UPDATE runs SET run = json_set(run, '$.session', ?, '$.startsSession', json(?)) WHERE id = ?")?.execute(params![
            session.session,
            if session.fresh { "true" } else { "false" },
            id
        ])?;
        Ok(())
    }

    pub(super) fn put_run(&self, run: &Json) -> Result<()> {
        let Run { id, conversation, status, routine, ended_at } = serde_json::from_str(run.text())?;
        self.db()
            .prepare_cached(
                "INSERT INTO runs (id, conversation, status, routine, ended_at, run) VALUES (?, ?, ?, ?, ?, ?)
                 ON CONFLICT (id) DO UPDATE SET status = excluded.status, ended_at = excluded.ended_at, run = excluded.run",
            )?
            .execute(params![id, conversation, status, routine.map(|routine| routine.id), ended_at, run])?;
        Ok(())
    }

    pub fn run(&self, id: &str) -> Result<Option<Json>> {
        Ok(self.db().prepare_cached("SELECT run FROM runs WHERE id = ?")?.query_one([id], |row| row.get(0)).optional()?)
    }

    pub(super) fn runs(&self, ids: &[String]) -> Result<Vec<Json>> {
        let mut rows = self.db().prepare_cached("SELECT run FROM runs WHERE id IN (SELECT value FROM json_each(?)) ORDER BY seq")?;
        Ok(rows.query_map([serde_json::to_string(ids)?], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    /// The runs that wait or go, the first asked for first.
    pub fn underway(&self) -> Result<Vec<Underway>> {
        let mut rows =
            self.db().prepare_cached("SELECT r.run, m.message FROM runs r LEFT JOIN messages m ON m.id = r.run ->> '$.message' WHERE r.ended_at IS NULL ORDER BY r.seq")?;
        Ok(rows.query_map([], |row| Ok(Underway { run: row.get(0)?, message: row.get(1)? }))?.collect::<rusqlite::Result<_>>()?)
    }

    /// Whether there is a run that waits or goes.
    pub(crate) fn runs_any(&self) -> Result<bool> {
        Ok(self.db().prepare_cached("SELECT EXISTS (SELECT 1 FROM runs WHERE ended_at IS NULL)")?.query_one([], |row| row.get(0))?)
    }

    /// What became of a run until now.
    pub fn report(&self, id: &str) -> Result<Option<Report>> {
        let Some(run) = self.run(id)? else { return Ok(None) };
        let (message, key) = self
            .db()
            .prepare_cached("SELECT m.message, m.key FROM runs r JOIN messages m ON m.id = r.run ->> '$.message' WHERE r.id = ?")?
            .query_one([id], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?
            .unwrap_or_default();
        let last = |of: &str| -> Result<Option<Json>> {
            let sql = format!("SELECT message FROM messages WHERE run = ? AND {of} ORDER BY seq DESC LIMIT 1");
            Ok(self.db().prepare_cached(&sql)?.query_one([id], |row| row.get(0)).optional()?)
        };
        let answer = last("role = 'agent'")?;
        let failure = last("notice IN ('failed', 'auth', 'cancelled', 'unavailable')")?;
        Ok(Some(Report { run, message, key, answer, failure }))
    }

    /// The runs whose ids go on with one of these marks after `run_`, each with the id of its answer when that is among the
    /// `newest` messages of its conversation.
    pub fn marked(&self, marks: &impl Serialize, newest: i64) -> Result<Vec<Marked>> {
        let mut rows = self.db().prepare_cached(
            "SELECT r.run, (SELECT m.id FROM (SELECT seq, id, run, role FROM messages WHERE conversation = r.conversation ORDER BY seq DESC LIMIT ?2) m
                             WHERE m.run = r.id AND m.role = 'agent' ORDER BY m.seq DESC LIMIT 1)
               FROM runs r WHERE substr(r.id, 5, 8) IN (SELECT value FROM json_each(?1)) ORDER BY r.seq",
        )?;
        let marked = rows.query_map(params![serde_json::to_string(marks)?, newest], |row| Ok(Marked { run: row.get(0)?, answer: row.get(1)? }))?;
        Ok(marked.collect::<rusqlite::Result<_>>()?)
    }

    /// The last report of each routine since then, for those that have one.
    pub fn reports(&self, routines: &[String], since: Time) -> Result<Vec<Answered>> {
        let mut last = self.db().prepare_cached(
            "SELECT r.run, m.message FROM runs r JOIN messages m ON m.run = r.id AND m.role = 'agent'
              WHERE r.routine = ? AND r.status = 'done' AND r.ended_at >= ? ORDER BY m.seq DESC LIMIT 1",
        )?;
        let reports = routines.iter().map(|routine| last.query_one(params![routine, since], |row| Ok(Answered { run: row.get(0)?, answer: row.get(1)? })).optional());
        Ok(reports.collect::<rusqlite::Result<Vec<_>>>()?.into_iter().flatten().collect())
    }
}

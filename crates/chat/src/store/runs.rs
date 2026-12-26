use std::collections::BTreeSet;

use rusqlite::{OptionalExtension, params};
use tilee_kit::{Account, Answer, Own, Time};
use tilee_storage::Json;

use crate::message::{Message, Notice};
use crate::run::{Kept, Run};

/// A run that waits or goes, with the message that it answers.
pub(crate) struct Waits {
    pub run: Json,
    pub message: Option<Json>,
}

/// What became of a run until now.
pub(crate) struct Report {
    pub run: Kept,
    pub message: Option<Message>,
    /// What its message was sent with.
    pub key: Option<String>,
    pub answer: Option<Message>,
    /// The notice that it left no answer.
    pub failure: Option<Message>,
}

/// What a notice is about that stands where a run left no answer.
const FAILURES: [Notice; 4] = [Notice::Failed, Notice::Auth, Notice::Cancelled, Notice::Unavailable];

/// Writes what became of a run, or adds a new one.
pub(crate) fn keep_run(own: &Own<'_>, kept: &Kept) -> Answer<()> {
    let Run { id, conversation, status, routine, ended_at, .. } = &kept.run;
    own.db()
        .prepare_cached(
            "INSERT INTO runs (id, conversation, status, routine, ended_at, run) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET status = excluded.status, ended_at = excluded.ended_at, run = excluded.run",
        )?
        .execute(params![id, conversation.to_string(), super::word(status)?, routine.as_ref().map(|routine| &routine.id), ended_at, Json::of(kept)?])?;
    Ok(())
}

pub(crate) fn run(own: &Account<'_>, id: &str) -> Answer<Option<Json>> {
    Ok(own.db().prepare_cached("SELECT run FROM runs WHERE id = ?")?.query_one([id], |row| row.get(0)).optional()?)
}

/// The runs that wait or go, the first asked for first.
pub(crate) fn underway(own: &Account<'_>) -> tilee_storage::Result<Vec<Waits>> {
    let mut rows = own.db().prepare_cached("SELECT r.run, m.message FROM runs r LEFT JOIN messages m ON m.id = r.run ->> '$.message' WHERE r.ended_at IS NULL ORDER BY r.seq")?;
    Ok(rows.query_map([], |row| Ok(Waits { run: row.get(0)?, message: row.get(1)? }))?.collect::<rusqlite::Result<_>>()?)
}

pub(crate) fn report(own: &Account<'_>, id: &str) -> Answer<Option<Report>> {
    let Some(kept) = run(own, id)? else { return Ok(None) };
    let (message, key): (Option<Json>, _) = own
        .db()
        .prepare_cached("SELECT m.message, m.key FROM runs r JOIN messages m ON m.id = r.run ->> '$.message' WHERE r.id = ?")?
        .query_one([id], |row| Ok((row.get(0)?, row.get(1)?)))
        .optional()?
        .unwrap_or_default();
    let read = |message: Option<Json>| -> Answer<Option<Message>> { Ok(message.map(|message| message.read()).transpose()?) };
    let answer =
        own.db().prepare_cached("SELECT message FROM messages WHERE run = ? AND role = 'agent' ORDER BY seq DESC LIMIT 1")?.query_one([id], |row| row.get(0)).optional()?;
    let failure = own
        .db()
        .prepare_cached("SELECT message FROM messages WHERE run = ? AND notice IN (SELECT value FROM json_each(?)) ORDER BY seq DESC LIMIT 1")?
        .query_one(params![id, Json::of(&FAILURES)?], |row| row.get(0))
        .optional()?;
    Ok(Some(Report { run: kept.read()?, message: read(message)?, key, answer: read(answer)?, failure: read(failure)? }))
}

/// The runs whose ids go on with one of these marks after `run_`, each with the id of its answer when that is among the
/// `newest` messages of its conversation.
pub(crate) fn marked(own: &Account<'_>, marks: &BTreeSet<String>, newest: i64) -> Answer<Vec<(Kept, Option<String>)>> {
    let mut rows = own.db().prepare_cached(
        "SELECT r.run, (SELECT m.id FROM (SELECT seq, id, run, role FROM messages WHERE conversation = r.conversation ORDER BY seq DESC LIMIT ?2) m
                         WHERE m.run = r.id AND m.role = 'agent' ORDER BY m.seq DESC LIMIT 1)
           FROM runs r WHERE substr(r.id, 5, 8) IN (SELECT value FROM json_each(?1)) ORDER BY r.seq",
    )?;
    let marked = rows.query_map(params![Json::of(marks)?, newest], |row| Ok((row.get::<_, Json>(0)?, row.get(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    marked.into_iter().map(|(run, answer)| Ok((run.read()?, answer))).collect()
}

/// The last answer of each routine since then, with its run, for those that have one.
pub(crate) fn reports(own: &Account<'_>, routines: &[String], since: Time) -> Answer<Vec<(Kept, Message)>> {
    let mut last = own.db().prepare_cached(
        "SELECT r.run, m.message FROM runs r JOIN messages m ON m.run = r.id AND m.role = 'agent'
          WHERE r.routine = ? AND r.status = 'done' AND r.ended_at >= ? ORDER BY m.seq DESC LIMIT 1",
    )?;
    let mut reports = Vec::new();
    for routine in routines {
        if let Some((run, answer)) = last.query_one(params![routine, since], |row| Ok((row.get::<_, Json>(0)?, row.get::<_, Json>(1)?))).optional()? {
            reports.push((run.read()?, answer.read()?));
        }
    }
    Ok(reports)
}

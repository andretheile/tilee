//! What an agent session was told already and what not, by where its last answer stands among the messages.

use rusqlite::{OptionalExtension, Row, ToSql, params};
use serde::Serialize;
use tilee_clock::Time;

use crate::error::Result;
use crate::json::Json;
use crate::question::Account;

/// A message among those of every conversation, with its run when that is kept.
#[derive(Debug, Serialize)]
pub struct Placed {
    pub seq: i64,
    pub message: Json,
    pub run: Option<Json>,
}

#[derive(Debug, Serialize)]
pub struct Unheard {
    /// Where the message that is answered stands, when it is kept.
    pub message: Option<i64>,
    /// What routines wrote in its conversation, the newest first.
    pub here: Vec<Placed>,
    /// The same for each conversation whose reports arrive on the phone too.
    pub phone: Vec<Vec<Placed>>,
}

const WITH_RUN: &str = "messages m LEFT JOIN runs r ON r.id = m.run";

/// What a routine wrote: its report, or a text it sent to the person.
const BY_ROUTINE: &str = "(m.role = 'agent' AND m.message ->> '$.routine.id' IS NOT NULL OR m.notice = 'told' AND r.routine IS NOT NULL)";

impl Account<'_> {
    /// Since when what happened is news to a run of the conversation, or of the routine; `None` when nothing says.
    pub fn news_since(&self, conversation: &str, agent: &str, routine: Option<&str>, run: &str) -> Result<Option<Time>> {
        if let Some(routine) = routine {
            let last = "SELECT MAX(run ->> '$.startedAt') FROM runs WHERE routine = ? AND id != ? AND status = 'done'";
            return Ok(self.db().prepare_cached(last)?.query_one([routine, run], |row| at(row, 0))?);
        }
        let (started, answered) = (self.session_start(conversation, i64::MAX)?, self.answered_last(conversation, agent, false)?);
        let when = if answered > started { "COALESCE(r.run ->> '$.startedAt', m.message ->> '$.at')" } else { "m.message ->> '$.at'" };
        let sql = format!("SELECT {when} FROM {WITH_RUN} WHERE m.seq = ?");
        Ok(self.db().prepare_cached(&sql)?.query_one([started.max(answered)], |row| at(row, 0)).optional()?.flatten())
    }

    /// What routines wrote that the agent session of a message's conversation was not told; for a message from the phone
    /// also what they wrote in the conversations of `phone` since `since`.
    pub fn unheard(&self, conversation: &str, agent: &str, message: &str, phone: &[String], since: Time, newest: i64) -> Result<Unheard> {
        let message = self.db().prepare_cached("SELECT seq FROM messages WHERE id = ?")?.query_one([message], |row| row.get(0)).optional()?;
        let started = self.session_start(conversation, message.unwrap_or(i64::MAX))?;
        let here = self.by_routines(conversation, started.max(self.answered_last(conversation, agent, false)?), None, newest)?;
        // What the session was told with the last message from the phone is not told again. A new conversation
        // ends what was said in its own only.
        let told = if phone.is_empty() { 0 } else { self.answered_last(conversation, agent, true)? };
        let told = if told > started { told } else { 0 };
        let phone = phone.iter().map(|chat| self.by_routines(chat, self.session_start(chat, i64::MAX)?.max(told), Some(since), newest)).collect::<Result<_>>()?;
        Ok(Unheard { message, here, phone })
    }

    /// What a routine wrote in a conversation, the newest first.
    pub fn by_routine(&self, conversation: &str, routine: &str, newest: i64) -> Result<Vec<Placed>> {
        self.placed(&format!("m.conversation = ? AND {BY_ROUTINE} AND COALESCE(m.message ->> '$.routine.id', r.routine) = ?"), params![conversation, routine, newest])
    }

    /// What was said in a conversation after a message, and by the person while that routine's run went, which it was not
    /// told: a message whose own run came after it. The newest first.
    pub fn since_run(&self, conversation: &str, run: &str, after: i64, newest: i64) -> Result<Vec<Placed>> {
        self.placed(
            "m.conversation = ?1 AND m.run IS NOT NULL AND m.run != ?2
             AND (m.seq > ?3 OR m.role = 'user' AND r.seq > (SELECT seq FROM runs WHERE id = ?2))
             AND (m.role IN ('user', 'agent') OR m.notice = 'told' AND r.id IS NOT NULL)",
            params![conversation, run, after, newest],
        )
    }

    /// The newest things that routines wrote in a conversation after a message.
    fn by_routines(&self, conversation: &str, after: i64, since: Option<Time>, newest: i64) -> Result<Vec<Placed>> {
        let since = since.map(|since| since.to_string()).unwrap_or_default();
        self.placed(&format!("m.conversation = ? AND m.seq > ? AND m.message ->> '$.at' >= ? AND {BY_ROUTINE}"), params![conversation, after, since, newest])
    }

    /// The newest messages that are `which`, the newest first. The last parameter is how many.
    fn placed(&self, which: &str, params: &[&dyn ToSql]) -> Result<Vec<Placed>> {
        let mut rows = self.db().prepare_cached(&format!("SELECT m.seq, m.message, r.run FROM {WITH_RUN} WHERE {which} ORDER BY m.seq DESC LIMIT ?"))?;
        let placed = rows.query_map(params, |row| Ok(Placed { seq: row.get(0)?, message: row.get(1)?, run: row.get(2)? }))?;
        Ok(placed.collect::<rusqlite::Result<_>>()?)
    }

    /// Where the agent session began that a message is in: at the last divider before it, or 0.
    fn session_start(&self, conversation: &str, before: i64) -> Result<i64> {
        let sql = "SELECT COALESCE(MAX(seq), 0) FROM messages WHERE conversation = ? AND notice = 'conversation' AND seq < ?";
        Ok(self.db().prepare_cached(sql)?.query_one(params![conversation, before], |row| row.get(0))?)
    }

    /// The newest answer that `agent` gave to a person there and that ended well: its run was told everything
    /// before it. A message sent as it is was told nothing, so its answer does not count. The run of an old
    /// answer may be gone: it counts. `phone`: only an answer to a message by Telegram.
    fn answered_last(&self, conversation: &str, agent: &str, phone: bool) -> Result<i64> {
        let from_phone = if phone { "JOIN messages q ON q.id = r.run ->> '$.message' AND q.message ->> '$.channel' = 'telegram'" } else { "" };
        let sql = format!(
            "SELECT COALESCE(MAX(m.seq), 0) FROM {WITH_RUN} {from_phone} WHERE m.conversation = ? AND m.role = 'agent' AND m.message ->> '$.routine.id' IS NULL
                AND (r.id IS NULL OR r.status = 'done' AND NOT r.run ->> '$.raw' AND r.run ->> '$.agent' = ?)"
        );
        Ok(self.db().prepare_cached(&sql)?.query_one([conversation, agent], |row| row.get(0))?)
    }
}

/// A moment that stands in a record as text.
fn at(row: &Row<'_>, column: usize) -> rusqlite::Result<Option<Time>> {
    Ok(row.get::<_, Option<String>>(column)?.and_then(|text| text.parse().ok()))
}

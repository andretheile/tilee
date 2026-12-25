//! The account's chat: what was said in each of its conversations, and the runs of its agents. Both are the
//! hub's own records, kept as it gave them, beside the few columns that something is looked for by. Of each
//! conversation the newest messages and runs are kept.

mod heard;
mod runs;
mod whole;

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::account::{Account, Own};
use crate::error::Result;
use crate::json::Json;
pub use heard::Placed;
pub use runs::Underway;
pub use whole::{ArchivedChat, ArchivedSession};

/// What is looked for in a message.
#[derive(Debug, Deserialize)]
struct Message {
    id: String,
    conversation: String,
    role: String,
    notice: Option<String>,
    run: Option<String>,
}

/// What came of a message that was sent before with the same key.
#[derive(Debug)]
pub struct Taken {
    pub message: Json,
    /// The notice after it: the hub's answer to a command.
    pub answer: Option<Json>,
    pub run: Option<Json>,
}

/// What a message was given.
#[derive(Debug)]
pub enum Posted {
    Taken(Taken),
    /// The agent session its run is in, and whether the run starts it. Null without a run.
    Kept(Option<Session>),
}

#[derive(Debug)]
pub struct Session {
    pub session: String,
    /// Its next run starts it.
    pub fresh: bool,
}

impl Own<'_> {
    /// Adds a person's message with the run that answers it, or without one where the hub does; `session` names the
    /// conversation's agent session if it has none. When the `key` was used before, nothing is added.
    pub fn post(&self, message: &Json, key: Option<&str>, run: Option<&Json>, session: &str) -> Result<Posted> {
        if let Some(key) = key
            && let Some(taken) = self.taken(key)?
        {
            return Ok(Posted::Taken(taken));
        }
        let conversation = self.say(message, key)?;
        let Some(run) = run else { return Ok(Posted::Kept(None)) };
        let session = self.next_session(&conversation, session)?;
        self.queue(run, &session)?;
        Ok(Posted::Kept(Some(session)))
    }

    /// Writes what became of a run, or adds a new one, and adds what is said with that.
    pub fn keep_run(&self, run: Option<&Json>, messages: &[Json]) -> Result<()> {
        if let Some(run) = run {
            self.put_run(run)?;
        }
        for message in messages {
            self.say(message, None)?;
        }
        Ok(())
    }

    /// The conversation's next run starts the agent session `session`. The answer is the divider that stands at the end
    /// of the conversation then: the one before, if nothing was said since.
    pub fn new_session(&self, session: &str, divider: Json) -> Result<Json> {
        let Message { conversation, notice, .. } = serde_json::from_str(divider.text())?;
        self.db()
            .prepare_cached("INSERT INTO sessions (conversation, session, fresh) VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET session = excluded.session, fresh = 1")?
            .execute([&conversation, session])?;
        let last = self
            .db()
            .prepare_cached("SELECT notice, message FROM messages WHERE conversation = ? ORDER BY seq DESC LIMIT 1")?
            .query_one([&conversation], |row| Ok((row.get::<_, Option<String>>(0)?, row.get(1)?)))
            .optional()?;
        match last {
            Some((last, message)) if last == notice => Ok(message),
            _ => {
                self.say(&divider, None)?;
                Ok(divider)
            }
        }
    }

    /// Deletes a conversation with its runs and its agent session. The answer are the files that its messages carried.
    pub fn end_conversation(&self, conversation: &str) -> Result<Vec<String>> {
        let files = self
            .db()
            .prepare_cached(
                "SELECT DISTINCT file.value ->> '$.id' FROM messages, json_each(message, '$.attachments') file WHERE conversation = ? AND file.value ->> '$.id' IS NOT NULL",
            )?
            .query_map([conversation], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for part in ["DELETE FROM messages WHERE conversation = ?", "DELETE FROM runs WHERE conversation = ?", "DELETE FROM sessions WHERE conversation = ?"] {
            self.db().prepare_cached(part)?.execute([conversation])?;
        }
        self.file.empty_log()?;
        Ok(files)
    }
}

impl Account<'_> {
    /// Adds a message to its conversation, whose name is the answer, and takes the oldest ones from it.
    fn say(&self, message: &Json, key: Option<&str>) -> Result<String> {
        let Message { id, conversation, role, notice, run } = serde_json::from_str(message.text())?;
        self.db().prepare_cached("INSERT INTO messages (id, conversation, role, notice, run, key, message) VALUES (?, ?, ?, ?, ?, ?, ?)")?.execute(params![
            id,
            conversation,
            role,
            notice,
            run,
            key,
            message
        ])?;
        for old in [
            "DELETE FROM messages WHERE conversation = ?1 AND seq <= (SELECT seq FROM messages WHERE conversation = ?1 ORDER BY seq DESC LIMIT 1 OFFSET ?2)",
            "DELETE FROM runs WHERE conversation = ?1 AND ended_at IS NOT NULL AND seq <= (SELECT seq FROM runs WHERE conversation = ?1 ORDER BY seq DESC LIMIT 1 OFFSET ?2)",
        ] {
            self.db().prepare_cached(old)?.execute(params![conversation, self.options.messages_per_conversation])?;
        }
        Ok(conversation)
    }

    /// The agent session a run of the conversation goes on with now, or starts.
    fn next_session(&self, conversation: &str, session: &str) -> Result<Session> {
        let mut kept = self.db().prepare_cached("INSERT INTO sessions (conversation, session, fresh) VALUES (?, ?, 1) ON CONFLICT DO NOTHING")?;
        kept.execute([conversation, session])?;
        let session = self
            .db()
            .prepare_cached("SELECT session, fresh FROM sessions WHERE conversation = ?")?
            .query_one([conversation], |row| Ok(Session { session: row.get(0)?, fresh: row.get(1)? }))?;
        self.db().prepare_cached("UPDATE sessions SET fresh = 0 WHERE conversation = ?")?.execute([conversation])?;
        Ok(session)
    }

    /// The newest messages, of one conversation or of all; the first is the oldest.
    pub fn messages(&self, conversation: Option<&str>, newest: i64) -> Result<Vec<Json>> {
        let mut rows =
            self.db().prepare_cached("SELECT message FROM (SELECT seq, message FROM messages WHERE ?1 IS NULL OR conversation = ?1 ORDER BY seq DESC LIMIT ?2) ORDER BY seq")?;
        Ok(rows.query_map(params![conversation, newest], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    /// What came of the message with this key.
    pub fn taken(&self, key: &str) -> Result<Option<Taken>> {
        let found = self
            .db()
            .prepare_cached("SELECT message, conversation, seq, run FROM messages WHERE key = ?")?
            .query_one([key], |row| Ok((row.get(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)?, row.get::<_, Option<String>>(3)?)))
            .optional()?;
        let Some((message, conversation, seq, run)) = found else { return Ok(None) };
        let answer = match &run {
            Some(_) => None,
            None => self
                .db()
                .prepare_cached("SELECT message FROM messages WHERE conversation = ? AND seq > ? AND role = 'notice' ORDER BY seq LIMIT 1")?
                .query_one(params![conversation, seq], |row| row.get(0))
                .optional()?,
        };
        let run = run.map(|run| self.run(&run)).transpose()?.flatten();
        Ok(Some(Taken { message, answer, run }))
    }

    /// What the last notice of the conversation is about, of those that are about one of `kinds`.
    pub fn last_notice(&self, conversation: &str, kinds: &[impl Serialize]) -> Result<Option<String>> {
        Ok(self
            .db()
            .prepare_cached("SELECT notice FROM messages WHERE conversation = ? AND notice IN (SELECT value FROM json_each(?)) ORDER BY seq DESC LIMIT 1")?
            .query_one(params![conversation, serde_json::to_string(kinds)?], |row| row.get(0))
            .optional()?)
    }
}

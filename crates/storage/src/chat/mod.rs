//! The account's chat: what was said in each of its conversations, and the runs of its agents. Both are the
//! hub's own records, kept as it gave them, beside the few columns that something is looked for by.
//!
//! The hub has the runs that wait or go in its memory and writes each change of one here ([`Question::Keep`]);
//! what is over is only here. Of each conversation the newest messages and runs are kept.

mod heard;
mod runs;
mod whole;

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::json::Json;
use crate::question::{Account, Answer, Own, said};
pub use heard::Placed;
pub use runs::Underway;
use tilee_clock::Time;
pub use whole::{ArchivedChat, ArchivedSession};

/// What can be asked of an account's chat.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Question {
    /// A person's message with the run that answers it, which waits; no run for one that the hub answers.
    /// `session` names the conversation's agent session, where it has none. Nothing happens when the `key`
    /// was used before.
    Post { message: Json, key: Option<String>, run: Option<Json>, session: String },
    /// What became of a run, and what is said with that.
    Keep { run: Option<Json>, messages: Vec<Json> },
    /// The conversation's next run starts the agent session `session`. Two such dividers in a row are one.
    NewSession { session: String, divider: Json },
    /// Deletes a conversation; answers with the ids of the files its messages carried.
    End { conversation: String },
    /// The newest messages, of one conversation or of all; the first is the oldest.
    Messages { conversation: Option<String>, newest: i64 },
    /// What came of the message with this key.
    Taken { key: String },
    /// The conversation's last notice of one of these kinds.
    LastNotice { conversation: String, kinds: Vec<String> },
    /// Those of these runs that are kept.
    Runs { ids: Vec<String> },
    /// A run with its message, its answer and the notice that it failed.
    Report { run: String },
    /// The runs whose ids go on with one of these marks after `run_`, each with the id of its answer when that is
    /// among the newest messages of its conversation.
    Marked { marks: Vec<String>, newest: i64 },
    /// For each of these routines the last run that ended well since then and left an answer, with that.
    Reports { routines: Vec<String>, since: Time },
    /// Since when what happened is news to a run of the conversation; null when nothing says.
    NewsSince { conversation: String, agent: String, routine: Option<String>, run: String },
    /// What routines wrote that the agent session of a message's conversation was not told; for a message from
    /// the phone also what they wrote in the conversations of `phone` since `since`.
    Unheard { conversation: String, agent: String, message: String, phone: Vec<String>, since: Time, newest: i64 },
    /// What a routine wrote in a conversation, the newest first.
    ByRoutine { conversation: String, routine: String, newest: i64 },
    /// What was said in a conversation after a message, and by the person while that routine's run went,
    /// which it was not told: a message whose own run came after it.
    SinceRun { conversation: String, run: String, after: i64, newest: i64 },
    /// The agent session of each conversation.
    Sessions,
    /// How many messages there are.
    Count,
    /// Replaces everything by an archive's.
    Import(ArchivedChat),
}

impl Question {
    pub fn writes(&self) -> bool {
        use Question::*;
        match self {
            Post { .. } | Keep { .. } | NewSession { .. } | End { .. } | Import(_) => true,
            Messages { .. } | Taken { .. } | LastNotice { .. } | Runs { .. } | Report { .. } | Marked { .. } => false,
            Reports { .. } | NewsSince { .. } | Unheard { .. } | ByRoutine { .. } | SinceRun { .. } | Sessions | Count => false,
        }
    }
}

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
#[derive(Debug, Serialize)]
pub struct Taken {
    pub message: Json,
    /// The notice after it: the hub's answer to a command.
    pub answer: Option<Json>,
    pub run: Option<Json>,
}

/// What a message was given.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Posted {
    Taken(Taken),
    /// The agent session its run is in, and whether the run starts it. Null without a run.
    Kept(Option<Session>),
}

#[derive(Debug, Serialize)]
pub struct Session {
    pub session: String,
    /// Its next run starts it.
    pub fresh: bool,
}

impl Own<'_> {
    /// Adds a person's message with the run that answers it, or without one where the hub does; `session` names the
    /// conversation's agent session if it has none. When the `key` was used before, nothing is added.
    pub fn post(&self, message: &Json, key: Option<&str>, run: Option<&Json>, session: &str) -> Result<Posted> {
        Account::post(self, message, key, run, session)
    }

    /// Writes what became of a run, or adds a new one, and adds what is said with that.
    pub fn keep_run(&self, run: Option<&Json>, messages: &[Json]) -> Result<()> {
        Account::keep_run(self, run, messages)
    }

    /// The conversation's next run starts the agent session `session`. The answer is the divider that stands at the end
    /// of the conversation then: the one before, if nothing was said since.
    pub fn new_session(&self, session: &str, divider: Json) -> Result<Json> {
        Account::new_session(self, session, divider)
    }

    /// Deletes a conversation with its runs and its agent session. The answer are the files that its messages carried.
    pub fn end_conversation(&self, conversation: &str) -> Result<Vec<String>> {
        Account::end_conversation(self, conversation)
    }
}

impl Account<'_> {
    pub fn answer_chat(&self, question: Question) -> Result<Answer> {
        match question {
            Question::Post { message, key, run, session } => said(self.post(&message, key.as_deref(), run.as_ref(), &session)?),
            Question::Keep { run, messages } => said(self.keep_run(run.as_ref(), &messages)?),
            Question::NewSession { session, divider } => said(self.new_session(&session, divider)?),
            Question::End { conversation } => said(self.end_conversation(&conversation)?),
            Question::Messages { conversation, newest } => said(self.messages(conversation.as_deref(), newest)?),
            Question::Taken { key } => said(self.taken(&key)?),
            Question::LastNotice { conversation, kinds } => said(self.last_notice(&conversation, &kinds)?),
            Question::Runs { ids } => said(self.runs(&ids)?),
            Question::Report { run } => said(self.report(&run)?),
            Question::Marked { marks, newest } => said(self.marked(&marks, newest)?),
            Question::Reports { routines, since } => said(self.reports(&routines, since)?),
            Question::NewsSince { conversation, agent, routine, run } => said(self.news_since(&conversation, &agent, routine.as_deref(), &run)?),
            Question::Unheard { conversation, agent, message, phone, since, newest } => said(self.unheard(&conversation, &agent, &message, &phone, since, newest)?),
            Question::ByRoutine { conversation, routine, newest } => said(self.by_routine(&conversation, &routine, newest)?),
            Question::SinceRun { conversation, run, after, newest } => said(self.since_run(&conversation, &run, after, newest)?),
            Question::Sessions => said(self.sessions()?),
            Question::Count => said(self.count_messages()?),
            Question::Import(chat) => said(self.import_chat(&chat)?),
        }
    }

    fn post(&self, message: &Json, key: Option<&str>, run: Option<&Json>, session: &str) -> Result<Posted> {
        self.file.change(|| {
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
        })
    }

    fn keep_run(&self, run: Option<&Json>, messages: &[Json]) -> Result<()> {
        self.file.change(|| {
            if let Some(run) = run {
                self.put_run(run)?;
            }
            for message in messages {
                self.say(message, None)?;
            }
            Ok(())
        })
    }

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

    /// The divider that stands at the end of its conversation then.
    fn new_session(&self, session: &str, divider: Json) -> Result<Json> {
        self.file.change(|| {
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
        })
    }

    fn end_conversation(&self, conversation: &str) -> Result<Vec<String>> {
        let files = self.file.change(|| {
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
            Ok(files)
        })?;
        self.file.empty_log()?;
        Ok(files)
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

    fn count_messages(&self) -> Result<i64> {
        Ok(self.db().prepare_cached("SELECT COUNT(*) FROM messages")?.query_one([], |row| row.get(0))?)
    }
}

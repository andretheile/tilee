//! What the chat keeps in an account's file: what was said in each of its conversations, and the runs of its agents. A
//! message and a run are each kept whole, beside the few columns that something is looked for by. Of each conversation the
//! newest are kept.

mod heard;
mod runs;
#[cfg(test)]
mod tests;

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tilee_kit::secrets::random;
use tilee_kit::{Account, Answer, Own, Refusal};
use tilee_storage::Json;

use crate::conversation::Conversation;
use crate::message::{Message, Notice};
use crate::run::Kept;

pub(crate) use heard::{Placed, by_routine, news_since, since_run, unheard};
pub(crate) use runs::{Report, Waits, keep_run, marked, report, reports, run, underway};

/// How many messages of a conversation are kept, and as many runs.
const KEPT: i64 = 500;

/// What came of a message that was sent before with the same key.
pub(crate) struct Taken {
    pub message: Json,
    /// The notice after it: the hub's answer to a command.
    pub answer: Option<Json>,
    pub run: Option<Json>,
}

/// The agent session of a conversation, as an archive has it too.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Session {
    pub conversation: String,
    pub session: String,
    /// The next run starts it.
    pub fresh: bool,
}

/// Adds a person's message, which `key` names, with the run that answers it, or without one where the hub does. The run
/// gets the agent session of the conversation.
pub(crate) fn post(own: &Own<'_>, message: &Message, key: Option<&str>, run: Option<Kept>) -> Answer<()> {
    keep_message(own, message, key)?;
    let Some(mut run) = run else { return Ok(()) };
    (run.session, run.starts_session) = next_session(own, &message.conversation)?;
    keep_run(own, &run)
}

/// Adds something that is said to its conversation.
pub(crate) fn say(own: &Own<'_>, message: &Message) -> Answer<()> {
    keep_message(own, message, None)
}

/// Adds a message to its conversation, and takes the oldest ones from that.
fn keep_message(own: &Own<'_>, message: &Message, key: Option<&str>) -> Answer<()> {
    let Message { id, conversation, role, notice, run, .. } = message;
    let conversation = conversation.to_string();
    own.db().prepare_cached("INSERT INTO messages (id, conversation, role, notice, run, key, message) VALUES (?, ?, ?, ?, ?, ?, ?)")?.execute(params![
        id,
        conversation,
        word(role)?,
        notice.as_ref().map(word).transpose()?,
        run,
        key,
        Json::of(message)?
    ])?;
    for old in [
        "DELETE FROM messages WHERE conversation = ?1 AND seq <= (SELECT seq FROM messages WHERE conversation = ?1 ORDER BY seq DESC LIMIT 1 OFFSET ?2)",
        "DELETE FROM runs WHERE conversation = ?1 AND ended_at IS NOT NULL AND seq <= (SELECT seq FROM runs WHERE conversation = ?1 ORDER BY seq DESC LIMIT 1 OFFSET ?2)",
    ] {
        own.db().prepare_cached(old)?.execute(params![conversation, KEPT])?;
    }
    Ok(())
}

/// What stands for it in a record, and so in a column too.
fn word(of: &impl Serialize) -> Answer<String> {
    Ok(Json::of(of)?.read()?)
}

/// The agent session that a run of the conversation goes on with now, and whether it starts that.
fn next_session(own: &Own<'_>, conversation: &Conversation) -> Answer<(String, bool)> {
    let conversation = conversation.to_string();
    own.db().prepare_cached("INSERT INTO sessions (conversation, session, fresh) VALUES (?, ?, 1) ON CONFLICT DO NOTHING")?.execute([&conversation, &new_session()])?;
    let next = own.db().prepare_cached("SELECT session, fresh FROM sessions WHERE conversation = ?")?.query_one([&conversation], |row| Ok((row.get(0)?, row.get(1)?)))?;
    own.db().prepare_cached("UPDATE sessions SET fresh = 0 WHERE conversation = ?")?.execute([&conversation])?;
    Ok(next)
}

/// A name for a new agent session.
fn new_session() -> String {
    format!("cv_{}", random::<12>())
}

/// The next run of the divider's conversation starts another agent session. The answer is the divider that stands at the
/// end of the conversation then: the one before, if nothing was said since.
pub(crate) fn start_anew(own: &Own<'_>, divider: &Message) -> Answer<Json> {
    let conversation = divider.conversation.to_string();
    own.db()
        .prepare_cached("INSERT INTO sessions (conversation, session, fresh) VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET session = excluded.session, fresh = 1")?
        .execute([&conversation, &new_session()])?;
    let last = own
        .db()
        .prepare_cached("SELECT notice, message FROM messages WHERE conversation = ? ORDER BY seq DESC LIMIT 1")?
        .query_one([&conversation], |row| Ok((row.get::<_, Option<String>>(0)?, row.get(1)?)))
        .optional()?;
    match last {
        Some((last, message)) if last == divider.notice.as_ref().map(word).transpose()? => Ok(message),
        _ => {
            say(own, divider)?;
            Ok(Json::of(divider)?)
        }
    }
}

/// Deletes a conversation with its runs and its agent session. The answer are the files that its messages carried.
pub(crate) fn end_conversation(own: &Own<'_>, conversation: &Conversation) -> Answer<Vec<String>> {
    let conversation = conversation.to_string();
    let files = own
        .db()
        .prepare_cached(
            "SELECT DISTINCT file.value ->> '$.id' FROM messages, json_each(message, '$.attachments') file WHERE conversation = ? AND file.value ->> '$.id' IS NOT NULL",
        )?
        .query_map([&conversation], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for part in ["DELETE FROM messages WHERE conversation = ?", "DELETE FROM runs WHERE conversation = ?", "DELETE FROM sessions WHERE conversation = ?"] {
        own.db().prepare_cached(part)?.execute([&conversation])?;
    }
    own.empty_log()?;
    Ok(files)
}

/// The newest messages, of one conversation or of all; the first is the oldest.
pub(crate) fn messages(own: &Account<'_>, conversation: Option<&Conversation>, newest: i64) -> Answer<Vec<Json>> {
    let mut rows =
        own.db().prepare_cached("SELECT message FROM (SELECT seq, message FROM messages WHERE ?1 IS NULL OR conversation = ?1 ORDER BY seq DESC LIMIT ?2) ORDER BY seq")?;
    Ok(rows.query_map(params![conversation.map(Conversation::to_string), newest], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?)
}

/// What came of the message with this key.
pub(crate) fn taken(own: &Account<'_>, key: &str) -> Answer<Option<Taken>> {
    let found = own
        .db()
        .prepare_cached("SELECT message, conversation, seq, run FROM messages WHERE key = ?")?
        .query_one([key], |row| Ok((row.get(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)?, row.get::<_, Option<String>>(3)?)))
        .optional()?;
    let Some((message, conversation, seq, of)) = found else { return Ok(None) };
    let answer = match &of {
        Some(_) => None,
        None => own
            .db()
            .prepare_cached("SELECT message FROM messages WHERE conversation = ? AND seq > ? AND role = 'notice' ORDER BY seq LIMIT 1")?
            .query_one(params![conversation, seq], |row| row.get(0))
            .optional()?,
    };
    let run = of.map(|of| run(own, &of)).transpose()?.flatten();
    Ok(Some(Taken { message, answer, run }))
}

/// What the last notice of the conversation is about, of those that are about one of `kinds`.
pub(crate) fn last_notice(own: &Account<'_>, conversation: &Conversation, kinds: &[Notice]) -> Answer<Option<Notice>> {
    let last: Option<Json> = own
        .db()
        .prepare_cached("SELECT json_quote(notice) FROM messages WHERE conversation = ? AND notice IN (SELECT value FROM json_each(?)) ORDER BY seq DESC LIMIT 1")?
        .query_one(params![conversation.to_string(), Json::of(&kinds)?], |row| row.get(0))
        .optional()?;
    last.map(|last| last.read().map_err(Refusal::from)).transpose()
}

/// Whether the conversation has a notice of this kind that says the same, and no other one since, also not that it began anew.
pub(crate) fn was_said(own: &Account<'_>, conversation: &Conversation, about: Notice, text: &str) -> Answer<bool> {
    let last: Option<String> = own
        .db()
        .prepare_cached("SELECT message ->> '$.text' FROM messages WHERE conversation = ? AND notice IN (SELECT value FROM json_each(?)) ORDER BY seq DESC LIMIT 1")?
        .query_one(params![conversation.to_string(), Json::of(&[about, Notice::Conversation])?], |row| row.get(0))
        .optional()?;
    Ok(last.is_some_and(|last| last == text))
}

/// The agent sessions of the conversations.
pub(crate) fn sessions(own: &Account<'_>) -> Answer<Vec<Session>> {
    let mut rows = own.db().prepare_cached("SELECT conversation, session, fresh FROM sessions ORDER BY conversation")?;
    let sessions = rows.query_map([], |row| Ok(Session { conversation: row.get(0)?, session: row.get(1)?, fresh: row.get(2)? }))?;
    Ok(sessions.collect::<rusqlite::Result<_>>()?)
}

/// Replaces what was said, and the agent sessions. The runs that wait or go stay.
pub(crate) fn replace(own: &Own<'_>, messages: impl IntoIterator<Item = Message>, sessions: &[Session]) -> Answer<()> {
    own.db().execute_batch("DELETE FROM messages; DELETE FROM sessions; DELETE FROM runs WHERE ended_at IS NOT NULL;")?;
    for message in messages {
        say(own, &message)?;
    }
    for Session { conversation, session, fresh } in sessions {
        own.db().execute("INSERT INTO sessions (conversation, session, fresh) VALUES (?, ?, ?)", params![conversation, session, fresh])?;
    }
    Ok(())
}

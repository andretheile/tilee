//! What an agent session was told already and what not, by where its last answer stands among the messages.

use rusqlite::{OptionalExtension, Row, ToSql, params};
use tilee_kit::{Account, Answer, Time};
use tilee_storage::Json;

use crate::conversation::Conversation;
use crate::message::Message;
use crate::run::{Kept, RoutineRef};

/// A message among those of every conversation.
pub(crate) struct Placed {
    pub seq: i64,
    pub message: Message,
    /// The routine of its run, when that is kept.
    pub of: Option<RoutineRef>,
}

pub(crate) struct Unheard {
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

/// Since when what happened is news to a run; `None` when nothing says.
pub(crate) fn news_since(own: &Account<'_>, Kept { run, .. }: &Kept) -> Answer<Option<Time>> {
    if let Some(routine) = &run.routine {
        let last = "SELECT MAX(run ->> '$.startedAt') FROM runs WHERE routine = ? AND id != ? AND status = 'done'";
        return Ok(own.db().prepare_cached(last)?.query_one([&routine.id, &run.id], at)?);
    }
    let (started, answered) = (session_start(own, &run.conversation, i64::MAX)?, answered_last(own, &run.conversation, &run.agent, false)?);
    let when = if answered > started { "COALESCE(r.run ->> '$.startedAt', m.message ->> '$.at')" } else { "m.message ->> '$.at'" };
    let sql = format!("SELECT {when} FROM {WITH_RUN} WHERE m.seq = ?");
    Ok(own.db().prepare_cached(&sql)?.query_one([started.max(answered)], at).optional()?.flatten())
}

/// What routines wrote that the agent session of a run was not told, which answers `message`; for a message from the phone
/// also what they wrote in the conversations of `phone` since `since`.
pub(crate) fn unheard(own: &Account<'_>, Kept { run, .. }: &Kept, message: &str, phone: &[Conversation], since: Time, newest: i64) -> Answer<Unheard> {
    let message = own.db().prepare_cached("SELECT seq FROM messages WHERE id = ?")?.query_one([message], |row| row.get(0)).optional()?;
    let started = session_start(own, &run.conversation, message.unwrap_or(i64::MAX))?;
    let here = by_routines(own, &run.conversation, started.max(answered_last(own, &run.conversation, &run.agent, false)?), None, newest)?;
    // What the session was told with the last message from the phone is not told again. A new conversation
    // ends what was said in its own only.
    let told = if phone.is_empty() { 0 } else { answered_last(own, &run.conversation, &run.agent, true)? };
    let told = if told > started { told } else { 0 };
    let phone = phone.iter().map(|chat| by_routines(own, chat, session_start(own, chat, i64::MAX)?.max(told), Some(since), newest)).collect::<Answer<_>>()?;
    Ok(Unheard { message, here, phone })
}

/// What a routine wrote in a conversation, the newest first.
pub(crate) fn by_routine(own: &Account<'_>, conversation: &Conversation, routine: &str, newest: i64) -> Answer<Vec<Placed>> {
    let which = format!("m.conversation = ? AND {BY_ROUTINE} AND COALESCE(m.message ->> '$.routine.id', r.routine) = ?");
    placed(own, &which, params![conversation.to_string(), routine, newest])
}

/// What was said in a conversation after a message, and by the person while that routine's run went, which it was not
/// told: a message whose own run came after it. The newest first.
pub(crate) fn since_run(own: &Account<'_>, conversation: &Conversation, run: &str, after: i64, newest: i64) -> Answer<Vec<Placed>> {
    placed(
        own,
        "m.conversation = ?1 AND m.run IS NOT NULL AND m.run != ?2
         AND (m.seq > ?3 OR m.role = 'user' AND r.seq > (SELECT seq FROM runs WHERE id = ?2))
         AND (m.role IN ('user', 'agent') OR m.notice = 'told' AND r.id IS NOT NULL)",
        params![conversation.to_string(), run, after, newest],
    )
}

/// The newest things that routines wrote in a conversation after a message.
fn by_routines(own: &Account<'_>, conversation: &Conversation, after: i64, since: Option<Time>, newest: i64) -> Answer<Vec<Placed>> {
    let since = since.map(|since| since.to_string()).unwrap_or_default();
    let which = format!("m.conversation = ? AND m.seq > ? AND m.message ->> '$.at' >= ? AND {BY_ROUTINE}");
    placed(own, &which, params![conversation.to_string(), after, since, newest])
}

/// The newest messages that are `which`, the newest first. The last parameter is how many.
fn placed(own: &Account<'_>, which: &str, params: &[&dyn ToSql]) -> Answer<Vec<Placed>> {
    let mut rows = own.db().prepare_cached(&format!("SELECT m.seq, m.message, r.run -> '$.routine' FROM {WITH_RUN} WHERE {which} ORDER BY m.seq DESC LIMIT ?"))?;
    let rows = rows.query_map(params, |row| Ok((row.get(0)?, row.get::<_, Json>(1)?, row.get::<_, Option<Json>>(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let read = |(seq, message, of): (i64, Json, Option<Json>)| Ok(Placed { seq, message: message.read()?, of: of.map(|of| of.read()).transpose()?.flatten() });
    rows.into_iter().map(read).collect()
}

/// Where the agent session began that a message is in: at the last divider before it, or 0.
fn session_start(own: &Account<'_>, conversation: &Conversation, before: i64) -> Answer<i64> {
    let sql = "SELECT COALESCE(MAX(seq), 0) FROM messages WHERE conversation = ? AND notice = 'conversation' AND seq < ?";
    Ok(own.db().prepare_cached(sql)?.query_one(params![conversation.to_string(), before], |row| row.get(0))?)
}

/// The newest answer that `agent` gave to a person there and that ended well: its run was told everything
/// before it. A message sent as it is was told nothing, so its answer does not count. The run of an old
/// answer may be gone: it counts. `phone`: only an answer to a message by Telegram.
fn answered_last(own: &Account<'_>, conversation: &Conversation, agent: &str, phone: bool) -> Answer<i64> {
    let from_phone = if phone { "JOIN messages q ON q.id = r.run ->> '$.message' AND q.message ->> '$.channel' = 'telegram'" } else { "" };
    let sql = format!(
        "SELECT COALESCE(MAX(m.seq), 0) FROM {WITH_RUN} {from_phone} WHERE m.conversation = ? AND m.role = 'agent' AND m.message ->> '$.routine.id' IS NULL
            AND (r.id IS NULL OR r.status = 'done' AND NOT r.run ->> '$.raw' AND r.run ->> '$.agent' = ?)"
    );
    Ok(own.db().prepare_cached(&sql)?.query_one([&conversation.to_string(), agent], |row| row.get(0))?)
}

/// A moment that stands in a record as text, in the first column.
fn at(row: &Row<'_>) -> rusqlite::Result<Option<Time>> {
    Ok(row.get::<_, Option<String>>(0)?.and_then(|text| text.parse().ok()))
}

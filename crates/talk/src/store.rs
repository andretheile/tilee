//! What an account's file has of the person's conversations with the models. All of them stay until the person deletes them.

use rusqlite::{OptionalExtension as _, params};
use schemars::JsonSchema;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_kit::{Account, Answer, Own, Refusal, Time};

/// How many conversations a person has at most.
pub(crate) const TALKS: i64 = 1000;
/// How many bytes are said in one of them, which is a thick book, and in all together.
const TALK: i64 = 1024 * 1024;
const ALL: i64 = 50 * TALK;

/// A conversation in the list of them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[schemars(rename = "Talk")]
pub(crate) struct Listed {
    pub id: String,
    pub title: String,
    /// When something was last said in it.
    pub at: Time,
    /// Which of the server's models it goes on with. Nothing for one from before there was more than one.
    pub model: Option<String>,
}

/// Something that was said.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "TalkLine")]
pub(crate) struct Line {
    pub id: String,
    pub role: Role,
    pub text: String,
    pub at: Time,
    /// Why an answer is not a whole one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended: Option<Ended>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "TalkRole")]
pub(crate) enum Role {
    Person,
    Answer,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "TalkEnded")]
pub(crate) enum Ended {
    /// By the person.
    Stopped,
    /// The model was gone in the middle of it.
    BrokeOff,
    /// It was as long as an answer can be.
    TooLong,
}

/// The conversations, that in which something was said last first.
pub(crate) fn talks(own: &Account<'_>) -> Answer<Vec<Listed>> {
    let mut rows = own.db().prepare_cached("SELECT id, title, said_at, model FROM talks ORDER BY said_at DESC, id")?;
    let talks = rows.query_map([], |row| Ok(Listed { id: row.get(0)?, title: row.get(1)?, at: Time(row.get(2)?), model: row.get(3)? }))?;
    Ok(talks.collect::<rusqlite::Result<_>>()?)
}

pub(crate) fn title(own: &Account<'_>, talk: &str) -> Answer<Option<String>> {
    Ok(own.db().prepare_cached("SELECT title FROM talks WHERE id = ?")?.query_one([talk], |row| row.get(0)).optional()?)
}

/// Which model a conversation goes on with, if one was chosen in it.
pub(crate) fn model(own: &Account<'_>, talk: &str) -> Answer<Option<String>> {
    Ok(own.db().prepare_cached("SELECT model FROM talks WHERE id = ?")?.query_one([talk], |row| row.get(0)).optional()?.flatten())
}

/// Has a conversation go on with this model; `false` where it did so before.
pub(crate) fn goes_on_with(own: &Own<'_>, talk: &str, model: &str) -> Answer<bool> {
    Ok(own.db().prepare_cached("UPDATE talks SET model = ?2 WHERE id = ?1 AND model IS NOT ?2")?.execute([talk, model])? > 0)
}

/// What was said in a conversation, if there is one of this name.
pub(crate) fn lines(own: &Account<'_>, talk: &str) -> Answer<Vec<Line>> {
    if title(own, talk)?.is_none() {
        return Err(unknown());
    }
    let mut rows = own.db().prepare_cached("SELECT id, role, text, said_at, ended FROM talk_lines WHERE talk = ? ORDER BY seq")?;
    let rows = rows.query_map([talk], |row| Ok((row.get(0)?, row.get::<_, String>(1)?, row.get(2)?, row.get(3)?, row.get::<_, Option<String>>(4)?)))?;
    let read = rows.map(|row| {
        let (id, role, text, at, ended) = row?;
        Ok(Line { id, role: read(role)?, text, at: Time(at), ended: ended.map(read).transpose()? })
    });
    read.collect()
}

/// Whether the person sent this line before.
pub(crate) fn has(own: &Account<'_>, talk: &str, line: &str) -> Answer<bool> {
    Ok(own.db().prepare_cached("SELECT EXISTS (SELECT 1 FROM talk_lines WHERE talk = ? AND id = ?)")?.query_one([talk, line], |row| row.get(0))?)
}

/// Adds what the person said, to a new conversation with this title if there is none of the name.
pub(crate) fn ask(own: &Own<'_>, talk: &str, line: &Line, title: &str) -> Answer<()> {
    let (count, all): (i64, i64) = own.db().prepare_cached("SELECT count(*), COALESCE(SUM(size), 0) FROM talks")?.query_one([], |row| Ok((row.get(0)?, row.get(1)?)))?;
    let size: Option<i64> = own.db().prepare_cached("SELECT size FROM talks WHERE id = ?")?.query_one([talk], |row| row.get(0)).optional()?;
    if size.is_some_and(|size| size >= TALK) {
        return Err(Refusal::conflict("talk_full", "this conversation is as long as one can be; go on in a new one"));
    }
    if all >= ALL || size.is_none() && count >= TALKS {
        return Err(Refusal::conflict("too_many_talks", "you have as many conversations as this server keeps for one person; delete some that you no longer need"));
    }
    if size.is_none() {
        make(own, talk, title, line.at)?;
    }
    add(own, talk, line)?;
    Ok(())
}

/// Adds a line to a conversation, if that is still there.
pub(crate) fn add(own: &Own<'_>, talk: &str, line: &Line) -> Answer<bool> {
    let Line { id, role, text, at, ended } = line;
    let size = i64::try_from(text.len()).unwrap_or(i64::MAX);
    let is_there = own.db().prepare_cached("UPDATE talks SET said_at = max(said_at, ?2), size = size + ?3 WHERE id = ?1")?.execute(params![talk, at.0, size])? > 0;
    if is_there {
        let ended = ended.as_ref().map(word).transpose()?;
        own.db().prepare_cached("INSERT INTO talk_lines (talk, id, role, said_at, ended, text) VALUES (?, ?, ?, ?, ?, ?)")?.execute(params![
            talk,
            id,
            word(role)?,
            at.0,
            ended,
            text
        ])?;
    }
    Ok(is_there)
}

pub(crate) fn make(own: &Own<'_>, talk: &str, title: &str, at: Time) -> Answer<()> {
    own.db().prepare_cached("INSERT INTO talks (id, title, said_at, size) VALUES (?, ?, ?, 0)")?.execute(params![talk, title, at.0])?;
    Ok(())
}

/// Takes the last answer back, if that is the last thing that was said, so that there can be another one.
pub(crate) fn take_back(own: &Own<'_>, talk: &str) -> Answer<()> {
    let last = lines(own, talk)?.pop().filter(|line| line.role == Role::Answer);
    if let Some(Line { id, text, .. }) = last {
        own.db().prepare_cached("DELETE FROM talk_lines WHERE talk = ? AND id = ?")?.execute([talk, &id])?;
        own.db().prepare_cached("UPDATE talks SET size = size - ? WHERE id = ?")?.execute(params![i64::try_from(text.len()).unwrap_or(0), talk])?;
    }
    Ok(())
}

/// Calls a conversation something else; with `was` only while that is what it is called.
pub(crate) fn rename(own: &Own<'_>, talk: &str, title: &str, was: Option<&str>) -> Answer<bool> {
    Ok(own.db().prepare_cached("UPDATE talks SET title = ?2 WHERE id = ?1 AND (?3 IS NULL OR title = ?3)")?.execute(params![talk, title, was])? > 0)
}

pub(crate) fn delete(own: &Own<'_>, talk: &str) -> Answer<bool> {
    own.db().prepare_cached("DELETE FROM talk_lines WHERE talk = ?")?.execute([talk])?;
    let was_there = own.db().prepare_cached("DELETE FROM talks WHERE id = ?")?.execute([talk])? > 0;
    own.empty_log()?;
    Ok(was_there)
}

pub(crate) fn unknown() -> Refusal {
    Refusal::missing("unknown_talk", "there is no such conversation; it may have been deleted")
}

/// What stands for it in its column, as in JSON.
fn word(of: &impl Serialize) -> Answer<String> {
    match serde_json::to_value(of)? {
        Value::String(word) => Ok(word),
        _ => Err(Refusal::impossible("a word of a conversation is a word")),
    }
}

fn read<T: DeserializeOwned>(word: String) -> Answer<T> {
    Ok(serde_json::from_value(word.into())?)
}

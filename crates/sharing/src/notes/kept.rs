//! Who sees which note of whom, as it is kept. The rights stand between the accounts, without a word of the notes; the words
//! are copies in the owner's own file, made when they said yes to them. What there is no copy of nobody sees.

use std::collections::HashMap;

use rusqlite::types::{FromSql, FromSqlResult, ValueRef};
use rusqlite::{OptionalExtension as _, Row};
use serde_json::json;
use tilee_kit::{Account, Answer, Everyone, Time};
use tilee_storage::{Known, Named, Profile, Text};

use super::entry::Entry;
use super::sight::Sight;

/// What somebody answered to being shown notes by an owner.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Reply {
    /// Nothing yet, and they see nothing until they do.
    None,
    Yes,
    /// They want nothing from this owner.
    Never,
}

impl FromSql for Reply {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        Ok(match value.as_str()? {
            "yes" => Self::Yes,
            "never" => Self::Never,
            _ => Self::None,
        })
    }
}

/// The copies of what an owner shows, by their ids and hashes.
pub(super) struct Copies(HashMap<(String, String), Entry>);

impl Copies {
    pub fn of(own: &Account<'_>) -> Answer<Self> {
        let copies = own.shown()?.into_iter().filter_map(Entry::read);
        Ok(Self(copies.map(|entry| ((entry.id.to_string(), entry.sha.to_string()), entry)).collect()))
    }

    pub fn entries(&self) -> impl Iterator<Item = &Entry> {
        self.0.values()
    }
}

/// Somebody whom an owner shows notes.
#[derive(Debug)]
pub(super) struct Reader {
    pub known: Known,
    pub sight: Sight,
}

impl Reader {
    /// Somebody who is shown nothing yet.
    pub fn new(Profile { id, handle, name, .. }: Profile) -> Self {
        Self { known: Known { id, named: Named { handle, name } }, sight: Sight::default() }
    }
}

/// Everybody whom the owner shows anything, by their names.
pub(super) fn people(everyone: &Everyone<'_>, owner: &str) -> Answer<Vec<Known>> {
    let mut people = everyone
        .db()
        .prepare_cached("SELECT id, handle, name FROM users WHERE id IN (SELECT person_id FROM entry_shares WHERE owner_id = ?) ORDER BY name COLLATE NOCASE, handle")?;
    let people = people.query_map([owner], known)?;
    Ok(people.collect::<rusqlite::Result<_>>()?)
}

fn known(row: &Row<'_>) -> rusqlite::Result<Known> {
    Ok(Known { id: row.get(0)?, named: Named { handle: row.get(1)?, name: row.get(2)? } })
}

/// The same with what each of them is shown.
pub(super) fn readers(everyone: &Everyone<'_>, owner: &str, copies: &Copies) -> Answer<Vec<Reader>> {
    people(everyone, owner)?.into_iter().map(|known| Ok(Reader { sight: sight(everyone, owner, &known.id, copies)?, known })).collect()
}

/// What the owner shows somebody, whether they said yes to it or not.
pub(super) fn sight(everyone: &Everyone<'_>, owner: &str, person: &str, copies: &Copies) -> Answer<Sight> {
    let mut rights = everyone.db().prepare_cached("SELECT entry, sha FROM entry_shares WHERE owner_id = ? AND person_id = ? ORDER BY rowid")?;
    let entries = rights.query_map([owner, person], |row| Ok((row.get(0)?, row.get(1)?)))?;
    let entries: Vec<_> = entries.collect::<rusqlite::Result<_>>()?;
    Ok(Sight::of(entries.iter().filter_map(|right| copies.0.get(right).cloned()).collect()))
}

/// Gives somebody the right to exactly what they see here.
pub(super) fn keep(everyone: &Everyone<'_>, owner: &str, person: &str, sight: &Sight) -> Answer<()> {
    let ids: Vec<_> = sight.entries().iter().map(|entry| &entry.id).collect();
    let mut end = everyone.db().prepare_cached("DELETE FROM entry_shares WHERE owner_id = ? AND person_id = ? AND entry NOT IN (SELECT value FROM json_each(?))")?;
    end.execute((owner, person, json!(ids).to_string()))?;
    let mut give = everyone.db().prepare_cached(
        "INSERT INTO entry_shares (owner_id, entry, person_id, sha, since) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (owner_id, entry, person_id) DO UPDATE SET sha = excluded.sha WHERE sha <> excluded.sha",
    )?;
    for entry in sight.entries() {
        give.execute((owner, &*entry.id, person, &*entry.sha, Text(everyone.now())))?;
    }
    Ok(())
}

/// The copies that somebody has a right to, as the owner's file names them.
pub(super) fn wanted(everyone: &Everyone<'_>, owner: &str) -> Answer<Vec<String>> {
    let mut wanted = everyone.db().prepare_cached("SELECT DISTINCT entry || ' ' || sha FROM entry_shares WHERE owner_id = ?")?;
    Ok(wanted.query_map([owner], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?)
}

pub(super) fn shows_any(everyone: &Everyone<'_>, owner: &str) -> Answer<bool> {
    Ok(everyone.db().prepare_cached("SELECT 1 FROM entry_shares WHERE owner_id = ?")?.exists([owner])?)
}

/// Ends all that is shown to somebody, and says by whom it was.
pub(super) fn end_all_for(everyone: &Everyone<'_>, person: &str) -> Answer<Vec<String>> {
    let mut ended = everyone.db().prepare_cached("DELETE FROM entry_shares WHERE person_id = ? RETURNING owner_id")?;
    let mut owners: Vec<String> = ended.query_map([person], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?;
    owners.sort_unstable();
    owners.dedup();
    Ok(owners)
}

/// What somebody answered to this owner; `None` when they were never asked.
pub(super) fn reply(everyone: &Everyone<'_>, owner: &str, person: &str) -> Answer<Option<Reply>> {
    let mut reply = everyone.db().prepare_cached("SELECT answer FROM entry_share_people WHERE owner_id = ? AND person_id = ?")?;
    Ok(reply.query_one([owner, person], |row| row.get(0)).optional()?)
}

pub(super) fn ask(everyone: &Everyone<'_>, owner: &str, person: &str) -> Answer<()> {
    let mut ask = everyone.db().prepare_cached("INSERT INTO entry_share_people (owner_id, person_id, answer, asked_at) VALUES (?, ?, 'asked', ?) ON CONFLICT DO NOTHING")?;
    ask.execute((owner, person, Text(everyone.now())))?;
    Ok(())
}

/// Takes back the owner's questions about nothing.
pub(super) fn unask(everyone: &Everyone<'_>, owner: &str) -> Answer<()> {
    let mut unask = everyone
        .db()
        .prepare_cached("DELETE FROM entry_share_people WHERE owner_id = ?1 AND answer = 'asked' AND person_id NOT IN (SELECT person_id FROM entry_shares WHERE owner_id = ?1)")?;
    unask.execute([owner])?;
    Ok(())
}

/// Keeps what somebody answered: yes, never, or, with [`Reply::None`], that they may be asked again. Without a yes they are
/// shown nothing any more.
pub(super) fn answered(everyone: &Everyone<'_>, owner: &str, person: &str, reply: Reply) -> Answer<()> {
    let sql = match reply {
        Reply::Yes => "UPDATE entry_share_people SET answer = 'yes' WHERE owner_id = ? AND person_id = ?",
        Reply::Never => "UPDATE entry_share_people SET answer = 'never' WHERE owner_id = ? AND person_id = ?",
        Reply::None => "DELETE FROM entry_share_people WHERE owner_id = ? AND person_id = ?",
    };
    everyone.db().prepare_cached(sql)?.execute([owner, person])?;
    if reply == Reply::Yes { Ok(()) } else { keep(everyone, owner, person, &Sight::default()) }
}

/// Whether both are people who are served now. Between others nothing is shown.
pub(super) fn are_people(everyone: &Everyone<'_>, two: [&str; 2]) -> Answer<bool> {
    let mut people = everyone.db().prepare_cached("SELECT COUNT(*) = 2 FROM standing WHERE kind = 'person' AND id IN (?, ?)")?;
    Ok(people.query_one(two, |row| row.get(0))?)
}

/// Whoever asked this reader to look at notes of theirs, by their names, each with the answer and when they asked.
pub(super) fn askers(everyone: &Everyone<'_>, reader: &str) -> Answer<Vec<(Known, Reply, Time)>> {
    let mut askers = everyone.db().prepare_cached(
        "SELECT u.id, u.handle, u.name, p.answer, p.asked_at FROM entry_share_people p JOIN users u ON u.id = p.owner_id
         WHERE p.person_id = ? ORDER BY u.name COLLATE NOCASE, u.handle",
    )?;
    let askers = askers.query_map([reader], |row| Ok((known(row)?, row.get(3)?, row.get::<_, Text>(4)?.0)))?;
    Ok(askers.collect::<rusqlite::Result<_>>()?)
}

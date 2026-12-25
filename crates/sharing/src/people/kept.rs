//! What is kept of a tile that knows its people: the owner's switch, what each person said, and their marks.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use rusqlite::types::{FromSql, FromSqlResult, ValueRef};
use rusqlite::{OptionalExtension, params};
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::Value;
use tilee_kit::{Answer, Everyone, Refusal, secrets};
use tilee_storage::{Json, Text};

use super::{Reply, Shown};
use crate::tells::Tells;

/// Under how many keys a tile has marks at most.
const KEYS: i64 = 500;

/// The tiles of an account that are switched to know their people.
pub(crate) fn switched(everyone: &Everyone<'_>, owner: &str) -> Answer<BTreeSet<String>> {
    let mut switched = everyone.db().prepare_cached("SELECT widget FROM people_switches WHERE owner_id = ?")?;
    Ok(switched.query_map([owner], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?)
}

pub(crate) fn is_switched(everyone: &Everyone<'_>, owner: &str, tile: &str) -> Answer<bool> {
    Ok(Kept { everyone, owner, tile }.switched()?.is_some())
}

/// One tile's part of it.
#[derive(Clone, Copy)]
pub(super) struct Kept<'a> {
    pub everyone: &'a Everyone<'a>,
    pub owner: &'a str,
    pub tile: &'a str,
}

/// A mark as the tile is told of it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "TileMark")]
pub(super) struct Mark {
    by: Marker,
    #[schemars(with = "Value")]
    value: Json,
    at: String,
}

#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct Marker {
    id: String,
    name: String,
}

/// The marks of a tile by their keys, under each in the order in which they were set.
#[derive(Serialize, JsonSchema)]
#[serde(transparent)]
#[schemars(rename = "TileMarks")]
pub(super) struct Marks(BTreeMap<String, Vec<Mark>>);

impl Marks {
    pub fn under(&self, key: &str) -> &[Mark] {
        self.0.get(key).map_or(&[], Vec::as_slice)
    }

    pub fn into_under(mut self, key: &str) -> Vec<Mark> {
        self.0.remove(key).unwrap_or_default()
    }
}

/// What one person said about a tile, with their marks in it, as their settings show it.
pub(super) struct Said {
    pub owner: String,
    pub tile: String,
    pub reply: Reply,
    pub at: String,
}

#[derive(Serialize, JsonSchema)]
pub(super) struct OwnMark {
    key: String,
    #[schemars(with = "Value")]
    value: Json,
    at: String,
}

impl FromSql for Reply {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        Ok(if value.as_str()? == "yes" { Self::Yes } else { Self::No })
    }
}

/// Everything that a person said to tiles, the newest first.
pub(super) fn said_by(everyone: &Everyone<'_>, person: &str) -> Answer<Vec<Said>> {
    let mut said = everyone.db().prepare_cached("SELECT owner_id, widget, answer, at FROM people_answers WHERE person_id = ? ORDER BY at DESC, owner_id, widget")?;
    let said = said.query_map([person], |row| Ok(Said { owner: row.get(0)?, tile: row.get(1)?, reply: row.get(2)?, at: row.get(3)? }))?;
    Ok(said.collect::<rusqlite::Result<_>>()?)
}

impl Kept<'_> {
    /// Whose page the tile's switch is on for; `None` while it is off.
    pub fn switched(&self) -> Answer<Option<String>> {
        let mut switch = self.everyone.db().prepare_cached("SELECT author FROM people_switches WHERE owner_id = ? AND widget = ?")?;
        Ok(switch.query_one([self.owner, self.tile], |row| row.get(0)).optional()?)
    }

    pub fn begin(&self, author: &str) -> Answer<()> {
        let mut begin = self.everyone.db().prepare_cached("INSERT INTO people_switches (owner_id, widget, author, switched_at) VALUES (?, ?, ?, ?)")?;
        begin.execute(params![self.owner, self.tile, author, Text(self.everyone.now())])?;
        Ok(())
    }

    /// Ends the switch, and with it all that was said and marked. False when it was off.
    pub fn end(&self, tells: &mut Tells) -> Answer<bool> {
        self.unnamed(|_| true, tells)?;
        let mut end = self.everyone.db().prepare_cached("DELETE FROM people_switches WHERE owner_id = ? AND widget = ?")?;
        Ok(end.execute([self.owner, self.tile])? > 0)
    }

    /// The yes of these people ends. The tile's contents no longer name them as whoever wrote them last: neither a later
    /// yes with its new id nor the end of the switch is to say who wrote something under this one.
    fn unnamed(&self, of: impl Fn(&str) -> bool, tells: &mut Tells) -> Answer<()> {
        let mut yes = self.everyone.db().prepare_cached("SELECT person_id FROM people_answers WHERE owner_id = ? AND widget = ? AND answer = 'yes'")?;
        let yes = yes.query_map([self.owner, self.tile], |row| row.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
        tells.forget_writers(self.tile, yes.into_iter().filter(|person| of(person)).collect());
        Ok(())
    }

    /// Forgets what everybody said and marked but these people and the owner, and answers with who that was.
    pub fn keep_only(&self, people: &[String], tells: &mut Tells) -> Answer<Vec<String>> {
        let is_gone = |person: &str| person != self.owner && !people.iter().any(|one| one == person);
        let mut heard = self.everyone.db().prepare_cached(
            "SELECT person_id FROM people_answers WHERE owner_id = ?1 AND widget = ?2 UNION SELECT person_id FROM people_marks WHERE owner_id = ?1 AND widget = ?2",
        )?;
        let mut gone = heard.query_map([self.owner, self.tile], |row| row.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
        gone.retain(|person| is_gone(person));
        self.unnamed(is_gone, tells)?;
        for person in &gone {
            for table in ["people_answers", "people_marks"] {
                let mut forget = self.everyone.db().prepare_cached(&format!("DELETE FROM {table} WHERE owner_id = ? AND widget = ? AND person_id = ?"))?;
                forget.execute([self.owner, self.tile, person])?;
            }
        }
        Ok(gone)
    }

    pub fn reply(&self, person: &str) -> Answer<Option<Reply>> {
        let mut reply = self.everyone.db().prepare_cached("SELECT answer FROM people_answers WHERE owner_id = ? AND widget = ? AND person_id = ?")?;
        Ok(reply.query_one([self.owner, self.tile, person], |row| row.get(0)).optional()?)
    }

    /// Keeps what a person said. A yes gives them an id, unless they said so before; a no takes it away, and their marks.
    pub fn say(&self, person: &str, reply: Reply, tells: &mut Tells) -> Answer<()> {
        let (word, id) = match reply {
            Reply::Yes => ("yes", Some(format!("pp_{}", secrets::random::<12>()))),
            Reply::No => ("no", None),
        };
        if reply == Reply::No {
            self.unnamed(|one| one == person, tells)?;
            let mut forget = self.everyone.db().prepare_cached("DELETE FROM people_marks WHERE owner_id = ? AND widget = ? AND person_id = ?")?;
            forget.execute([self.owner, self.tile, person])?;
        }
        let mut say = self.everyone.db().prepare_cached(
            "INSERT INTO people_answers (owner_id, widget, person_id, answer, at, tile_id) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (owner_id, widget, person_id) DO UPDATE SET answer = excluded.answer, at = excluded.at,
               tile_id = CASE WHEN excluded.answer = 'yes' THEN COALESCE(tile_id, excluded.tile_id) END",
        )?;
        say.execute(params![self.owner, self.tile, person, word, Text(self.everyone.now()), id])?;
        Ok(())
    }

    /// Everybody who said yes, each with their account.
    pub fn shown(&self) -> Answer<Vec<(String, Shown)>> {
        let mut shown = self.everyone.db().prepare_cached(
            "SELECT a.person_id, a.tile_id, u.name, a.person_id = a.owner_id FROM people_answers a JOIN users u ON u.id = a.person_id
             WHERE a.owner_id = ? AND a.widget = ? AND a.answer = 'yes' AND a.tile_id IS NOT NULL",
        )?;
        let shown = shown.query_map([self.owner, self.tile], |row| Ok((row.get(0)?, Shown { id: row.get(1)?, name: row.get(2)?, owner: row.get(3)? })))?;
        Ok(shown.collect::<rusqlite::Result<_>>()?)
    }

    /// The marks of these people, whom the tile may show, under one key or under all.
    pub fn marks(&self, of: &[(String, Shown)], key: Option<&str>) -> Answer<Marks> {
        let of: HashMap<&str, &Shown> = of.iter().map(|(account, shown)| (account.as_str(), shown)).collect();
        let mut marks: BTreeMap<String, Vec<Mark>> = BTreeMap::new();
        let mut kept = self
            .everyone
            .db()
            .prepare_cached("SELECT key, person_id, value, at FROM people_marks WHERE owner_id = ?1 AND widget = ?2 AND key = COALESCE(?3, key) ORDER BY at, person_id")?;
        let mut kept = kept.query(params![self.owner, self.tile, key])?;
        while let Some(row) = kept.next()? {
            let person: String = row.get(1)?;
            let Some(Shown { id, name, .. }) = of.get(person.as_str()) else { continue };
            let mark = Mark { by: Marker { id: id.clone(), name: name.clone() }, value: row.get(2)?, at: row.get(3)? };
            marks.entry(row.get(0)?).or_default().push(mark);
        }
        Ok(Marks(marks))
    }

    /// One person's marks here, whether the tile may show them or not.
    pub(crate) fn marks_of(&self, person: &str) -> Answer<Vec<OwnMark>> {
        let mut marks = self.everyone.db().prepare_cached("SELECT key, value, at FROM people_marks WHERE owner_id = ? AND widget = ? AND person_id = ? ORDER BY key")?;
        let marks = marks.query_map([self.owner, self.tile, person], |row| Ok(OwnMark { key: row.get(0)?, value: row.get(1)?, at: row.get(2)? }))?;
        Ok(marks.collect::<rusqlite::Result<_>>()?)
    }

    /// Sets a person's own mark. `value` is JSON.
    pub fn mark(&self, person: &str, key: &str, value: &str) -> Answer<()> {
        let db = self.everyone.db();
        let is_used = |only: &str| db.prepare_cached("SELECT 1 FROM people_marks WHERE owner_id = ? AND widget = ? AND key = ?")?.exists([self.owner, self.tile, only]);
        if !is_used(key)? {
            let mut keys = db.prepare_cached("SELECT COUNT(DISTINCT key) FROM people_marks WHERE owner_id = ? AND widget = ?")?;
            let keys: i64 = keys.query_one([self.owner, self.tile], |row| row.get(0))?;
            if keys >= KEYS {
                return Err(Refusal::conflict("too_many_keys", format!("a tile has marks under at most {KEYS} keys; its owner can clear some")));
            }
        }
        let mut mark = db.prepare_cached(
            "INSERT INTO people_marks (owner_id, widget, key, person_id, value, at) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (owner_id, widget, key, person_id) DO UPDATE SET value = excluded.value, at = excluded.at",
        )?;
        mark.execute(params![self.owner, self.tile, key, person, value, Text(self.everyone.now())])?;
        Ok(())
    }

    /// Clears a person's own marks under these keys, or everybody's. Whether there were any.
    pub fn clear(&self, keys: &[String], person: Option<&str>) -> Answer<bool> {
        let mut clear = self.everyone.db().prepare_cached("DELETE FROM people_marks WHERE owner_id = ?1 AND widget = ?2 AND key = ?3 AND person_id = COALESCE(?4, person_id)")?;
        let mut cleared = 0;
        for key in keys {
            cleared += clear.execute(params![self.owner, self.tile, key, person])?;
        }
        Ok(cleared > 0)
    }
}

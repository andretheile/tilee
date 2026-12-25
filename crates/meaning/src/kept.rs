//! The vectors in the database: `widget_vectors` has those of the published tiles, `library_vectors` those of what the
//! library shows.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use rusqlite::{Connection, Row, params};
use tilee_kit::{Everyone, Time};
use tilee_rules::names::TileName;
use tilee_search::Vectors;
use tilee_storage::Text as Written;

use crate::Thing;
use crate::service::Vector;

type Result<T> = rusqlite::Result<T>;

/// All of them, as one question about all accounts sees them.
pub struct Kept<'a> {
    db: &'a Connection,
    now: Time,
}

/// What a vector was made of, and by what.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Of {
    /// The hash of the text.
    pub hash: String,
    /// The model with the version of what prepares the texts for it.
    pub model: Arc<str>,
}

/// What is kept of something in the library, by its id and the language of the text. That has no name when it is the same
/// for everybody.
pub type Key = (String, String);

impl Thing {
    pub(crate) fn key(&self) -> Key {
        (self.id.clone(), self.language.map(|language| language.to_string()).unwrap_or_default())
    }
}

/// How many vectors are read in one step, so that others get their answers in between.
const STEP: u32 = 256;

impl<'a> Kept<'a> {
    pub fn of(everyone: &'a Everyone<'_>) -> Self {
        Self { db: everyone.db(), now: everyone.now() }
    }

    /// How many accounts there are.
    pub fn accounts(&self) -> Result<u32> {
        self.db.prepare_cached("SELECT count(*) FROM users")?.query_one([], |row| row.get(0))
    }

    /// The account that comes after this one.
    pub(crate) fn account_after(&self, account: &str) -> Result<Option<Arc<str>>> {
        self.db.prepare_cached("SELECT id FROM users WHERE id > ? ORDER BY id LIMIT 1")?.query_map([account], |row| row.get(0))?.next().transpose()
    }

    /// The vectors that a model made of an account's tiles, by the names of these.
    pub fn own(&self, account: &str, model: &str) -> Result<HashMap<String, Vec<u8>>> {
        let mut own = self.db.prepare_cached("SELECT widget, vector FROM widget_vectors WHERE user_id = ? AND model = ?")?;
        own.query_map([account, model], |row| Ok((row.get(0)?, row.get(1)?)))?.collect()
    }

    /// What the vectors of an account's tiles were made of.
    pub(crate) fn of_own(&self, account: &str) -> Result<HashMap<String, Of>> {
        let mut own = self.db.prepare_cached("SELECT widget, text_hash, model FROM widget_vectors WHERE user_id = ?")?;
        own.query_map([account], |row| Ok((row.get(0)?, of(row, 1)?)))?.collect()
    }

    /// Nothing is kept for an account that is gone by now.
    pub(crate) fn keep_own(&self, account: &str, tile: &TileName, of: &Of, vector: &Vector) -> Result<()> {
        let sql = "INSERT INTO widget_vectors (user_id, widget, part, text_hash, model, vector, embedded_at) SELECT id, ?2, 0, ?3, ?4, ?5, ?6 FROM users WHERE id = ?1
                   ON CONFLICT (user_id, widget, part) DO UPDATE SET text_hash = excluded.text_hash, model = excluded.model, vector = excluded.vector, embedded_at = excluded.embedded_at";
        self.db.prepare_cached(sql)?.execute(params![account, &**tile, of.hash, of.model, vector.stored(), Written(self.now)])?;
        Ok(())
    }

    pub(crate) fn drop_own<'t>(&self, account: &str, tiles: impl IntoIterator<Item = &'t str>) -> Result<()> {
        let mut drop = self.db.prepare_cached("DELETE FROM widget_vectors WHERE user_id = ? AND widget = ?")?;
        tiles.into_iter().try_for_each(|tile| drop.execute([account, tile]).map(|_| ()))
    }

    /// What the vectors of the library were made of. Those of what it does not show any more go; the second is whether there
    /// were any.
    pub(crate) fn of_library(&self, shown: &HashSet<Key>) -> Result<(HashMap<Key, Of>, bool)> {
        let mut library = self.db.prepare_cached("SELECT entry_id, lang, text_hash, model FROM library_vectors")?;
        let all = library.query_map([], |row| Ok(((row.get(0)?, row.get(1)?), of(row, 2)?)))?.collect::<Result<HashMap<Key, Of>>>()?;
        let (kept, gone): (HashMap<_, _>, HashMap<_, _>) = all.into_iter().partition(|(key, _)| shown.contains(key));
        let mut drop = self.db.prepare_cached("DELETE FROM library_vectors WHERE entry_id = ? AND lang = ?")?;
        gone.keys().try_for_each(|(id, language)| drop.execute([id, language]).map(|_| ()))?;
        Ok((kept, !gone.is_empty()))
    }

    /// That of something a person offers goes with the offer, and so with their account.
    pub(crate) fn keep_library(&self, (id, language): &Key, of: &Of, vector: &Vector) -> Result<()> {
        let sql = "INSERT INTO library_vectors (entry_id, lang, text_hash, model, vector, embedded_at, entry_ref)
                   VALUES (?1, ?2, ?3, ?4, ?5, ?6, (SELECT id FROM library_entries WHERE id = ?1))
                   ON CONFLICT (entry_id, lang) DO UPDATE SET text_hash = excluded.text_hash, model = excluded.model, vector = excluded.vector, embedded_at = excluded.embedded_at,
                     entry_ref = excluded.entry_ref";
        self.db.prepare_cached(sql)?.execute(params![id, language, of.hash, of.model, vector.stored(), Written(self.now)])?;
        Ok(())
    }

    /// Adds the next vectors that a model made of the library, those after `last`, and gives the last of them; `None` once
    /// there are no more.
    pub(crate) fn add_library(&self, model: &str, last: &Key, to: &mut Vectors) -> Result<Option<Key>> {
        let sql = "SELECT entry_id, lang, vector FROM library_vectors WHERE model = ? AND (entry_id, lang) > (?, ?) ORDER BY entry_id, lang LIMIT ?";
        let mut library = self.db.prepare_cached(sql)?;
        let mut rows = library.query(params![model, last.0, last.1, STEP])?;
        let mut last = None;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            to.add(&id, row.get_ref(2)?.as_blob()?);
            last = Some((id, row.get(1)?));
        }
        Ok(last)
    }
}

fn of(row: &Row<'_>, first: usize) -> Result<Of> {
    Ok(Of { hash: row.get(first)?, model: row.get(first + 1)? })
}

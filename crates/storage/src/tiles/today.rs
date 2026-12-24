//! The texts of the account's Today, which the hub makes and reads: here they are only kept, and go when
//! they are to.

use std::collections::BTreeMap;

use rusqlite::{OptionalExtension, params};
use serde::Serialize;

use super::question::Account;
use crate::error::Result;

/// Of each kind the text, or the texts by tile.
#[derive(Default, Serialize)]
pub(super) struct Today {
    /// The entries and the assistant's note.
    entries: Option<String>,
    /// What the tiles' pages said for this person.
    page: BTreeMap<String, String>,
    /// What the account's own tiles said from their scripts.
    script: BTreeMap<String, String>,
    /// The board's order for a day.
    order: Option<String>,
}

impl Account<'_> {
    pub fn today(&self) -> Result<Today> {
        let mut today = Today::default();
        let mut rows = self.db().prepare_cached("SELECT kind, tile, text FROM today")?;
        let mut rows = rows.query([])?;
        while let Some(row) = rows.next()? {
            let (tile, text) = (row.get(1)?, row.get(2)?);
            match row.get_ref(0)?.as_str().unwrap_or_default() {
                "page" => _ = today.page.insert(tile, text),
                "script" => _ = today.script.insert(tile, text),
                "order" => today.order = Some(text),
                _ => today.entries = Some(text),
            }
        }
        Ok(today)
    }

    /// Puts `is` in place of `was`, the text it was made from. False, and nothing changed, when another one
    /// stands there by now.
    pub fn swap_today(&self, kind: &str, tile: &str, was: Option<&str>, is: Option<&str>) -> Result<bool> {
        self.file.change(|| {
            let db = self.db();
            let now: Option<String> = db.prepare_cached("SELECT text FROM today WHERE kind = ? AND tile = ?")?.query_one([kind, tile], |row| row.get(0)).optional()?;
            if now.as_deref() != was {
                return Ok(false);
            }
            match is {
                None => db.prepare_cached("DELETE FROM today WHERE kind = ? AND tile = ?")?.execute([kind, tile])?,
                Some(text) => db.prepare_cached("INSERT OR REPLACE INTO today (kind, tile, updated_at, text) VALUES (?, ?, ?, ?)")?.execute(params![kind, tile, self.now, text])?,
            };
            Ok(true)
        })
    }
}

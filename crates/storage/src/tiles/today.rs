//! The texts of the account's Today, which the hub makes and reads: here they are only kept, and go when
//! they are to.

use std::collections::BTreeMap;

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tilee_clock::Time;

use crate::error::Result;
use crate::question::{Account, Own};

/// Of each kind the text, or the texts by tile.
#[derive(Default, Serialize)]
pub struct Today {
    /// The entries and the assistant's note.
    entries: Option<String>,
    /// What the tiles' pages said for this person.
    page: BTreeMap<String, String>,
    /// What the account's own tiles said from their scripts.
    script: BTreeMap<String, String>,
    /// The board's order for a day.
    order: Option<String>,
}

/// The entries and the assistant's note, as an archive has them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArchivedEntries {
    pub entries: String,
    pub updated_at: Time,
}

/// Which text of an account's Today is meant.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TodayText<'a> {
    /// The entries and the assistant's note.
    Entries,
    /// What a tile's page said for this person. The tile is named as on their board: `todo`, or `@anna/todo`.
    Page(&'a str),
    /// What one of the account's own tiles said from its script. It goes with the tile.
    Script(&'a str),
    /// The board's order for a day.
    Order,
}

impl TodayText<'_> {
    fn key(&self) -> [&str; 2] {
        match self {
            Self::Entries => ["entries", ""],
            Self::Page(tile) => ["page", tile],
            Self::Script(tile) => ["script", tile],
            Self::Order => ["order", ""],
        }
    }
}

impl Today {
    #[must_use]
    pub fn text(&self, which: TodayText<'_>) -> Option<&str> {
        match which {
            TodayText::Entries => self.entries.as_deref(),
            TodayText::Page(tile) => self.page.get(tile).map(String::as_str),
            TodayText::Script(tile) => self.script.get(tile).map(String::as_str),
            TodayText::Order => self.order.as_deref(),
        }
    }

    /// The tiles whose pages said something, as the person's board names them.
    pub fn pages(&self) -> impl Iterator<Item = &str> {
        self.page.keys().map(String::as_str)
    }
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

    /// The entries and the note, for an archive.
    pub fn export_entries(&self) -> Result<Option<ArchivedEntries>> {
        let mut entries = self.db().prepare_cached("SELECT text, updated_at FROM today WHERE kind = 'entries'")?;
        Ok(entries.query_one([], |row| Ok(ArchivedEntries { entries: row.get(0)?, updated_at: row.get(1)? })).optional()?)
    }

    /// Puts the entries of an archive in the place of those that are there, unless they were changed since `keep_since`. The
    /// board's order for a day goes: it is that of the board that was there.
    pub fn import_entries(&self, archived: Option<&ArchivedEntries>, keep_since: Option<Time>) -> Result<()> {
        let db = self.db();
        db.execute("DELETE FROM today WHERE kind = 'order' OR (kind = 'entries' AND updated_at < ?)", [keep_since.unwrap_or(Time(i64::MAX))])?;
        if let Some(ArchivedEntries { entries, updated_at }) = archived {
            db.execute("INSERT OR IGNORE INTO today (kind, tile, updated_at, text) VALUES ('entries', '', ?, ?)", params![updated_at, entries])?;
        }
        Ok(())
    }

    /// Puts `is` in place of `was`, the text it was made from. False, and nothing changed, when another one
    /// stands there by now.
    pub fn swap_today(&self, kind: &str, tile: &str, was: Option<&str>, is: Option<&str>) -> Result<bool> {
        self.file.change(|| {
            let now: Option<String> = self.db().prepare_cached("SELECT text FROM today WHERE kind = ? AND tile = ?")?.query_one([kind, tile], |row| row.get(0)).optional()?;
            if now.as_deref() != was {
                return Ok(false);
            }
            self.put_today([kind, tile], is)?;
            Ok(true)
        })
    }

    fn put_today(&self, [kind, tile]: [&str; 2], text: Option<&str>) -> Result<()> {
        let db = self.db();
        match text {
            None => db.prepare_cached("DELETE FROM today WHERE kind = ? AND tile = ?")?.execute([kind, tile])?,
            Some(text) => db.prepare_cached("INSERT OR REPLACE INTO today (kind, tile, updated_at, text) VALUES (?, ?, ?, ?)")?.execute(params![kind, tile, self.now, text])?,
        };
        Ok(())
    }
}

impl Own<'_> {
    /// Keeps a text of Today in the place of the one that is there, or none.
    pub fn set_today(&self, which: TodayText<'_>, text: Option<&str>) -> Result<()> {
        self.put_today(which.key(), text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_is_found_where_it_is_kept() {
        let today = Today {
            entries: Some("e".into()),
            page: BTreeMap::from([("@anna/todo".into(), "p".into())]),
            script: BTreeMap::from([("todo".into(), "s".into())]),
            order: Some("o".into()),
        };
        let of = |which| today.text(which);
        assert_eq!([of(TodayText::Entries), of(TodayText::Page("@anna/todo")), of(TodayText::Script("todo")), of(TodayText::Order)], [Some("e"), Some("p"), Some("s"), Some("o")]);
        assert_eq!([of(TodayText::Page("todo")), of(TodayText::Script("@anna/todo"))], [None, None]);
        assert_eq!(today.pages().collect::<Vec<_>>(), ["@anna/todo"]);
        assert_eq!(TodayText::Script("todo").key(), ["script", "todo"]);
    }
}

//! Copies of the notes the account shows to others, so that somebody can look while the account's workspace
//! sleeps. Who may see one stands elsewhere; a copy that nobody has a right to is deleted, with its bytes.

use rusqlite::params;
use serde::{Deserialize, Serialize};

use super::contents::list;
use crate::error::Result;
use crate::question::Account;

/// One is named by its entry and the hash of its words, so that two people can be shown two versions of
/// one note.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NoteCopy {
    pub entry: String,
    pub sha: String,
    /// The tile or folder whose chat the note belongs to; none for the board's.
    pub set: Option<String>,
    pub page: String,
    pub words: String,
}

impl Account<'_> {
    pub fn shown(&self) -> Result<Vec<NoteCopy>> {
        let mut rows = self.db().prepare_cached("SELECT entry, sha, notes_set, page, words FROM shown ORDER BY rowid")?;
        let copies = rows.query_map([], |row| Ok(NoteCopy { entry: row.get(0)?, sha: row.get(1)?, set: row.get(2)?, page: row.get(3)?, words: row.get(4)? }))?;
        Ok(copies.collect::<rusqlite::Result<_>>()?)
    }

    pub fn shows_any(&self) -> Result<bool> {
        Ok(self.db().prepare_cached("SELECT 1 FROM shown LIMIT 1")?.exists([])?)
    }

    pub fn set_shown(&self, copies: &[NoteCopy], wanted: &[String]) -> Result<()> {
        let gone = self.file.change(|| {
            let mut keep = self.db().prepare_cached(
                "INSERT INTO shown (entry, sha, notes_set, page, words) VALUES (?, ?, ?, ?, ?) ON CONFLICT (entry, sha) DO UPDATE SET notes_set = excluded.notes_set, page = excluded.page",
            )?;
            for NoteCopy { entry, sha, set, page, words } in copies {
                keep.execute(params![entry, sha, set, page, words])?;
            }
            Ok(self.db().prepare_cached("DELETE FROM shown WHERE entry || ' ' || sha NOT IN (SELECT value FROM json_each(?))")?.execute([list(wanted)?])?)
        })?;
        if gone > 0 {
            self.file.empty_log()?;
        }
        Ok(())
    }
}

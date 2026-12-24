//! The library: the tiles that people offer to everybody on this server.

use std::collections::HashMap;

use rusqlite::{Connection, Row};
use tilee_kit::Everyone;

type Result<T> = rusqlite::Result<T>;

/// What is stored of it, as one question about all accounts sees it.
pub struct Library<'a> {
    db: &'a Connection,
}

/// A tile that somebody offers, in its newest version.
pub struct Offer {
    pub id: String,
    pub version: u32,
    pub title: String,
    /// Whose it is, by name and handle.
    pub owner: String,
    pub handle: String,
    pub has_script: bool,
    /// Whom its script asks.
    pub contacts: Vec<String>,
    pub at: String,
    pub taken: u32,
    /// When an administrator took it down.
    pub removed: Option<String>,
}

/// What there is about a starter.
#[derive(Clone, Copy, Default)]
pub struct AboutStarter {
    pub taken: u32,
    /// An administrator hid it.
    pub hidden: bool,
}

impl<'a> Library<'a> {
    pub fn of(everyone: &'a Everyone<'_>) -> Self {
        Self { db: everyone.db() }
    }

    /// All that is offered, the newest first, and what was taken down as well.
    pub fn offers(&self) -> Result<Vec<Offer>> {
        let sql = "SELECT e.id, e.version, v.title, u.name, u.handle, v.has_script, v.contacts, v.offered_at, e.taken, e.removed_at
                   FROM library_entries e JOIN library_versions v ON v.entry_id = e.id AND v.version = e.version JOIN users u ON u.id = e.user_id
                   ORDER BY v.offered_at DESC, e.id";
        let offer = |row: &Row<'_>| {
            Ok(Offer {
                id: row.get(0)?,
                version: row.get(1)?,
                title: row.get(2)?,
                owner: row.get(3)?,
                handle: row.get(4)?,
                has_script: row.get(5)?,
                contacts: crate::json(row, 6)?,
                at: row.get(7)?,
                taken: row.get(8)?,
                removed: row.get(9)?,
            })
        };
        self.db.prepare_cached(sql)?.query_map([], offer)?.collect()
    }

    pub fn has(&self, id: &str) -> Result<bool> {
        self.db.prepare_cached("SELECT 1 FROM library_entries WHERE id = ?")?.exists([id])
    }

    /// The starters that somebody took or an administrator hid, by name.
    pub fn starters(&self) -> Result<HashMap<String, AboutStarter>> {
        let mut starters = self.db.prepare_cached("SELECT name, taken, hidden_at IS NOT NULL FROM library_starters")?;
        starters.query_map([], |row| Ok((row.get(0)?, AboutStarter { taken: row.get(1)?, hidden: row.get(2)? })))?.collect()
    }
}

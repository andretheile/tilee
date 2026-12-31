//! What is kept of a tile or a look that somebody offered here and withdrew: only what makes it the same one when it is
//! offered again. So its versions go on, whoever took it hears of the next one, and the gallery's own version of it is found.

use rusqlite::{Connection, OptionalExtension as _, Result, params};

use crate::proposals::Thing;

pub struct Withdrawn {
    /// What it had for an id, which its proposals name as well.
    pub id: String,
    /// Its last version.
    pub version: u32,
    pub taken: u32,
}

impl Withdrawn {
    pub fn keep(&self, db: &Connection, account: &str, of: Thing, name: &str) -> Result<()> {
        let sql = "INSERT OR REPLACE INTO withdrawn_offers (user_id, kind, name, entry_id, version, taken) VALUES (?, ?, ?, ?, ?, ?)";
        db.prepare_cached(sql)?.execute(params![account, of.as_str(), name, self.id, self.version, self.taken]).map(drop)
    }

    /// What was kept of something that is offered again, which is kept no longer.
    pub fn again(db: &Connection, account: &str, of: Thing, name: &str) -> Result<Option<Self>> {
        let sql = "DELETE FROM withdrawn_offers WHERE user_id = ? AND kind = ? AND name = ? RETURNING entry_id, version, taken";
        db.prepare_cached(sql)?.query_row([account, of.as_str(), name], |row| Ok(Self { id: row.get(0)?, version: row.get(1)?, taken: row.get(2)? })).optional()
    }
}

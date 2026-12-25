use std::collections::HashSet;

use rusqlite::{OptionalExtension, params};
use serde::Serialize;
use serde_json::value::RawValue;

use crate::directory::Everyone;
use crate::directory::people::Named;
use crate::error::Result;

/// What a board showed of a tile whose sharing ended.
#[derive(Debug, Serialize)]
pub struct Ended {
    pub owner: Named,
    pub title: Box<RawValue>,
}

impl Everyone<'_> {
    /// Keeps what a tile on somebody's board is called, for when its sharing ends. It is written only when it changed, as a
    /// board asks for it each time it is shown.
    pub fn note_title(&self, viewer: &str, owner: &str, tile: &str, title: &str) -> Result<()> {
        let mut noted = self.db.prepare_cached("SELECT 1 FROM shared_titles WHERE viewer_id = ? AND owner_id = ? AND widget = ? AND title = ?")?;
        if !noted.exists(params![viewer, owner, tile, title])? {
            let mut note = self.db.prepare_cached(
                "INSERT INTO shared_titles (viewer_id, owner_id, widget, title) VALUES (?, ?, ?, ?) ON CONFLICT (viewer_id, owner_id, widget) DO UPDATE SET title = excluded.title",
            )?;
            note.execute(params![viewer, owner, tile, title])?;
        }
        Ok(())
    }

    /// What somebody's board showed of a tile last; `None` when it never did.
    pub fn title(&self, viewer: &str, owner: &str, tile: &str) -> Result<Option<Ended>> {
        let mut noted = self
            .db
            .prepare_cached("SELECT u.handle, u.name, t.title FROM shared_titles t JOIN users u ON u.id = t.owner_id WHERE t.viewer_id = ? AND t.owner_id = ? AND t.widget = ?")?;
        let noted = noted.query_one(params![viewer, owner, tile], |row| Ok((Named { handle: row.get(0)?, name: row.get(1)? }, row.get(2)?))).optional()?;
        noted.map(|(owner, title)| Ok(Ended { owner, title: RawValue::from_string(title)? })).transpose()
    }

    /// Forgets the titles of tiles that are not among these of a board, each as `@anna/todo`.
    pub fn keep_titles(&self, viewer: &str, tiles: &[String]) -> Result<()> {
        let kept: HashSet<&str> = tiles.iter().map(String::as_str).collect();
        let mut noted = self
            .db
            .prepare_cached("SELECT t.owner_id, t.widget, '@' || u.handle || '/' || t.widget FROM shared_titles t JOIN users u ON u.id = t.owner_id WHERE t.viewer_id = ?")?;
        let noted = noted.query_map([viewer], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?.collect::<rusqlite::Result<Vec<(String, String, String)>>>()?;
        let mut forget = self.db.prepare_cached("DELETE FROM shared_titles WHERE viewer_id = ? AND owner_id = ? AND widget = ?")?;
        for (owner, tile, address) in noted {
            if !kept.contains(address.as_str()) {
                forget.execute([viewer, &owner, &tile])?;
            }
        }
        Ok(())
    }

    /// Forgets what a board showed of this owner.
    pub fn forget_titles(&self, viewer: &str, owner: &str) -> Result<()> {
        self.db.prepare_cached("DELETE FROM shared_titles WHERE viewer_id = ? AND owner_id = ?")?.execute([viewer, owner])?;
        Ok(())
    }
}

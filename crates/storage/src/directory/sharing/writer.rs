use rusqlite::{OptionalExtension, params};
use schemars::JsonSchema;
use serde::Serialize;

use super::access::PEOPLE;
use crate::directory::Everyone;
use crate::error::Result;

/// Somebody as others are told of them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[schemars(rename = "TileWriter")]
pub struct Told {
    /// Their handle; in a tile that knows its people, the id by which it knows them.
    pub id: String,
    pub name: String,
}

/// Who wrote something in a tile.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Writer {
    /// The account that is kept as the writer. `None`: nobody, so that nothing can tell it later.
    pub kept: Option<String>,
    /// Who it is for the others who see the tile, if they may know.
    pub told: Option<Told>,
}

impl Writer {
    fn kept(person: &str, told: Option<Told>) -> Self {
        Self { kept: Some(person.to_owned()), told }
    }
}

impl Everyone<'_> {
    /// Who it is that `person` writes, or wrote, something in a tile of the owner's.
    ///
    /// Most tiles do not know who sees them, and a writer is told by handle and name. One whose owner had it know its
    /// people has asked each of them. Whoever said yes is told by the id that the tile has for them, though not while
    /// they are suspended. Whoever did not is nobody.
    pub fn writer(&self, owner: &str, tile: &str, person: &str) -> Result<Writer> {
        let mut found = self.db.prepare_cached(&format!(
            "SELECT u.handle, u.name,
               EXISTS (SELECT 1 FROM people_switches WHERE owner_id = ?1 AND widget = ?2) AND (u.id = ?1 OR u.id IN ({PEOPLE})),
               (SELECT tile_id FROM people_answers WHERE owner_id = ?1 AND widget = ?2 AND person_id = u.id AND answer = 'yes'),
               (SELECT COUNT(*) FROM standing WHERE id IN (?1, u.id)) = IIF(u.id = ?1, 1, 2)
             FROM users u WHERE u.id = ?3"
        ))?;
        let found = found.query_one(params![owner, tile, person], |row| {
            let account = Told { id: row.get(0)?, name: row.get(1)? };
            let (is_asked, known_as, is_served): (bool, Option<String>, bool) = (row.get(2)?, row.get(3)?, row.get(4)?);
            Ok(match (is_asked, known_as) {
                (false, _) => Writer::kept(person, Some(account)),
                (true, Some(id)) => Writer::kept(person, is_served.then_some(Told { id, ..account })),
                (true, None) => Writer { kept: None, told: None },
            })
        });
        // An account that is gone has no name any longer.
        Ok(found.optional()?.unwrap_or_else(|| Writer::kept(person, None)))
    }
}

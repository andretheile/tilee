//! When each person looked last at a tile that others may change, so that it can say what they changed since. Nobody is
//! told of it, not the tile's owner either.

use std::collections::{HashMap, HashSet};

use rusqlite::params;
use tilee_kit::{Answer, Everyone};
use tilee_storage::Text;

/// What is kept of somebody whom a tile is no longer shared with goes, so that a share that is given again begins anew;
/// and so does the owner's own where nobody else may change the tile. Where somebody may now, the owner's begins.
pub(crate) fn follow(everyone: &Everyone<'_>, owner: &str) -> Answer<()> {
    let changed_by_others: HashSet<String> = everyone.edited_by_others(owner)?.into_iter().collect();
    let mut looks = everyone.db().prepare_cached("SELECT person_id, widget FROM tile_looks WHERE owner_id = ?")?;
    let looks = looks.query_map([owner], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<Vec<(String, String)>>>()?;
    let mut viewers: HashMap<String, (HashSet<String>, bool)> = HashMap::new();
    let mut forget = everyone.db().prepare_cached("DELETE FROM tile_looks WHERE person_id = ? AND owner_id = ? AND widget = ?")?;
    for (person, tile) in looks {
        let is_theirs = if person == owner {
            changed_by_others.contains(&tile)
        } else {
            if !viewers.contains_key(&tile) {
                let who = everyone.viewers(owner, &tile)?;
                viewers.insert(tile.clone(), (who.accounts.into_iter().collect(), who.everyone));
            }
            viewers.get(&tile).is_some_and(|(accounts, all)| *all || accounts.contains(&person))
        };
        if !is_theirs {
            forget.execute([&person, owner, &tile])?;
        }
    }
    let mut begin = everyone.db().prepare_cached("INSERT OR IGNORE INTO tile_looks (person_id, owner_id, widget, looked_at) VALUES (?1, ?1, ?2, ?3)")?;
    for tile in changed_by_others {
        begin.execute(params![owner, tile, Text(everyone.now())])?;
    }
    Ok(())
}

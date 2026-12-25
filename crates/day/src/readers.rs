//! Whose something reads which tiles, such as a person's rules of what must fit. Every write to any tile asks for its
//! readers, who are few or none however many people there are, so it is kept both ways.

use std::collections::{HashMap, HashSet};
use std::hash::Hash;
use std::sync::Arc;

use tilee_boards::TileId;

#[derive(Default)]
pub(crate) struct Readers {
    reads: HashMap<Arc<str>, HashSet<TileId>>,
    of_tile: HashMap<TileId, HashSet<Arc<str>>>,
    /// Who reads any tile of an account.
    of_owner: HashMap<Arc<str>, HashSet<Arc<str>>>,
}

impl Readers {
    /// What somebody reads from now on, in place of what they read before.
    pub fn set(&mut self, person: &Arc<str>, tiles: HashSet<TileId>) {
        for tile in self.reads.remove(person).unwrap_or_default() {
            leaves(&mut self.of_owner, &tile.owner, person);
            leaves(&mut self.of_tile, &tile, person);
        }
        for tile in &tiles {
            self.of_owner.entry(Arc::clone(&tile.owner)).or_default().insert(Arc::clone(person));
            self.of_tile.entry(tile.clone()).or_default().insert(Arc::clone(person));
        }
        if !tiles.is_empty() {
            self.reads.insert(Arc::clone(person), tiles);
        }
    }

    pub fn of(&self, tile: &TileId) -> impl Iterator<Item = &Arc<str>> {
        self.of_tile.get(tile).into_iter().flatten()
    }

    /// Who reads any tile of this account.
    pub(crate) fn of_any(&self, owner: &str) -> impl Iterator<Item = &Arc<str>> {
        self.of_owner.get(owner).into_iter().flatten()
    }
}

fn leaves<K: Hash + Eq>(readers: &mut HashMap<K, HashSet<Arc<str>>>, of: &K, person: &Arc<str>) {
    if let Some(there) = readers.get_mut(of) {
        there.remove(person);
        if there.is_empty() {
            readers.remove(of);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tile(owner: &str, name: &str) -> TileId {
        TileId { owner: owner.into(), name: name.try_into().unwrap() }
    }

    #[test]
    fn knows_who_reads_a_tile_and_forgets_them_all() {
        let mut readers = Readers::default();
        let [anna, ben] = ["anna", "ben"].map(Arc::from);
        let of = |readers: &Readers, owner, name| readers.of(&tile(owner, name)).map(ToString::to_string).collect::<Vec<_>>();
        readers.set(&anna, HashSet::from([tile("anna", "football"), tile("ben", "away")]));
        readers.set(&ben, HashSet::from([tile("ben", "football")]));
        assert_eq!((of(&readers, "anna", "football"), of(&readers, "ben", "away"), of(&readers, "anna", "away")), (vec!["anna".into()], vec!["anna".into()], vec![]));
        assert_eq!(readers.of_any("ben").count(), 2);
        readers.set(&anna, HashSet::from([tile("anna", "football")]));
        assert_eq!((of(&readers, "ben", "away"), readers.of_any("ben").count()), (vec![], 1));
        readers.set(&anna, HashSet::new());
        readers.set(&ben, HashSet::new());
        assert!(readers.reads.is_empty() && readers.of_tile.is_empty() && readers.of_owner.is_empty());
    }
}

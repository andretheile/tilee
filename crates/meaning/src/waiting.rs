//! Whose tiles are still to be looked at. Those who published something come before the others, in their order. Everybody
//! is looked at after the start of the hub and when the service has another model, one account after the other, and of
//! these only the last one is remembered, however many there are.

use std::collections::{BTreeSet, HashMap, VecDeque};
use std::sync::Arc;

use tilee_rules::names::TileName;

#[derive(Default)]
pub struct Waiting {
    /// In the order in which they published. One that is not in `changed` any more is done.
    order: VecDeque<Arc<str>>,
    /// The tiles whose text is another one now.
    changed: HashMap<Arc<str>, BTreeSet<TileName>>,
    everybody: Option<Everybody>,
}

struct Everybody {
    /// The last one that was looked at.
    last: Arc<str>,
    left: u32,
}

#[derive(Debug, PartialEq)]
pub enum Next {
    /// These tiles of an account.
    Changed(Arc<str>, BTreeSet<TileName>),
    /// All tiles of the account that comes after this one.
    After(Arc<str>),
}

impl Waiting {
    pub fn changed(&mut self, account: &Arc<str>, tiles: BTreeSet<TileName>) {
        if !self.changed.contains_key(account) {
            self.order.push_back(Arc::clone(account));
        }
        self.changed.entry(Arc::clone(account)).or_default().extend(tiles);
    }

    pub fn forget(&mut self, account: &str) {
        self.changed.remove(account);
    }

    /// Everybody waits, who are so many.
    pub fn everybody(&mut self, count: u32) {
        self.everybody = Some(Everybody { last: "".into(), left: count });
    }

    /// The next one, who with [`Next::Changed`] does not wait any more.
    pub fn next(&mut self) -> Option<Next> {
        while let Some(account) = self.order.pop_front() {
            if let Some(tiles) = self.changed.remove(&account) {
                return Some(Next::Changed(account, tiles));
            }
        }
        self.everybody.as_ref().map(|everybody| Next::After(Arc::clone(&everybody.last)))
    }

    /// The one after the last of everybody was looked at; `None` when there is none.
    pub(crate) fn went_on_to(&mut self, account: Option<Arc<str>>) {
        self.everybody = self.everybody.take().zip(account).map(|(everybody, last)| Everybody { last, left: everybody.left.saturating_sub(1) });
    }

    /// How many accounts wait.
    pub fn len(&self) -> usize {
        self.changed.len() + self.everybody.as_ref().map_or(0, |everybody| everybody.left as usize)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tiles(names: &[&str]) -> BTreeSet<TileName> {
        names.iter().map(|name| (*name).try_into().unwrap()).collect()
    }

    #[test]
    fn who_published_comes_first_and_once() {
        let [anna, ben, cleo] = ["anna", "ben", "cleo"].map(Arc::<str>::from);
        let mut waiting = Waiting::default();
        waiting.everybody(2);
        waiting.changed(&cleo, tiles(&["todo"]));
        waiting.changed(&ben, tiles(&["notes"]));
        waiting.changed(&anna, tiles(&["notes"]));
        waiting.changed(&cleo, tiles(&["clock"]));
        assert_eq!(waiting.len(), 5);
        waiting.forget("ben");
        assert_eq!(waiting.next(), Some(Next::Changed(Arc::clone(&cleo), tiles(&["clock", "todo"]))));
        // One that publishes again while it is looked at waits again.
        waiting.changed(&cleo, tiles(&["todo"]));
        assert_eq!(waiting.next(), Some(Next::Changed(Arc::clone(&anna), tiles(&["notes"]))));
        assert_eq!(waiting.next(), Some(Next::Changed(cleo, tiles(&["todo"]))));

        assert_eq!((waiting.next(), waiting.len()), (Some(Next::After("".into())), 2));
        waiting.went_on_to(Some(Arc::clone(&anna)));
        assert_eq!((waiting.next(), waiting.len()), (Some(Next::After(Arc::clone(&anna))), 1));
        // Somebody came meanwhile.
        waiting.went_on_to(Some(ben));
        waiting.went_on_to(Some(anna));
        assert_eq!(waiting.len(), 0);
        waiting.went_on_to(None);
        assert_eq!((waiting.next(), waiting.len()), (None, 0));
    }
}

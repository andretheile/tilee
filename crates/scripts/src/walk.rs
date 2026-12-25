//! What is reached from some scripts by what they name in turn.

use std::collections::{HashSet, VecDeque};
use std::sync::Arc;

/// Goes along scripts, breadth first and each once, until it has gone to so many. Whoever walks says at each what it
/// names ([`Self::on_to`]). Most of it is mostly known already, and costs no more than a look.
pub struct Walk {
    seen: HashSet<Arc<str>>,
    next: VecDeque<Arc<str>>,
    most: usize,
    cut: bool,
}

impl Walk {
    pub fn from(scripts: impl IntoIterator<Item = Arc<str>>, most: usize) -> Self {
        let mut walk = Self { seen: HashSet::new(), next: VecDeque::new(), most, cut: false };
        scripts.into_iter().for_each(|script| walk.on_to(&script));
        walk
    }

    pub fn next(&mut self) -> Option<Arc<str>> {
        self.next.pop_front()
    }

    pub(crate) fn on_to(&mut self, script: &str) {
        if self.seen.contains(script) {
            return;
        }
        if self.seen.len() == self.most {
            self.cut = true;
            return;
        }
        let script = Arc::<str>::from(script);
        self.seen.insert(Arc::clone(&script));
        self.next.push_back(script);
    }

    /// Whether there are more scripts than it goes to.
    pub fn is_cut(&self) -> bool {
        self.cut
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A library whose 50 modules all name the same 20 helpers, the last of which has a part of its own.
    fn walked(most: usize) -> (Vec<Arc<str>>, bool) {
        let mut walk = Walk::from(["library".into()], most);
        let mut all = Vec::new();
        while let Some(script) = walk.next() {
            match script.split(' ').next().unwrap() {
                "library" => (0..50).for_each(|at| walk.on_to(&format!("module {at}"))),
                "module" => (0..20).for_each(|at| walk.on_to(&format!("helper {at}"))),
                _ if &*script == "helper 19" => ["part", "library"].iter().for_each(|script| walk.on_to(script)),
                _ => {}
            }
            all.push(script);
        }
        (all, walk.is_cut())
    }

    #[test]
    fn goes_to_each_script_once_and_counts_none_twice() {
        let (all, cut) = walked(1 + 50 + 20 + 1);
        assert_eq!((all.len(), all.last().map(|last| &**last), cut), (72, Some("part"), false));
        let (all, cut) = walked(71);
        assert_eq!((all.len(), all.last().map(|last| &**last), cut), (71, Some("helper 19"), true));
    }
}

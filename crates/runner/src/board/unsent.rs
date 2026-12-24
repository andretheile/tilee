//! What of the board does not go up as it is, and why. It goes with the draft, whichever part it is of: there its owner and
//! the builder read it.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tilee_log::Log;
use tilee_rules::problems::{Level, Problem};
use tilee_rules::snapshot::PROBLEMS_MAX;

use crate::reports::{Kind, Reports};

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Unsent {
    problems: Arc<Mutex<BTreeMap<Kind, Vec<Problem>>>>,
    reports: Reports,
    log: Log,
}

pub fn error(file: impl Into<String>, message: String) -> Problem {
    Problem { level: Level::Error, file: file.into(), message, message_said: None }
}

impl Unsent {
    pub fn new(reports: Reports, log: Log) -> Self {
        Self { problems: Arc::default(), reports, log }
    }

    /// Everything that is wrong with one part, in the place of what was.
    pub fn say(&self, of: Kind, problems: Vec<Problem>) {
        let mut all = self.all();
        if all.get(&of).map_or(&[][..], Vec::as_slice) == problems {
            return;
        }
        for Problem { file, message, .. } in &problems {
            self.log.warn("board.unsent", &[("file", file), ("problem", message)]);
        }
        all.insert(of, problems);
        if of != Kind::Draft {
            self.reports.changed(Kind::Draft);
        }
    }

    /// All of it, as much as the hub takes.
    pub fn list(&self) -> Vec<Problem> {
        let all = self.all();
        let all: Vec<_> = all.values().flatten().collect();
        let listed = if all.len() > PROBLEMS_MAX { PROBLEMS_MAX - 1 } else { all.len() };
        let more = (listed < all.len()).then(|| error(".", format!("{} more files were left out because of a limit", all.len() - listed)));
        all[..listed].iter().copied().cloned().chain(more).collect()
    }

    fn all(&self) -> MutexGuard<'_, BTreeMap<Kind, Vec<Problem>>> {
        self.problems.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_parts_are_listed_in_their_order_and_the_rest_is_counted() {
        let log = Log::new(Box::new(drop));
        let unsent = Unsent::new(Reports::new(log.clone()), log);
        let problems = |of: &str, count: usize| (0..count).map(|n| error(format!("{of}{n}"), "too large".into())).collect::<Vec<_>>();
        unsent.say(Kind::Sites, problems("site", 1));
        unsent.say(Kind::Draft, problems("draft", 49));
        assert_eq!(unsent.list(), [problems("draft", 49), problems("site", 1)].concat());
        unsent.say(Kind::Published, problems("tile", 3));
        let list = unsent.list();
        assert_eq!((list.len(), list[48].file.as_str()), (50, "draft48"));
        assert_eq!(list[49], error(".", "4 more files were left out because of a limit".into()));
        unsent.say(Kind::Draft, Vec::new());
        assert_eq!(unsent.list(), [problems("tile", 3), problems("site", 1)].concat());
    }
}

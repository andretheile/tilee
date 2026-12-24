//! What the hub keeps piece by piece: each has a name, and a path of its own.

use std::collections::BTreeMap;

use crate::hub::{Hub, HubFailure};

pub struct Pieces {
    /// Each is at this path and its name.
    at: String,
    /// The hash of each as the hub has it, or would not have it: that one is not sent again until it is another.
    known: BTreeMap<String, String>,
}

impl Pieces {
    /// Those that the hub has, by its own word.
    pub fn at(path: impl Into<String>, has: BTreeMap<String, String>) -> Self {
        Self { at: path.into(), known: has }
    }

    pub fn path(&self, name: &str) -> String {
        format!("{}/{name}", self.at)
    }

    /// Whether there is no sense in sending a piece of this hash.
    pub fn knows(&self, name: &str, hash: &str) -> bool {
        self.known.get(name).is_some_and(|known| known == hash)
    }

    /// Notes what came of sending one, and says why the hub does not want it, if that is so.
    pub fn note(&mut self, name: &str, hash: &str, sent: Result<(), HubFailure>) -> Result<Option<HubFailure>, HubFailure> {
        let refused = match sent {
            Err(failure) if failure.may_pass() => return Err(failure),
            sent => sent.err(),
        };
        self.known.insert(name.to_owned(), hash.to_owned());
        Ok(refused)
    }

    /// Removes those that are no more, and returns whether there was one.
    pub async fn keep(&mut self, hub: &Hub, is_there: impl Fn(&str) -> bool) -> Result<bool, HubFailure> {
        let gone: Vec<_> = self.known.keys().filter(|name| !is_there(name)).cloned().collect();
        for name in &gone {
            hub.delete(&self.path(name)).await?;
            self.known.remove(name);
        }
        Ok(!gone.is_empty())
    }
}

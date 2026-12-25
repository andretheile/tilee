//! A model that the service runs, with all that is known of its vectors beside the database. Another model is another one
//! of these, and so nothing that one of them said ever counts for another.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tilee_rules::names::TileName;
use tilee_search::{PREPARATION, Rule, Vectors, reference};

use crate::kept::Key;
use crate::service::{AT_ONCE, Service, Unanswered};

/// Both numbers are measured with the real model (EmbeddingGemma 2).
const REAL: Rule = Rule { floor: 0.7, margin: 0.09 };
/// The service without a model, for tests and development, makes a vector of the words themselves. There, texts match that
/// have most of their words in common.
const HASH: (&str, Rule) = ("hash", Rule { floor: 0.25, margin: 0.1 });

pub struct Model {
    pub name: String,
    /// What the database calls the vectors that it made: they are others also when the texts are prepared in another way.
    pub kept_as: Arc<str>,
    pub rule: Rule,
    /// The vectors that say how close anything at all is to a request.
    pub reference: Vectors,
    memory: Mutex<Memory>,
}

#[derive(Default)]
struct Memory {
    /// The tiles whose text it does not take, by account, with the hash of that.
    refused: HashMap<Arc<str>, HashMap<TileName, String>>,
    read: HashMap<Key, Read>,
}

/// What was read of something in the library.
#[derive(Clone)]
pub struct Read {
    pub mark: String,
    /// The hash of its text.
    pub hash: String,
    /// The model does not take the text.
    pub is_refused: bool,
}

impl Model {
    pub async fn learn(service: &Service, name: String) -> Result<Self, Unanswered> {
        let mut vectors = Vectors::default();
        for texts in reference().chunks(AT_ONCE) {
            let texts: Vec<_> = texts.iter().map(String::as_str).collect();
            for (text, vector) in texts.iter().zip(service.texts(&texts, &name).await?) {
                vectors.add(text, &vector.stored());
            }
        }
        let rule = if name == HASH.0 { HASH.1 } else { REAL };
        Ok(Self { kept_as: format!("{name}+{PREPARATION}").into(), name, rule, reference: vectors, memory: Mutex::default() })
    }

    /// Does not take this text of a tile.
    pub fn refuse(&self, account: &Arc<str>, tile: TileName, hash: String) {
        self.memory().refused.entry(Arc::clone(account)).or_default().insert(tile, hash);
    }

    /// The hash of the text of this tile that it did not take.
    pub fn refused(&self, account: &str, tile: &TileName) -> Option<String> {
        self.memory().refused.get(account)?.get(tile).cloned()
    }

    /// These tiles are not on the account's board any more.
    pub(crate) fn forget_tiles(&self, account: &str, tiles: &[TileName]) {
        let mut memory = self.memory();
        if let Some(refused) = memory.refused.get_mut(account) {
            refused.retain(|tile, _| !tiles.contains(tile));
            if refused.is_empty() {
                memory.refused.remove(account);
            }
        }
    }

    pub fn forget(&self, account: &str) {
        self.memory().refused.remove(account);
    }

    /// What was read last of something in the library.
    pub fn read(&self, key: &Key) -> Option<Read> {
        self.memory().read.get(key).cloned()
    }

    pub fn has_read(&self, key: Key, read: Read) {
        self.memory().read.insert(key, read);
    }

    /// The library shows these and no others.
    pub fn keep_only(&self, shown: &HashSet<Key>) {
        self.memory().read.retain(|key, _| shown.contains(key));
    }

    fn memory(&self) -> MutexGuard<'_, Memory> {
        self.memory.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

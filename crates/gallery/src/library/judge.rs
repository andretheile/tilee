//! Looks for private things in the copies that people offer.
//!
//! That reads every character of a copy and of what its owner has in the tile, so it is done beside everything else, never
//! twice for the same, and at most so often for one account.

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use indexmap::IndexMap;
use serde_json::Value;
use serde_json::value::RawValue;
use tilee_check::{Copy, Problem};
use tilee_kit::limits::Rate;
use tilee_kit::{Answer, Refusal, Time};
use tilee_rules::json;
use tokio::sync::{OnceCell, Semaphore};
use tokio::task::spawn_blocking;

use super::too_often;

const A_MINUTE: usize = 20;
/// So many answers are kept.
const KEPT: usize = 500;

pub struct Judge {
    made: Rate<Arc<str>>,
    known: Mutex<IndexMap<Key, Answered>>,
    /// So many are looked through at once.
    places: Semaphore,
}

/// Whose copy, the hash of it, and the time of what the tile holds.
type Key = (Arc<str>, String, Option<Time>);
/// The answer, or where it will be for everybody who asks the same meanwhile.
type Answered = Arc<OnceCell<Arc<[Problem]>>>;

impl Judge {
    pub fn new() -> Self {
        let places = std::thread::available_parallelism().map_or(1, |all| (all.get() / 2).max(1));
        Self { made: Rate::new(A_MINUTE, Duration::from_mins(1)).forgetting(), known: Mutex::default(), places: Semaphore::new(places) }
    }

    /// The private things in a copy, whose owner has `data` in the tile since then.
    pub async fn private_lines(&self, account: &Arc<str>, copy: Arc<Copy>, data: Option<Box<RawValue>>, since: Option<Time>, now: Time) -> Answer<Arc<[Problem]>> {
        let cell = self.cell((Arc::clone(account), copy.hash(), since));
        let found = cell.get_or_try_init(async || {
            self.may(account, now)?;
            let _place = self.places.acquire().await.map_err(Refusal::broken)?;
            let look = move || {
                let data = data.and_then(|data| json::parse(data.get()).ok()).unwrap_or(Value::Null);
                Arc::from(copy.private_lines(&data))
            };
            spawn_blocking(look).await.map_err(Refusal::broken)
        });
        found.await.cloned()
    }

    /// Counts that something of others is judged for an account.
    pub fn may(&self, account: &Arc<str>, now: Time) -> Answer<()> {
        self.made.take(Arc::clone(account), now).map_err(|wait| too_often(wait, format!("at most {A_MINUTE} judgments of a copy a minute; wait a little")))
    }

    pub fn forget(&self, account: &str) {
        self.known.lock().unwrap_or_else(PoisonError::into_inner).retain(|(whose, ..), _| **whose != *account);
    }

    fn cell(&self, key: Key) -> Answered {
        let mut known = self.known.lock().unwrap_or_else(PoisonError::into_inner);
        let cell = known.shift_remove(&key).unwrap_or_default();
        known.insert(key, Arc::clone(&cell));
        if known.len() > KEPT {
            known.shift_remove_index(0);
        }
        cell
    }
}

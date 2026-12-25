//! The files that go along with what people are told. They have a round of their own, in which one goes at a time, so that a
//! large one never holds up anybody's texts and there is one in memory at most.

use std::collections::HashMap;
use std::sync::{Arc, PoisonError};
use std::time::Duration;

use tilee_kit::{Answer, Everyone};
use tilee_storage::Result;

use super::outbox::Going;
use super::{FILES, Telegram};
use crate::files::{FileRef, GivenFile};

/// Of how many accounts it is known when their last file went.
const ACCOUNTS: usize = 10_000;

/// When each account's last file went, by its number since the hub started.
#[derive(Default)]
pub struct Served {
    of: HashMap<Arc<str>, u64>,
    last: u64,
}

impl Served {
    fn when(&self, account: &str) -> u64 {
        self.of.get(account).copied().unwrap_or_default()
    }

    fn is_now(&mut self, account: &Arc<str>) {
        if self.of.len() >= ACCOUNTS {
            self.of.clear();
        }
        self.last += 1;
        self.of.insert(Arc::clone(account), self.last);
    }
}

impl Telegram {
    /// Begins once there is somebody who has the files. Until then they wait.
    pub(crate) fn begin_files(self: &Arc<Self>) {
        let (begins, finds, gives) = (Arc::clone(self), Arc::clone(self), Arc::clone(self));
        self.at_first(move |everyone| begins.drop_unknown(everyone, true));
        let next = move |places| {
            let this = Arc::clone(&finds);
            finds.shared.kit.change_all(move |everyone| Ok(this.due_files(everyone, places)?))
        };
        self.shared.kit.work.queue(FILES, Duration::from_secs(5), 1, next, move |going| Arc::clone(&gives).go(going)).soon();
    }

    /// Finds the file that goes next: the oldest of the account whose last one went longest ago.
    fn due_files(&self, everyone: &Everyone<'_>, places: usize) -> Result<Vec<Going>> {
        self.drop_late(everyone, true)?;
        let mut due = everyone.db().prepare_cached(
            "SELECT * FROM telegram_outbox WHERE id IN (
               SELECT MIN(id) FROM telegram_outbox AS file WHERE file IS NOT NULL AND sending = 0 AND due_at <= ?
                 AND NOT EXISTS (SELECT 1 FROM telegram_outbox AS text WHERE text.id = file.follows) GROUP BY user_id
             ) ORDER BY id",
        )?;
        let mut due = due.query_map([everyone.now().0], Going::read)?.collect::<rusqlite::Result<Vec<_>>>()?;
        let mut served = self.served.lock().unwrap_or_else(PoisonError::into_inner);
        due.sort_by_key(|going| served.when(&going.account));
        let going = self.take_on(everyone, due, places)?;
        for one in &going {
            served.is_now(&one.account);
        }
        Ok(going)
    }

    pub(super) async fn read_file(&self, account: &Arc<str>, file: &FileRef) -> Answer<Option<GivenFile>> {
        match self.shared.files.get() {
            Some(files) => (files.read)(Arc::clone(account), file.clone()).await,
            None => Ok(None),
        }
    }
}

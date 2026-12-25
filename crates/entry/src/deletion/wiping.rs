//! What is deleted is still in a file's bytes for a while: SQLite keeps the earlier pages in a log beside the file, and what
//! was freed long ago may never have been overwritten. So after a deletion the logs are emptied, and the files of others that
//! named the account are written anew. Somebody else who reads a file holds that up, and is not waited for: it is tried
//! again in a moment, and at last with the next account that is deleted.

use std::collections::BTreeSet;
use std::mem;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tilee_kit::{Answer, Kit};
use tilee_mail::Post;
use tilee_rules::email::EmailAddress;
use tilee_storage::{Forgotten, Scrubbed};
use tokio::time::sleep;

const AGAIN: Duration = Duration::from_secs(5);
/// How often it is tried again, for about ten minutes.
const TRIES: u32 = 120;

pub struct Wiping {
    kit: Arc<Kit>,
    post: Post,
    left: Mutex<Left>,
}

/// What is still to be done.
#[derive(Default)]
struct Left {
    /// The log of what is between the accounts.
    log: bool,
    /// Which is emptied once no mail waits for one of these any more: it names the account.
    addresses: Vec<EmailAddress>,
    /// The accounts whose file is to be written anew.
    files: BTreeSet<String>,
    tries: u32,
    goes_on: bool,
}

impl Wiping {
    pub fn new(kit: &Arc<Kit>, post: &Post) -> Arc<Self> {
        Arc::new(Self { kit: Arc::clone(kit), post: post.clone(), left: Mutex::default() })
    }

    fn left(&self) -> MutexGuard<'_, Left> {
        self.left.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The name of a deleted account was taken out of these files.
    pub fn files(self: &Arc<Self>, Forgotten { held, large, .. }: Forgotten) {
        for file in large {
            self.is_large(&file.account, file.bytes);
        }
        if !held.is_empty() {
            self.wipes(|left| left.files.extend(held));
        }
    }

    /// An account was deleted, whose person had this address.
    pub fn log(self: &Arc<Self>, address: Option<EmailAddress>) {
        self.wipes(|left| {
            left.log = true;
            left.addresses.extend(address);
        });
    }

    fn wipes(self: &Arc<Self>, what: impl FnOnce(&mut Left)) {
        let mut left = self.left();
        what(&mut left);
        left.tries = 0;
        if !mem::replace(&mut left.goes_on, true) {
            self.kit.work.stay(Arc::clone(self).goes_on());
        }
    }

    async fn goes_on(self: Arc<Self>) {
        let again = self.kit.tuning.wait("deletion-checkpoint", AGAIN);
        while self.tries().await {
            sleep(again).await;
        }
    }

    /// Whether something is left that is to be tried again.
    async fn tries(&self) -> bool {
        let _going = self.kit.work.going();
        let files = self.left().files.clone();
        for account in files {
            match self.kit.scrub(&account).await {
                Ok(Scrubbed::Busy) => continue,
                Ok(Scrubbed::Done) => {}
                Ok(Scrubbed::Large(bytes)) => self.is_large(&account, bytes),
                Err(error) => self.kit.log.warn("account.scrub-failed", &[("account", &format_args!("@{account}")), ("error", &error)]),
            }
            self.left().files.remove(&account);
        }
        if self.left().log {
            match self.empties_log().await {
                Ok(true) => self.kit.log.info("account.checkpoint", &[("so", &"the database log is written back and emptied")]),
                Ok(false) => {}
                Err(error) => self.kit.log.warn("account.checkpoint-failed", &[("error", &error)]),
            }
        }
        let mut left = self.left();
        let (log, files) = (left.log, left.files.len());
        left.goes_on = (log || files > 0) && left.tries < TRIES;
        left.tries += 1;
        if !left.goes_on {
            // What was held all the time is tried again when the next account is deleted.
            if log {
                self.kit.log.warn("account.checkpoint-held", &[("so", &"a reader or a waiting mail held the database log back; the next deletion asks again")]);
            }
            if files > 0 {
                self.kit.log.warn("account.scrub-held", &[("files", &files), ("so", &"another connection held them back; the next deletion asks again")]);
            }
        }
        left.goes_on
    }

    async fn empties_log(&self) -> Answer<bool> {
        // An account that is deleted meanwhile is for the next try.
        let addresses = {
            let mut left = self.left();
            left.log = false;
            mem::take(&mut left.addresses)
        };
        let (post, whose) = (self.post.clone(), addresses.clone());
        let look = self.kit.look_at_all(move |everyone| {
            for address in &whose {
                if post.has_for(everyone, address)? {
                    return Ok(false);
                }
            }
            Ok(everyone.empty_log()?)
        });
        let is_empty = look.await;
        if !matches!(is_empty, Ok(true)) {
            let mut left = self.left();
            left.log = true;
            left.addresses.extend(addresses);
        }
        is_empty
    }

    fn is_large(&self, account: &str, bytes: u64) {
        let size = bytes as f64 / 1024.0 / 1024.0;
        let so = format!("data.sqlite is {size:.1} MB, too large to be written anew; its log is emptied, and what it freed long ago may remain");
        self.kit.log.warn("account.scrub-large", &[("account", &format_args!("@{account}")), ("so", &so)]);
    }
}

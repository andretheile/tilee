//! What is deleted is still in a file's bytes for a while: SQLite keeps the earlier pages in a log beside the file, and what
//! was freed long ago may never have been overwritten. So after a deletion the logs are emptied, and the files of others that
//! named the account are written anew. Somebody else who reads a file holds that up, and is not waited for: it is tried
//! again in a moment, and at last with the next account that is deleted.

use std::collections::BTreeSet;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tilee_kit::Kit;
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

/// What is still to be done. Whatever is done now is taken out of it, as another deletion may ask for the same meanwhile.
#[derive(Default)]
struct Left {
    /// That the log of what is between the accounts is emptied, once no mail waits for one of these any more: it names the
    /// account.
    log: Option<Vec<EmailAddress>>,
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
        self.wipes(|left| left.log.get_or_insert_default().extend(address));
    }

    fn wipes(self: &Arc<Self>, what: impl FnOnce(&mut Left)) {
        let mut left = self.left();
        what(&mut left);
        left.tries = 0;
        if !std::mem::replace(&mut left.goes_on, true) {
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
        let files = std::mem::take(&mut self.left().files);
        for account in files {
            match self.kit.scrub(&account).await {
                Ok(Scrubbed::Busy) => _ = self.left().files.insert(account),
                Ok(Scrubbed::Done) => {}
                Ok(Scrubbed::Large(bytes)) => self.is_large(&account, bytes),
                Err(error) => self.kit.log.warn("account.scrub-failed", &[("account", &format_args!("@{account}")), ("error", &error)]),
            }
        }
        while self.empties_log().await {}
        let mut left = self.left();
        let (log, files) = (left.log.is_some(), left.files.len());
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

    /// Whether another deletion asked for it meanwhile, which may not be done with it.
    async fn empties_log(&self) -> bool {
        let Some(addresses) = self.left().log.take() else { return false };
        let (post, of) = (self.post.clone(), addresses.clone());
        let empty = self.kit.look_at_all(move |everyone| {
            for address in &of {
                if post.has_for(everyone, address)? {
                    return Ok(false);
                }
            }
            Ok(everyone.empty_log()?)
        });
        let is_empty = empty.await;
        let mut left = self.left();
        match is_empty {
            Ok(true) if left.log.is_some() => return true,
            Ok(true) => self.kit.log.info("account.checkpoint", &[("so", &"the database log is written back and emptied")]),
            Ok(false) => left.log.get_or_insert_default().extend(addresses),
            Err(error) => {
                left.log.get_or_insert_default().extend(addresses);
                self.kit.log.warn("account.checkpoint-failed", &[("error", &error)]);
            }
        }
        false
    }

    fn is_large(&self, account: &str, bytes: u64) {
        let size = bytes as f64 / 1024.0 / 1024.0;
        let so = format!("data.sqlite is {size:.1} MB, too large to be written anew; its log is emptied, and what it freed long ago may remain");
        self.kit.log.warn("account.scrub-large", &[("account", &format_args!("@{account}")), ("so", &so)]);
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::mpsc::channel;

    use tilee_kit::settings::Env;
    use tilee_kit::{Clock, Log, Tuning};
    use tilee_net::{Net, Parts};
    use tokio::task::yield_now;

    use super::*;

    #[tokio::test]
    async fn what_is_asked_for_while_the_log_is_emptied_is_done_after_that() {
        let folder = tempfile::tempdir().unwrap();
        std::fs::write(folder.path().join("secret"), "07".repeat(32)).unwrap();
        let env: Env = [("MODE", "server"), ("DATA_DIR", folder.path().to_str().unwrap()), ("PUBLIC_ORIGIN", "https://tilee.example")].into_iter().collect();
        let tuning = Tuning::trial(HashMap::new(), [("deletion-checkpoint".to_owned(), Duration::ZERO)].into(), HashMap::new());
        let lines = Arc::new(Mutex::new(Vec::new()));
        let log = Arc::clone(&lines);
        let kit = Kit::open(&env, tuning, Clock::new(), Log::new(Box::new(move |line| log.lock().unwrap().push(line)))).unwrap();
        let post = Post::open(&kit, &env, &Net::new(Parts::default()).unwrap()).unwrap();
        let wiping = Wiping::new(&kit, &post);
        let does = |sql: &'static str| kit.change_all(move |everyone| Ok(everyone.db().execute_batch(sql)?));
        let said = async || {
            while wiping.left().goes_on {
                yield_now().await;
            }
            let said: Vec<_> = std::mem::take(&mut *lines.lock().unwrap());
            said.into_iter().filter_map(|line: String| Some(line.split_once("account.")?.1.split(' ').next()?.to_owned())).collect::<Vec<_>>()
        };

        does("INSERT INTO mail_waiting (kind, code, recipient, ref, subject, body, queued_at, tries, delivering) VALUES ('x', 0, 'Anna@example.org', '', '', '', 0, 0, 0)")
            .await
            .unwrap();
        // The first one is under way until this is dropped.
        let (goes_on, stopped) = channel::<()>();
        drop(kit.look_at_all(move |_| Ok(stopped.recv().is_err())));
        wiping.log(None);
        while wiping.left().log.is_some() {
            yield_now().await;
        }
        wiping.log(EmailAddress::read("anna@example.org"));
        drop(goes_on);
        assert_eq!(said().await, ["checkpoint-held"], "it waits for her mail");
        does("DELETE FROM mail_waiting").await.unwrap();
        wiping.log(None);
        assert_eq!(said().await, ["checkpoint"]);
    }
}

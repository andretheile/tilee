//! The store: every account's file behind questions, and the passes over all of them.
//!
//! Everything about one account is a question to its file ([`Question`](crate::question::Question)), answered
//! on a thread that has the file to itself. What is asked of one account takes effect in the order it was
//! asked, and a question is answered in one step that no other one sees half of. That is all the order there
//! is: there is none between two accounts.
//!
//! What may take long on one account's file never holds the hub, only the accounts that share its thread.

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;

use serde::{Deserialize, Serialize};
use tilee_clock::{Clock, Time};

use crate::chat::Underway;
use crate::error::{Error, Result};
use crate::file::Scrubbed;
use crate::pending::Pending;
use crate::question::{Account, Answer, Own};
use crate::records::Record;
use crate::shards::{self, Shards};
use crate::worker::{Reply, Watch};

/// How much is kept, and for how long: what the hub's TypeScript says of it to people too, and so gives.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Options {
    /// An account's contents take at most this many bytes.
    pub data_limit: i64,
    /// Earlier contents of one tile, and for how many days they are kept.
    pub earlier_per_tile: i64,
    pub earlier_days: i64,
    /// For how many days a proposal is kept.
    pub proposed_days: i64,
    /// Messages of one conversation, and as many runs.
    pub messages_per_conversation: i64,
    #[serde(default)]
    pub budgets: Budgets,
}

impl Options {
    /// What a server keeps, of which its operator says how many bytes an account's contents may take.
    #[must_use]
    pub fn with(data_limit: u64) -> Self {
        let data_limit = i64::try_from(data_limit).unwrap_or(i64::MAX);
        Self { data_limit, earlier_per_tile: 20, earlier_days: 30, proposed_days: 14, messages_per_conversation: 500, budgets: Budgets::default() }
    }
}

/// The limits nobody is told of, in bytes where nothing else is said. What is over one goes, the oldest
/// first, and never makes a write fail.
#[derive(Clone, Debug, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Budgets {
    /// An account's earlier contents.
    pub earlier: i64,
    /// What is proposed to an account; how many may wait for one tile, and rows in all, answered ones
    /// included.
    pub proposed: i64,
    pub proposed_per_tile: i64,
    pub proposed_rows: i64,
    /// An account's kept answers; how many of one query for the owner, and as many for visitors.
    pub answers: i64,
    pub answers_per_query: i64,
    /// Files that are open, if the machine lets the program have so many: each takes three descriptors and about 300 KB.
    pub open_files: usize,
}

const MB: i64 = 1024 * 1024;

impl Default for Budgets {
    fn default() -> Self {
        Self { earlier: 16 * MB, proposed: 8 * MB, proposed_per_tile: 3, proposed_rows: 200, answers: 16 * MB, answers_per_query: 10, open_files: 1000 }
    }
}

/// At most this many threads have files.
const THREADS: usize = 4;

/// A question to one account.
#[derive(Debug)]
pub struct Asked {
    pub account: String,
    /// Whether the account is there. One that is deleted gets no file: what is read is empty, and what is
    /// written goes nowhere.
    pub stands: bool,
    pub now: Time,
    /// The question as JSON.
    pub question: String,
    /// The contents it is about, where it has any.
    pub contents: Option<String>,
}

/// What a pass over every account's file did.
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Swept {
    /// How many earlier and proposed contents were deleted, as they were kept long enough.
    pub gone: usize,
    /// The accounts that show a note to somebody.
    pub showing: Vec<String>,
}

/// The runs of an account that wait or go.
#[derive(Debug, Serialize)]
pub struct AccountRuns {
    pub account: String,
    pub runs: Vec<Underway>,
}

/// A record that is to be looked at: whose it is, its id, and since when or from when on.
#[derive(Debug, PartialEq, Serialize)]
pub struct DueRecord {
    pub account: String,
    pub id: String,
    pub at: Time,
}

/// A person whose account is deleted: rows name them by their id, and the address of a tile of theirs has
/// their handle.
#[derive(Clone, Debug)]
pub struct Person {
    pub id: String,
    pub handle: String,
}

/// What became of a deleted person's name in other accounts' files.
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Forgotten {
    /// How many rows named them, or were for a tile of theirs.
    pub changed: usize,
    /// The accounts whose file has to be written anew later, as another process held it.
    pub held: Vec<String>,
    /// Those whose file is too large for that: only its log was emptied.
    pub large: Vec<LargeFile>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct LargeFile {
    pub account: String,
    pub bytes: u64,
}

/// What every account has.
pub struct Store {
    users: PathBuf,
    shards: Arc<Shards>,
    /// Every file was read once, so that the shards know what is due in each.
    all_read: Arc<AtomicBool>,
    clock: Clock,
}

impl Store {
    /// The store of a data folder. Its files are opened when they are asked for.
    pub fn new(data_dir: impl Into<PathBuf>, options: &Options, clock: Clock) -> Self {
        let users = data_dir.into().join("users");
        let threads = thread::available_parallelism().map_or(1, usize::from).min(THREADS);
        Self { shards: Arc::new(Shards::start(threads, &users, options)), users, all_read: Arc::default(), clock }
    }

    /// Has `watch` hear how long each question waited and took, of whatever account.
    pub fn watched(&self, watch: &Watch) {
        self.shards.watched(watch);
    }

    /// Has `work` look at what an account has, after all that was asked of it before.
    pub fn look<T, E>(&self, account: &str, work: impl FnOnce(&Account<'_>) -> std::result::Result<T, E> + Send + 'static) -> Pending<T, E>
    where
        T: Send + 'static,
        E: From<Error> + Send + 'static,
    {
        let (id, clock) = (account.to_owned(), self.clock.clone());
        Pending::of(|done| {
            let reply = Reply::new(done);
            self.shards.of(account, move |shard| reply.with(shard.look(&id, clock.now(), work)));
        })
    }

    /// Has `work` change what an account has, after all that was asked of it before: all of it, or nothing when it
    /// fails.
    pub fn change<T, E>(&self, account: &str, work: impl FnOnce(&Own<'_>) -> std::result::Result<T, E> + Send + 'static) -> Pending<T, E>
    where
        T: Send + 'static,
        E: From<Error> + Send + 'static,
    {
        let (id, clock) = (account.to_owned(), self.clock.clone());
        Pending::of(|done| {
            let reply = Reply::new(done);
            self.shards.of(account, move |shard| reply.with(shard.change(&id, clock.now(), work)));
        })
    }

    /// Deletes the file of an account that is deleted. What is written of it after that goes nowhere.
    pub fn delete(&self, account: &str) -> Pending<()> {
        let id = account.to_owned();
        Pending::of(|done| {
            let reply = Reply::new(done);
            self.shards.of(account, move |shard| reply.with(shard.delete(&id)));
        })
    }

    /// Writes an account's file anew, so that nothing is left in it of what was deleted.
    pub fn scrub(&self, account: &str) -> Pending<Scrubbed> {
        let (id, now) = (account.to_owned(), self.clock.now());
        Pending::of(|done| {
            let reply = Reply::new(done);
            self.shards.of(account, move |shard| reply.with(shard.passing(&id, now, |account| account.file.scrub()).map(|scrubbed| scrubbed.unwrap_or(Scrubbed::Done))));
        })
    }

    /// The records of a kind, of all accounts, that are to be looked at by now, the one that waits longest first.
    pub fn due_now<R: Record>(&self) -> Pending<Vec<DueRecord>> {
        self.due_by::<R>(self.clock.now())
    }

    /// Those that are to be looked at by `until`, which may be later than now.
    pub fn due_by<R: Record>(&self, until: Time) -> Pending<Vec<DueRecord>> {
        Pending::of(|done| self.due(R::KIND.to_owned(), until, self.clock.now(), done))
    }

    /// The runs that wait or go now, of every account that has any.
    pub fn underway_now(&self) -> Pending<Vec<AccountRuns>> {
        Pending::of(|done| self.underway(self.clock.now(), done))
    }

    /// Asks one account; `done` gets the answer, on a thread of the store.
    pub fn ask(&self, asked: Asked, done: impl FnOnce(Result<Answer>) + Send + 'static) {
        let reply = Reply::new(done);
        self.shards.of(&asked.account.clone(), move |shard| reply.with(shard.ask(asked)));
    }

    /// Goes over the files of all accounts, also of those nobody writes to any more, and deletes what was
    /// kept for long enough. A file that cannot be read holds up no other.
    pub fn sweep(&self, now: Time, done: impl FnOnce(Result<Swept>) + Send + 'static) {
        self.walk(BTreeSet::new(), true, done, move |shards, account, swept: &mut Swept| {
            match shards.passing(account, now, |account| Ok((account.drop_old()?, account.shows_any()?))) {
                Err(Error::Closed) => return Err(Error::Closed),
                Err(_) | Ok(None) => {}
                Ok(Some((gone, shows))) => {
                    swept.gone += gone;
                    swept.showing.extend(shows.then(|| account.to_owned()));
                }
            }
            Ok(())
        });
    }

    /// The runs that wait or go, of every account that has any.
    pub fn underway(&self, now: Time, done: impl FnOnce(Result<Vec<AccountRuns>>) + Send + 'static) {
        self.of_all(now, done, move |shards| {
            let mut found = Vec::new();
            for account in shards.running()? {
                match shards.passing(&account, now, |account| account.underway()) {
                    Err(Error::Closed) => return Err(Error::Closed),
                    Ok(Some(runs)) if !runs.is_empty() => found.push(AccountRuns { account, runs }),
                    _ => {}
                }
            }
            found.sort_by(|a, b| a.account.cmp(&b.account));
            Ok(found)
        });
    }

    /// The records of one kind, of all accounts, that are to be looked at by `until`; the one that waits longest is
    /// the first.
    pub fn due(&self, kind: String, until: Time, now: Time, done: impl FnOnce(Result<Vec<DueRecord>>) + Send + 'static) {
        self.of_all(now, done, move |shards| {
            let mut due: Vec<_> = shards.due(&kind, until)?.into_iter().map(|(account, due)| DueRecord { account, id: due.id, at: due.at }).collect();
            due.sort_by(|a, b| (a.at, &a.account, &a.id).cmp(&(b.at, &b.account, &b.id)));
            Ok(due)
        });
    }

    /// Has `find` say what the threads know of all accounts. They know it from the files they read, so the first time
    /// this goes over all of them, unless another pass did. A file that cannot be read holds up no other.
    fn of_all<T: 'static>(&self, now: Time, done: impl FnOnce(Result<T>) + Send + 'static, find: impl FnOnce(&Shards) -> Result<T> + Send + 'static) {
        let shards = Arc::clone(&self.shards);
        self.walk(
            BTreeSet::new(),
            !self.all_read.load(Ordering::Relaxed),
            move |read: Result<()>| done(read.and_then(|()| find(&shards))),
            move |shards, account, ()| match shards.passing(account, now, |_| Ok(())) {
                Err(Error::Closed) => Err(Error::Closed),
                _ => Ok(()),
            },
        );
    }

    /// Takes the name of `person` out of the files of `accounts`, and with
    /// `everywhere` of all others, and scrubs those it stood in. Ends with the first error, so that the
    /// deletion is tried again.
    pub fn forget_person(&self, person: Person, accounts: Vec<String>, everywhere: bool, now: Time, done: impl FnOnce(Result<Forgotten>) + Send + 'static) {
        self.walk(accounts.into_iter().collect(), everywhere, done, move |shards, account, forgotten: &mut Forgotten| {
            if account == person.id {
                return Ok(());
            }
            let person = person.clone();
            let found = shards.passing(account, now, move |account| match account.forget_person(&person)? {
                0 => Ok((0, Scrubbed::Done)),
                changed => Ok((changed, account.file.scrub()?)),
            })?;
            let Some((changed, scrubbed)) = found else { return Ok(()) };
            forgotten.changed += changed;
            match scrubbed {
                Scrubbed::Done => {}
                Scrubbed::Busy => forgotten.held.push(account.to_owned()),
                Scrubbed::Large(bytes) => forgotten.large.push(LargeFile { account: account.to_owned(), bytes }),
            }
            Ok(())
        });
    }

    /// Does `step` with one account after the other, on a thread of its own, so that what others ask is
    /// answered in between.
    fn walk<T: Default + Send + 'static>(
        &self,
        first: BTreeSet<String>,
        everywhere: bool,
        done: impl FnOnce(Result<T>) + Send + 'static,
        mut step: impl FnMut(&Shards, &str, &mut T) -> Result<()> + Send + 'static,
    ) {
        let (users, shards, all_read, reply) = (self.users.clone(), Arc::clone(&self.shards), Arc::clone(&self.all_read), Reply::new(done));
        thread::spawn(move || {
            let walk = || {
                let mut found = T::default();
                let accounts = if everywhere { shards::accounts(&users, first)? } else { first };
                for account in accounts {
                    step(&shards, &account, &mut found)?;
                }
                all_read.fetch_or(everywhere, Ordering::Relaxed);
                Ok(found)
            };
            reply.with(walk());
        });
    }

    /// Answers what was asked before, then closes every file. What is asked after that has an error for an
    /// answer, and so has a pass that is on its way.
    pub fn close(&self, done: impl FnOnce(Result<()>) + Send + 'static) {
        let (shards, reply) = (Arc::clone(&self.shards), Reply::new(done));
        shards.end();
        thread::spawn(move || {
            shards.ended();
            reply.with(Ok(()));
        });
    }
}

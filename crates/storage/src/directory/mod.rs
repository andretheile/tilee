//! What is between the accounts: who there is, who is signed in, and who shares what with whom. It is one file,
//! `hub.sqlite`, as much of it changes for several accounts at once.

mod pages;
mod people;
mod sharing;
mod sign_in;
mod tables;

use std::fs;
use std::path::Path;

use rusqlite::{Connection, Params, Transaction, TransactionBehavior};
use serde::Deserialize;

use crate::error::Result;
use crate::time::Time;
use crate::worker::{Reply, Worker};

pub use people::{Kind, Profile, WorkspaceMode};
pub use sharing::{Access, Admission, Visitor, Way};
pub use sign_in::{Acts, SignedIn, TokenOf};
pub use tables::Tables;

/// What can be asked of what is between the accounts, as JSON: `{"signIn":{"signedIn":{"session":"5f…"}}}`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Question {
    SignIn(sign_in::Question),
    Sharing(sharing::Question),
    Pages(pages::Question),
}

/// What the administrator of the server chose that an answer depends on.
#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    /// People may have public pages.
    pub pages: bool,
}

/// The file, with a thread of its own that answers what is asked one after the other. The file may be open
/// elsewhere too, also in this process.
pub struct Directory {
    worker: Worker<Connection>,
    settings: Settings,
}

/// What an answer takes from other tables again and again, as views of this connection alone.
const VIEWS: &str = "
-- The accounts that are served: neither suspended nor being deleted, nor a page account of which no manager is
-- served, so that a suspended person's page accounts do not stay public.
CREATE TEMP VIEW standing AS
  SELECT * FROM users u
  WHERE u.suspended_at IS NULL AND NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id)
    AND (u.kind <> 'page' OR EXISTS (
      SELECT 1 FROM page_managers m JOIN users p ON p.id = m.manager_id
      WHERE m.account_id = u.id AND p.suspended_at IS NULL AND NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = p.id)
    ));

-- Those of them whose page is on. An address that belongs to the server itself is nobody's page.
CREATE TEMP VIEW shown_pages AS
  SELECT u.* FROM pages p JOIN standing u ON u.id = p.user_id
  WHERE p.enabled = 1 AND length(u.handle) >= 3 AND NOT EXISTS (SELECT 1 FROM temp.reserved r WHERE r.handle = u.handle);
";

/// Opens the file of this data folder for [`Everyone`]. One that is not there is made, and an older one is brought
/// to this version.
pub fn open(data_dir: &Path) -> Result<Connection> {
    fs::create_dir_all(data_dir)?;
    let file = data_dir.join("hub.sqlite");
    Tables::HUB.bring(&file)?;
    let db = Connection::open(file)?;
    // What is deleted is overwritten in its page, such as a mail that waited.
    db.execute_batch("PRAGMA foreign_keys = ON; PRAGMA secure_delete = FAST;")?;
    people::reserve(&db)?;
    db.execute_batch(VIEWS)?;
    db.set_prepared_statement_cache_capacity(256);
    Ok(db)
}

impl Directory {
    /// Opens the file of this data folder ([`open`]).
    pub fn open(data_dir: &Path, settings: Settings) -> Result<Self> {
        Ok(Self { worker: Worker::start(open(data_dir)?, |_| ()), settings })
    }

    /// Has `work` find or change something, after all that was asked before. `done` is called with the answer on
    /// the directory's thread, in the order of the answers.
    pub fn with<T: 'static>(&self, now: Time, work: impl FnOnce(&Everyone<'_>) -> Result<T> + Send + 'static, done: impl FnOnce(Result<T>) + Send + 'static) {
        let reply = Reply::new(done);
        let settings = self.settings;
        self.worker.give(move |db| reply.with(work(&Everyone::at(db, now, settings))));
    }

    /// Asks in JSON, and is answered in JSON.
    pub fn ask(&self, now: Time, question: String, done: impl FnOnce(Result<String>) + Send + 'static) {
        self.with(now, move |everyone| everyone.answer(&question), done);
    }

    /// Answers what was asked before, then closes the file. What is asked after that has [`crate::Error::Closed`] for an
    /// answer.
    pub fn close(&self) {
        self.worker.end();
        self.worker.ended();
    }
}

/// All accounts at the moment of a question.
pub struct Everyone<'a> {
    db: &'a Connection,
    now: Time,
    settings: Settings,
}

impl<'a> Everyone<'a> {
    /// As this connection ([`open`]) sees them, within its transaction if it is in one.
    #[must_use]
    pub fn at(db: &'a Connection, now: Time, settings: Settings) -> Self {
        Self { db, now, settings }
    }

    /// Answers in JSON what is asked in JSON.
    pub fn answer(&self, question: &str) -> Result<String> {
        match serde_json::from_str(question)? {
            Question::SignIn(question) => self.answer_sign_in(question),
            Question::Sharing(question) => self.answer_sharing(question),
            Question::Pages(question) => self.answer_pages(question),
        }
    }

    /// Makes a change of several steps, of which nothing stays when one fails. It begins as a writer, so that
    /// nothing that another connection writes comes between what it reads and what it writes. Within a transaction
    /// that is going on it is a part of that.
    fn change<T>(&self, steps: impl FnOnce() -> Result<T>) -> Result<T> {
        if !self.db.is_autocommit() {
            return steps();
        }
        let change = Transaction::new_unchecked(self.db, TransactionBehavior::Immediate)?;
        let made = steps()?;
        change.commit()?;
        Ok(made)
    }

    /// The first column, a text, of each row.
    fn column(&self, sql: &str, values: impl Params) -> Result<Vec<String>> {
        let mut found = self.db.prepare_cached(sql)?;
        let found = found.query_map(values, |row| row.get(0))?;
        Ok(found.collect::<rusqlite::Result<_>>()?)
    }

    fn is_there(&self, account: &str) -> Result<bool> {
        Ok(self.db.prepare_cached("SELECT 1 FROM users WHERE id = ?")?.exists([account])?)
    }
}

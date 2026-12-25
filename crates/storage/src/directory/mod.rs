//! The accounts and what is between them: who there is, who is signed in, and who shares what with whom. It is one file,
//! `hub.sqlite`, as much of it changes for several accounts at once.

mod accounts;
pub mod deleting;
mod handles;
pub mod joining;
pub mod managers;
pub mod overview;
pub mod pages;
mod people;
mod refusal;
pub mod sharing;
mod sign_in;
mod tables;
mod ways_in;
mod workspaces;

use std::cell::RefCell;
use std::fs;
use std::path::Path;

use rusqlite::{Connection, Params, Transaction, TransactionBehavior, params};
use serde::Deserialize;
use tilee_clock::{Clock, Time};

use crate::error::{Error, Result};
use crate::file::empty_log;
use crate::pending::{After, Pending};
use crate::time::Text;
use crate::worker::{Reply, Watch, Worker};

pub use accounts::{Choices, Count, State};
pub use handles::{ListedWorkspace, RetiredKey};
pub use joining::NewAddress;
pub use overview::Listed;
pub use people::{Kind, Known, Named, Profile, WorkspaceMode};
pub use refusal::{Outcome, Refusal};
pub use sharing::{Access, Admission, Visitor, Way};
pub use sign_in::{Acts, SESSION, SignedIn, TokenOf};
pub use tables::Tables;
pub use ways_in::{Address, Identity, PasswordSet};
pub use workspaces::{Back, Moved, Moving, Places, Removal, WorkspaceRequest};

/// What can be asked of what is between the accounts, as JSON: `{"signIn":{"signedIn":{"session":"5f…"}}}`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Question {
    Accounts(accounts::Question),
    Handles(handles::Question),
    Joining(joining::Question),
    SignIn(sign_in::Question),
    WaysIn(ways_in::Question),
    PageAccounts(managers::Question),
    Workspaces(workspaces::Question),
    Sharing(sharing::Question),
    Pages(pages::Question),
    Deleting(deleting::Question),
    Overview(overview::Question),
    /// Two numbers, of which one is another once anything in the file is.
    Version,
    /// Deletes what is kept only for a time, once that is over: sessions, invitations, links for a new password and
    /// retired handles.
    ForgetEnded,
}

/// What an answer depends on that is not in the file.
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    /// People may have public pages on this server.
    pub pages: bool,
    /// Of the server's secret.
    #[serde(rename = "secret")]
    pub retired: RetiredKey,
}

/// The account of a hub without accounts.
pub const LOCAL: &str = "local";

/// Whether this can be an account's id: its lasting number, 15 digits of which the first is not 0, or [`LOCAL`].
#[must_use]
pub fn is_account(id: &str) -> bool {
    id == LOCAL || id.len() == 15 && !id.starts_with('0') && id.bytes().all(|byte| byte.is_ascii_digit())
}

/// The file, with a thread of its own that answers what is asked one after the other. The file may be open
/// elsewhere too, also in this process.
pub struct Directory {
    worker: Worker<Connection>,
    settings: Settings,
    clock: Clock,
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

-- The workspaces that the machines had when they last said so: running, stopped, or only what they kept.
CREATE TEMP VIEW listed_workspaces AS
  SELECT p.machine, p.reported_at, json_extract(w.value, '$.handle') AS handle
  FROM provisioners p, json_each(CASE WHEN json_valid(p.inventory) THEN p.inventory ELSE '{}' END, '$.workspaces') w;
";

/// Opens the file of this data folder for [`Everyone`]. One that is not there is made, and an older one is brought
/// to this version.
pub fn open(data_dir: &Path) -> Result<Connection> {
    fs::create_dir_all(data_dir)?;
    open_file(&data_dir.join("hub.sqlite"))
}

fn open_file(file: &Path) -> Result<Connection> {
    Tables::HUB.bring(file)?;
    let db = Connection::open(file)?;
    // What is deleted is overwritten in its page, such as a mail that waited.
    db.execute_batch("PRAGMA foreign_keys = ON; PRAGMA secure_delete = FAST;")?;
    handles::reserve(&db)?;
    db.execute_batch(VIEWS)?;
    db.set_prepared_statement_cache_capacity(256);
    Ok(db)
}

impl Directory {
    /// Opens the file of this data folder ([`open`]).
    pub fn open(data_dir: &Path, settings: Settings, clock: Clock) -> Result<Self> {
        Ok(Self { worker: Worker::start(open(data_dir)?, |_| ()), settings, clock })
    }

    /// The one of a hub without accounts, which a person runs on their own computer. It is the same, with one account in
    /// it, [`LOCAL`], so that nothing else has to know the two kinds of hub. It has a file of its own, as a data folder
    /// may have been a server's.
    pub fn alone(data_dir: &Path, clock: Clock) -> Result<Self> {
        fs::create_dir_all(data_dir)?;
        let db = open_file(&data_dir.join("local.sqlite"))?;
        db.execute("INSERT INTO users (id, handle, name, password, created_at) VALUES (?1, ?1, ?1, '', ?2) ON CONFLICT DO NOTHING", params![LOCAL, Text(clock.now())])?;
        Ok(Self { worker: Worker::start(db, |_| ()), settings: Settings { pages: false, retired: RetiredKey::of(&[]) }, clock })
    }

    /// Has `work` find something, after all that was asked before.
    pub fn look<T, E>(&self, work: impl FnOnce(&Everyone<'_>) -> std::result::Result<T, E> + Send + 'static) -> Pending<T, E>
    where
        T: Send + 'static,
        E: From<Error> + Send + 'static,
    {
        let (settings, clock) = (self.settings, self.clock.clone());
        Pending::of(move |done| {
            let reply = Reply::new(done);
            self.worker.give(move |db| reply.with(work(&Everyone::at(db, clock.now(), settings))));
        })
    }

    /// Has `work` change something, after all that was asked before: all of it, or nothing when it fails.
    pub fn change<T, E>(&self, work: impl FnOnce(&Everyone<'_>) -> std::result::Result<T, E> + Send + 'static) -> Pending<T, E>
    where
        T: Send + 'static,
        E: From<Error> + Send + 'static,
    {
        let (settings, clock) = (self.settings, self.clock.clone());
        Pending::of(move |done| {
            let reply = Reply::new(done);
            self.worker.give(move |db| {
                let everyone = Everyone::at(db, clock.now(), settings);
                let made = everyone.whole(|| work(&everyone));
                if made.is_ok() {
                    everyone.after.happen();
                }
                reply.with(made);
            });
        })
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

    /// Has `watch` hear how long each question waited and took.
    pub fn watched(&self, watch: Watch) {
        self.worker.watched(watch);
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
    /// The codes of the lines that the question wrote in the owner's log of shares.
    logged: RefCell<Vec<String>>,
    after: After,
}

impl<'a> Everyone<'a> {
    /// As this connection ([`open`]) sees them, within its transaction if it is in one.
    #[must_use]
    pub fn at(db: &'a Connection, now: Time, settings: Settings) -> Self {
        Self { db, now, settings, logged: RefCell::default(), after: After::default() }
    }

    /// The file, for a part that has tables of its own in it.
    #[must_use]
    pub fn db(&self) -> &Connection {
        self.db
    }

    #[must_use]
    pub fn now(&self) -> Time {
        self.now
    }

    /// Writes the file's log back and empties it, as it holds what was deleted: at once, or `false` while another process
    /// reads the file. Not within a change.
    pub fn empty_log(&self) -> Result<bool> {
        empty_log(self.db)
    }

    /// Another number once somebody else wrote into the file, such as an operator's command, which is a process of its own.
    pub fn others_changed(&self) -> Result<i64> {
        Ok(self.version()?.0)
    }

    /// Has something happen once what [`Directory::change`] does is kept, such as a mail that is sent or a page that is
    /// told, and not at all when it is not. It is done on the directory's thread, and so has to be quick.
    pub fn after(&self, what: impl FnOnce() + Send + 'static) {
        self.after.add(what);
    }

    /// Answers in JSON what is asked in JSON.
    pub fn answer(&self, question: &str) -> Result<String> {
        match serde_json::from_str(question)? {
            Question::Accounts(question) => self.answer_accounts(question),
            Question::Handles(question) => self.answer_handles(question),
            Question::Joining(question) => self.answer_joining(question),
            Question::SignIn(question) => self.answer_sign_in(question),
            Question::WaysIn(question) => self.answer_ways_in(question),
            Question::PageAccounts(question) => self.answer_managers(question),
            Question::Workspaces(question) => self.answer_workspaces(question),
            Question::Sharing(question) => self.answer_sharing(question),
            Question::Pages(question) => self.answer_pages(question),
            Question::Deleting(question) => self.answer_deleting(question),
            Question::Overview(question) => self.answer_overview(question),
            Question::Version => Ok(serde_json::to_string(&self.version()?)?),
            Question::ForgetEnded => Ok(serde_json::to_string(&self.forget_ended()?)?),
        }
    }

    /// What other connections changed counts the first of the two numbers up, and what this one did the second.
    fn version(&self) -> Result<(i64, i64)> {
        let mut version = self.db.prepare_cached("SELECT data_version, total_changes() FROM pragma_data_version")?;
        Ok(version.query_one([], |row| Ok((row.get(0)?, row.get(1)?)))?)
    }

    /// Deletes what is kept only for a time, once that is over: sessions, invitations, links for a new password, and the
    /// handles of deleted accounts.
    pub fn forget_ended(&self) -> Result<()> {
        self.forget_sessions()?;
        self.forget_invitations()?;
        self.forget_resets()?;
        self.forget_retired()
    }

    /// Makes a change of several steps, of which nothing stays when one fails. It begins as a writer, so that
    /// nothing that another connection writes comes between what it reads and what it writes. Within a transaction
    /// that is going on it is a part of that.
    pub fn change<T>(&self, steps: impl FnOnce() -> Result<T>) -> Result<T> {
        self.whole(steps)
    }

    /// The same, for steps that may fail for other reasons than the store's.
    fn whole<T, E: From<Error>>(&self, steps: impl FnOnce() -> std::result::Result<T, E>) -> std::result::Result<T, E> {
        if !self.db.is_autocommit() {
            return steps();
        }
        let change = Transaction::new_unchecked(self.db, TransactionBehavior::Immediate).map_err(Error::from)?;
        let made = steps()?;
        change.commit().map_err(Error::from)?;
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

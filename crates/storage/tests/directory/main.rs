//! What the directory says of the accounts, asked in a data folder of its own.

mod accounts;
mod deleting;
mod handles;
mod joining;
mod managers;
mod pages;
mod sharing;
mod sign_in;
mod ways_in;
mod workspaces;

use std::sync::mpsc;

use rusqlite::types::FromSql;
use rusqlite::{Connection, params};
use serde_json::Value;
use tempfile::TempDir;
use tilee_storage::{Clock, Directory, Error, Everyone, Result, RetiredKey, Settings, Time};

const NOW: Time = Time(1_798_099_200_000);
const MINUTE: i64 = 60_000;
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;

/// A moment this long after the tests' now.
fn later(ms: i64) -> Time {
    Time(NOW.0 + ms)
}

fn settings() -> Settings {
    Settings { pages: true, retired: RetiredKey::of(b"the server's secret") }
}

/// A server with some people. `db` is what another process does with the file.
pub struct Server {
    pub dir: TempDir,
    pub directory: Directory,
    pub clock: Clock,
    pub db: Connection,
}

impl Server {
    /// With the persons Anna (1) and Berta (2), and Anna's page account, the choir (3).
    pub fn with_people() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let clock = Clock::new();
        clock.set(Some(NOW));
        let directory = Directory::open(dir.path(), settings(), clock.clone()).unwrap();
        let db = Connection::open(dir.path().join("hub.sqlite")).unwrap();
        let server = Self { dir, directory, clock, db };
        for (id, handle, name, kind) in [("1", "anna", "Anna", "person"), ("2", "berta", "Berta", "person"), ("3", "choir", "The choir", "page")] {
            server.does(
                "INSERT INTO users (id, handle, name, password, created_at, kind, workspace_mode) VALUES (?, ?, ?, '', '2026-12-01T00:00:00.000Z', ?, 'hub')",
                &[id, handle, name, kind],
            );
        }
        server.manages("1", "3");
        server
    }

    pub fn does(&self, sql: &str, values: &[&str]) {
        self.db.execute(sql, rusqlite::params_from_iter(values)).unwrap();
    }

    /// The first column of the first row.
    pub fn finds<T: FromSql>(&self, sql: &str) -> T {
        self.db.query_one(sql, [], |row| row.get(0)).unwrap()
    }

    pub fn manages(&self, person: &str, page: &str) {
        self.does("INSERT INTO page_managers (account_id, manager_id, added_at) VALUES (?, ?, '2026-12-01T00:00:00.000Z')", &[page, person]);
    }

    pub fn suspend(&self, account: &str) {
        self.does("UPDATE users SET suspended_at = '2026-12-24T00:00:00.000Z' WHERE id = ?", &[account]);
    }

    /// The account is being deleted, and this was the last thing done.
    pub fn delete(&self, account: &str, step: &str) {
        self.does("DELETE FROM account_deletions WHERE user_id = ?", &[account]);
        let sql = "INSERT INTO account_deletions (user_id, handle, kind, workspace, by_whom, started_at, step, step_at) SELECT id, handle, kind, workspace_mode, 'person', '', ?, '' FROM users WHERE id = ?";
        self.does(sql, &[step, account]);
    }

    pub fn gives_token(&self, account: &str, token: &str, own: bool) {
        let sql = "INSERT INTO workspace_tokens (user_id, hash, created_at, own) VALUES (?1, ?2, '', ?3) ON CONFLICT DO UPDATE SET hash = ?2, own = ?3, first_used_at = NULL";
        self.db.execute(sql, params![account, token, own]).unwrap();
    }

    pub fn with<T: Send + 'static>(&self, now: Time, work: impl FnOnce(&Everyone<'_>) -> Result<T> + Send + 'static) -> Result<T> {
        let (done, answer) = mpsc::channel();
        self.directory.with(now, work, move |answer| done.send(answer).unwrap());
        answer.recv().unwrap()
    }

    /// Finds or changes something, in one step.
    pub fn now<T: Send + 'static>(&self, work: impl FnOnce(&Everyone<'_>) -> Result<T> + Send + 'static) -> T {
        self.directory.change(work).wait().unwrap()
    }

    /// The same at another moment.
    pub fn at<T: Send + 'static>(&self, now: Time, work: impl FnOnce(&Everyone<'_>) -> Result<T> + Send + 'static) -> T {
        self.clock.set(Some(now));
        let done = self.now(work);
        self.clock.set(Some(NOW));
        done
    }

    /// Deletes what is over by then.
    pub fn forgets_ended(&self, now: Time) {
        self.at(now, |everyone| everyone.forget_ended());
    }

    pub fn ask(&self, now: Time, question: &Value) -> Value {
        let (done, answer) = mpsc::channel();
        self.directory.ask(now, question.to_string(), move |answer| done.send(answer).unwrap());
        serde_json::from_str(&answer.recv().unwrap().unwrap()).unwrap()
    }
}

#[test]
fn a_change_is_all_or_nothing_and_what_was_left_for_after_it_comes_before_the_next_one() {
    let server = Server::with_people();
    let (told, heard) = mpsc::channel();
    let renames = |name: &'static str, fails: bool| {
        let told = told.clone();
        let renamed = server.directory.change(move |everyone| {
            everyone.after(move || told.send(name).unwrap());
            everyone.db().execute("UPDATE users SET name = ? WHERE id = '1'", [name])?;
            // A part that does several things is one of the change that goes on.
            everyone.change(|| if fails { Err(Error::Panicked) } else { Ok(()) })
        });
        renamed.wait().is_ok()
    };
    assert_eq!((renames("Annika", false), renames("Anton", true)), (true, false));
    assert_eq!(server.finds::<String>("SELECT name FROM users WHERE id = '1'"), "Annika");
    assert!(renames("Ann", false));
    assert_eq!(heard.try_iter().collect::<Vec<_>>(), ["Annika", "Ann"]);
}

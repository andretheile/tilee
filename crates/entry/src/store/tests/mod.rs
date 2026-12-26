//! Signing in and having an account, asked in a data folder of their own.

mod deleting;
mod handles;
mod joining;
mod managers;
mod ways_in;

use rusqlite::types::FromSql;
use rusqlite::{Connection, params};
use tempfile::TempDir;
use tilee_storage::{Acts, Choices, Clock, Directory, Everyone, Result, RetiredKey, Settings, State, Time};

use super::forget_ended;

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
struct Server {
    directory: Directory,
    clock: Clock,
    db: Connection,
    _dir: TempDir,
}

impl Server {
    /// With the persons Anna (1) and Berta (2), and Anna's page account, the choir (3).
    fn with_people() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let clock = Clock::new();
        clock.set(Some(NOW));
        let directory = Directory::open(dir.path(), settings(), clock.clone()).unwrap();
        let db = Connection::open(dir.path().join("hub.sqlite")).unwrap();
        let server = Self { directory, clock, db, _dir: dir };
        for (id, handle, name, kind) in [("1", "anna", "Anna", "person"), ("2", "berta", "Berta", "person"), ("3", "choir", "The choir", "page")] {
            server.does(
                "INSERT INTO users (id, handle, name, password, created_at, kind, workspace_mode) VALUES (?, ?, ?, '', '2026-12-01T00:00:00.000Z', ?, 'hub')",
                &[id, handle, name, kind],
            );
        }
        server.manages("1", "3");
        server
    }

    fn does(&self, sql: &str, values: &[&str]) {
        self.db.execute(sql, rusqlite::params_from_iter(values)).unwrap();
    }

    /// The first column of the first row.
    fn finds<T: FromSql>(&self, sql: &str) -> T {
        self.db.query_one(sql, [], |row| row.get(0)).unwrap()
    }

    fn manages(&self, person: &str, page: &str) {
        self.does("INSERT INTO page_managers (account_id, manager_id, added_at) VALUES (?, ?, '2026-12-01T00:00:00.000Z')", &[page, person]);
    }

    /// The account is being deleted, and this was the last thing done.
    fn delete(&self, account: &str, step: &str) {
        self.does("DELETE FROM account_deletions WHERE user_id = ?", &[account]);
        let sql = "INSERT INTO account_deletions (user_id, handle, kind, workspace, by_whom, started_at, step, step_at) SELECT id, handle, kind, workspace_mode, 'person', '', ?, '' FROM users WHERE id = ?";
        self.does(sql, &[step, account]);
    }

    fn gives_token(&self, account: &str, token: &str, own: bool) {
        let sql = "INSERT INTO workspace_tokens (user_id, hash, created_at, own) VALUES (?1, ?2, '', ?3) ON CONFLICT DO UPDATE SET hash = ?2, own = ?3, first_used_at = NULL";
        self.db.execute(sql, params![account, token, own]).unwrap();
    }

    /// Finds or changes something, in one step.
    fn now<T: Send + 'static>(&self, work: impl FnOnce(&Everyone<'_>) -> Result<T> + Send + 'static) -> T {
        self.directory.change(work).wait().unwrap()
    }

    /// The same at another moment.
    fn at<T: Send + 'static>(&self, now: Time, work: impl FnOnce(&Everyone<'_>) -> Result<T> + Send + 'static) -> T {
        self.clock.set(Some(now));
        let done = self.now(work);
        self.clock.set(Some(NOW));
        done
    }

    /// Deletes what is over by then.
    fn forgets_ended(&self, now: Time) {
        self.at(now, forget_ended);
    }

    fn state(&self, account: &'static str) -> State {
        self.now(|everyone| everyone.state(account))
    }

    fn choices(&self, account: &'static str) -> Option<Choices> {
        self.now(|everyone| everyone.choices(account))
    }

    fn start(&self, person: &'static str, session: &'static str) -> bool {
        self.now(move |everyone| everyone.start_session(person, session))
    }

    fn act_as(&self, session: &'static str, account: Option<&'static str>) -> bool {
        self.now(move |everyone| everyone.act_as(session, account))
    }

    /// The person and the account that a session acts for.
    fn acts(&self, now: Time, session: &'static str) -> Option<(String, String)> {
        self.at(now, move |everyone| everyone.acts(session)).map(|Acts { person, account }| (person, account))
    }
}

fn acting(person: &str, account: &str) -> Option<(String, String)> {
    Some((person.into(), account.into()))
}

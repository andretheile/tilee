//! A server with some people, and what it wrote to them and to its log.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::Connection;
use rusqlite::types::FromSql;
use serde_json::Value;
use tempfile::TempDir;
use tilee_entry::{Mail, Notice, Report, Server, Session};
use tilee_events::{Event, Events};
use tilee_kit::secrets::{ServerSecret, hash};
use tilee_log::Log;
use tilee_storage::{Clock, Directory, Everyone, Result, RetiredKey, Settings, Time};

/// 24 December 2026, 8:00:00.123.
pub const NOW: Time = Time(1_798_099_200_123);

pub struct World {
    pub server: Server,
    /// What another process does with the file.
    pub db: Connection,
    mails: Mails,
    log: Lines,
    _folder: TempDir,
}

type Lines = Arc<Mutex<Vec<String>>>;

/// Writes down who gets which mail. That is all there is to see of it before the step that it is in is kept.
#[derive(Clone, Default)]
struct Mails(Lines);

impl Mail for Mails {
    fn notify(&self, everyone: &Everyone<'_>, person: &str, notice: Notice) -> Result<()> {
        let (lines, line) = (self.0.clone(), format!("{person} {notice:?}"));
        everyone.after(move || lines.lock().unwrap().push(line));
        Ok(())
    }

    fn report(&self, everyone: &Everyone<'_>, report: Report) -> Result<()> {
        let lines = self.0.clone();
        everyone.after(move || lines.lock().unwrap().push(format!("{report:?}")));
        Ok(())
    }
}

impl World {
    /// With the persons Anna (1) and Berta (2), each signed in with a session of their name, and Anna's page account, the
    /// choir (3).
    pub fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let clock = Clock::new();
        clock.move_by(NOW.0 - clock.now().0);
        let directory = Directory::open(folder.path(), Settings { pages: true, retired: RetiredKey::of(b"a secret") }, clock.clone()).unwrap();
        let db = Connection::open(folder.path().join("hub.sqlite")).unwrap();
        db.execute_batch(
            "INSERT INTO users (id, handle, name, password, created_at, kind, workspace_mode) VALUES
               ('1', 'anna', 'Anna A.', '', '2026-12-01T00:00:00.000Z', 'person', 'hub'), ('2', 'berta', 'Berta', '', '2026-12-01T00:00:00.000Z', 'person', 'hub'),
               ('3', 'choir', 'The choir', '', '2026-12-01T00:00:00.000Z', 'page', 'hub');
             INSERT INTO page_managers (account_id, manager_id, added_at) VALUES ('3', '1', '2026-12-01T00:00:00.000Z');
             INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES
               ('anna', '1', '2026-12-24T07:00:00.000Z', '2026-12-24T07:00:00.000Z'), ('berta', '2', '2026-12-24T07:00:00.000Z', '2026-12-24T07:00:00.000Z');",
        )
        .unwrap();
        let events = Events::open(tilee_events::Options {
            file: &folder.path().join("events.sqlite"),
            clock: Box::new({
                let clock = clock.clone();
                move || clock.now().0
            }),
            count_for: 60_000,
        });
        let (mails, log) = (Mails::default(), Lines::default());
        let server = Server {
            name: "Tilee".into(),
            secret: Arc::new(ServerSecret::of(&[7; 32])),
            directory: Arc::new(directory),
            clock,
            mail: Arc::new(mails.clone()),
            events: Some(Arc::new(events.unwrap())),
            log: Log::new(Box::new({
                let log = log.clone();
                move |line| log.lock().unwrap().push(line)
            })),
        };
        Self { server, db, mails, log, _folder: folder }
    }

    pub fn does(&self, sql: &str) {
        self.db.execute_batch(sql).unwrap();
    }

    /// The first column of the first row.
    pub fn finds<T: FromSql>(&self, sql: &str) -> T {
        self.db.query_one(sql, [], |row| row.get(0)).unwrap()
    }

    pub fn later(&self, how_long: Duration) {
        self.server.clock.move_by(i64::try_from(how_long.as_millis()).unwrap());
    }

    /// Whom this session signs in, by the hash that is kept of it.
    pub fn is_in(&self, session: &Session) -> bool {
        let kept = hash(&session.secret);
        self.db.query_one("SELECT COUNT(*) FROM sessions WHERE hash = ? AND user_id = ?", [&kept, &session.person], |row| row.get::<_, u32>(0)).unwrap() == 1
    }

    /// The mails since this was asked last.
    pub fn mails(&self) -> Vec<String> {
        std::mem::take(&mut self.mails.0.lock().unwrap())
    }

    /// The lines of the log since this was asked last, from the name of the event on.
    pub fn log(&self) -> Vec<String> {
        let lines = std::mem::take(&mut *self.log.lock().unwrap());
        lines.into_iter().map(|line| line.split_whitespace().skip(2).collect::<Vec<_>>().join(" ")).collect()
    }

    /// All events of signing in: which one, of whom, and how.
    pub fn events(&self) -> Vec<String> {
        let events = self.server.events.as_ref().unwrap();
        events.keep(true).unwrap();
        let account = |name: &Value| ["1", "2", "3"].into_iter().find(|id| *name == events.account(id)).unwrap_or("nobody");
        let all = events.after(None).unwrap().events;
        let times = |count: Option<&Value>| count.map(|count| format!(", {count} times")).unwrap_or_default();
        let line = |event: &Event| format!("{} {} {}{}", event.kind, account(&event.fields["account"]), event.fields["how"].as_str().unwrap(), times(event.fields.get("count")));
        all.iter().map(line).collect()
    }
}

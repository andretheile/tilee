//! The way out for events: what happens on this server, for a monitoring program that its operator runs
//! beside it. docs/events.md is the list of events and how they are read.
//!
//! [`Events`] keeps them for a while and hands them out in order. An event says that something happened,
//! when, and to which account or server. No tile's content, no message, no name and no address can stand
//! in one, because there is no kind of field for it ([`kinds::Is`]), and an account stands in it under a
//! name that only this server can lead back to it.
//!
//! [`Events::tell`] only writes to memory, so it may be called from anywhere at any time.

pub mod kinds;

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, UNIX_EPOCH};

use aws_lc_rs::{hmac, rand};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rusqlite::Connection;
use serde::Serialize;
use serde_json::{Map, Value, json};

pub use kinds::{KINDS, Kind, NotOnTheList};

/// Milliseconds since 1970, as every clock of Tilee counts.
pub type Millis = i64;

const HOUR: Millis = 60 * 60_000;
/// How long an event is kept for whoever reads.
pub const KEPT_FOR: Millis = 7 * 24 * HOUR;
/// How many are kept at most.
pub const MOST_KEPT: u32 = 500_000;
/// How many one answer has at most.
pub const MOST_READ: usize = 1000;
/// How many wait in memory at most while they cannot be written down.
const MOST_WAITING: usize = 10_000;
/// How many different ones are counted at once. What comes on top is counted without its account and its server.
const MOST_COUNTED: usize = 1000;

const STEPS: &[&str] = &[r"
-- `id` only ever grows: microseconds since 1970, or one more than the last. So it does not begin anew
-- with a file from an older backup, and a reader goes on from where it was.
CREATE TABLE events (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  fields TEXT NOT NULL
) STRICT;
CREATE INDEX events_by_time ON events (at);

CREATE TABLE about (
  one INTEGER PRIMARY KEY CHECK (one = 1),
  -- What accounts are named with.
  key BLOB NOT NULL,
  -- The last event that was removed to make room.
  gone INTEGER NOT NULL DEFAULT 0
) STRICT;
"];

#[derive(Debug, thiserror::Error)]
#[error("events.sqlite: {0}")]
pub struct Error(#[from] tilee_sqlite::Error);

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        Self(error.into())
    }
}

pub struct Options<'a> {
    pub file: &'a Path,
    pub clock: Box<dyn Fn() -> Millis + Send + Sync>,
    /// How long what is counted is counted together; a minute, but for tests.
    pub count_for: Millis,
}

pub struct Events {
    clock: Box<dyn Fn() -> Millis + Send + Sync>,
    count_for: Millis,
    key: hmac::Key,
    /// Never held for longer than it takes to add an event.
    memory: Mutex<Memory>,
    file: Mutex<File>,
}

#[derive(Default)]
struct Memory {
    waiting: Vec<Happened>,
    counts: BTreeMap<(&'static str, String), Count>,
    lost: u64,
}

struct Happened {
    at: Millis,
    kind: &'static str,
    fields: Map<String, Value>,
}

struct Count {
    since: Millis,
    fields: Map<String, Value>,
    count: u64,
}

struct File {
    db: Connection,
    swept: Millis,
}

/// Events in the order they happened.
#[derive(Debug, Serialize)]
pub struct Page {
    pub events: Vec<Event>,
    /// Where the next request goes on.
    pub next: String,
    /// Events after the reader's last one were removed before it came for them.
    pub missed: bool,
}

#[derive(Debug, Serialize)]
pub struct Event {
    pub id: String,
    pub at: String,
    pub kind: String,
    #[serde(flatten)]
    pub fields: Map<String, Value>,
}

/// A mutex whose holder panicked guards nothing half done: every change to the file is one transaction.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Events {
    /// Opens the file, and makes it the first time.
    pub fn open(options: Options<'_>) -> Result<Self, Error> {
        let db = tilee_sqlite::open(options.file, STEPS)?;
        // Losing the last second when the power fails is no harm here.
        db.pragma_update(None, "synchronous", "NORMAL")?;
        let mut key = [0; 32];
        rand::fill(&mut key).expect("the system gives random bytes");
        db.execute("INSERT INTO about (one, key) VALUES (1, ?1) ON CONFLICT DO NOTHING", [key])?;
        let key: [u8; 32] = db.query_row("SELECT key FROM about", [], |row| row.get(0))?;
        Ok(Self {
            clock: options.clock,
            count_for: options.count_for,
            key: hmac::Key::new(hmac::HMAC_SHA256, &key),
            memory: Mutex::default(),
            file: Mutex::new(File { db, swept: Millis::MIN }),
        })
    }

    /// What an account is called in the events: always the same, and nothing that leads back to it without this server's key.
    pub fn account(&self, id: &str) -> String {
        format!("acc_{}", URL_SAFE_NO_PAD.encode(&hmac::sign(&self.key, id.as_bytes()).as_ref()[..12]))
    }

    /// Something happened. `fields` name an account by its id.
    pub fn tell(&self, kind: &str, fields: Map<String, Value>) -> Result<(), NotOnTheList> {
        let kind = Kind::named(kind).ok_or_else(|| NotOnTheList { kind: kind.to_owned(), field: None })?;
        let mut fields = kind.take(fields, |id| self.account(id))?;
        let at = (self.clock)();
        let mut memory = lock(&self.memory);
        if !kind.counted {
            if memory.waiting.len() < MOST_WAITING {
                memory.waiting.push(Happened { at, kind: kind.name, fields });
            } else {
                memory.lost += 1;
            }
            return Ok(());
        }
        let mut key = (kind.name, Value::Object(fields.clone()).to_string());
        if memory.counts.len() >= MOST_COUNTED && !memory.counts.contains_key(&key) {
            for field in kind.fields.iter().filter(|field| matches!(field.is, kinds::Is::AccountIfKnown | kinds::Is::ServerIfProven)) {
                fields.insert(field.name.to_owned(), Value::Null);
            }
            key.1 = Value::Object(fields.clone()).to_string();
        }
        memory.counts.entry(key).or_insert(Count { since: at, fields, count: 0 }).count += 1;
        Ok(())
    }

    /// Writes down what waits in memory. For once a second; `all` also takes what is still being counted, for when the server stops.
    pub fn keep(&self, all: bool) -> Result<(), Error> {
        let mut file = lock(&self.file);
        let now = (self.clock)();
        let over = |count: &Count| all || !(count.since..count.since + self.count_for).contains(&now);
        let (mut waiting, lost) = {
            let mut memory = lock(&self.memory);
            let mut waiting = std::mem::take(&mut memory.waiting);
            waiting.extend(memory.counts.extract_if(.., |_, count| over(count)).map(|((kind, _), mut count)| {
                count.fields.insert("count".to_owned(), count.count.into());
                Happened { at: count.since, kind, fields: count.fields }
            }));
            (waiting, std::mem::take(&mut memory.lost))
        };
        if lost > 0 {
            waiting.push(Happened { at: now, kind: kinds::LOST.name, fields: Map::from_iter([("count".to_owned(), json!(lost))]) });
        }
        let kept = file.write(&waiting, now);
        if kept.is_err() {
            // They wait on, before what came meanwhile, as far as there is room.
            let mut memory = lock(&self.memory);
            if lost > 0 {
                waiting.pop();
            }
            waiting.append(&mut memory.waiting);
            memory.lost += lost + waiting.len().saturating_sub(MOST_WAITING) as u64;
            waiting.truncate(MOST_WAITING);
            memory.waiting = waiting;
        }
        kept
    }

    /// The events after the one a reader had last; from the first one that is still there without it.
    pub fn after(&self, last: Option<i64>) -> Result<Page, Error> {
        self.keep(false)?;
        let last = last.unwrap_or(0);
        let file = lock(&self.file);
        let mut events = file.db.prepare_cached("SELECT id, at, kind, fields FROM events WHERE id > ?1 ORDER BY id LIMIT ?2")?;
        let events = events.query_map((last, MOST_READ as u32), |row| {
            let fields: String = row.get(3)?;
            Ok(Event {
                id: row.get::<_, i64>(0)?.to_string(),
                at: tilee_log::iso(UNIX_EPOCH + Duration::from_millis(row.get::<_, Millis>(1)?.max(0).cast_unsigned())),
                kind: row.get(2)?,
                fields: serde_json::from_str(&fields).unwrap_or_default(),
            })
        })?;
        let events = events.collect::<rusqlite::Result<Vec<_>>>()?;
        let gone: i64 = file.db.query_row("SELECT gone FROM about", [], |row| row.get(0))?;
        Ok(Page { next: events.last().map_or_else(|| last.to_string(), |event| event.id.clone()), missed: last > 0 && last < gone, events })
    }
}

impl File {
    fn write(&mut self, events: &[Happened], now: Millis) -> Result<(), Error> {
        let sweep = !(self.swept..self.swept.saturating_add(HOUR)).contains(&now);
        if events.is_empty() && !sweep {
            return Ok(());
        }
        let change = self.db.transaction()?;
        {
            let mut add = change.prepare_cached(
                "INSERT INTO events (id, at, kind, fields) VALUES (max(?1, (SELECT coalesce(max(id), 0) + 1 FROM events), (SELECT gone + 1 FROM about)), ?2, ?3, ?4)",
            )?;
            for event in events {
                add.execute((now.saturating_mul(1000), event.at, event.kind, Value::Object(event.fields.clone()).to_string()))?;
            }
        }
        if sweep {
            // The last id that has to go, for its age or for the room; everything before it goes with it.
            let old: Option<i64> = change.query_row("SELECT max(id) FROM events WHERE at < ?1", [now - KEPT_FOR], |row| row.get(0))?;
            let many: Option<i64> = change.query_row("SELECT max(id) FROM (SELECT id FROM events ORDER BY id DESC LIMIT -1 OFFSET ?1)", [MOST_KEPT], |row| row.get(0))?;
            if let Some(gone) = old.max(many) {
                change.execute("DELETE FROM events WHERE id <= ?1", [gone])?;
                change.execute("UPDATE about SET gone = ?1", [gone])?;
            }
        }
        change.commit()?;
        if sweep {
            self.swept = now;
        }
        Ok(())
    }
}

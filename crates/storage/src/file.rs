use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, ErrorCode, OpenFlags, Transaction, TransactionBehavior};

use crate::error::{Error, Result};

/// What a file holds, area by area. A new file takes every step, and one that has some already takes the
/// others when it is opened: its `user_version` says how many it has. A later change of a table is a step of
/// its own. A file of any other form is refused as it is.
///
/// Times are milliseconds since 1970. What a row says of its contents stands before them, so that it is
/// read without them.
const STEPS: [&str; 5] = [TILES, CHAT, RECORDS, TALKS, TALKS_MODEL];

/// How long a statement waits for another process that writes to the file.
const BUSY: Duration = Duration::from_secs(2);

/// How many prepared statements an open file keeps: more than there are in this module.
const STATEMENTS: usize = 128;

/// The largest file that is written anew by a scrub, which nobody can write to meanwhile.
const REWRITTEN_BYTES: u64 = 8 * 1024 * 1024;

/// What a write frees is overwritten, so that nothing deleted stays in a file. The write-ahead log is
/// written back every 100 pages and then cut, so that a file and its log take little more than its rows. An open file keeps
/// at most 512 KB of its pages in memory, as there are many, and the system keeps those it reads as well.
const SETTINGS: &str = "
PRAGMA secure_delete = ON;
PRAGMA wal_autocheckpoint = 100;
PRAGMA journal_size_limit = 65536;
PRAGMA cache_size = -512;
";

const TILES: &str = "
-- What a tile holds, and who wrote it: `by_id` is a person's id, NULL for nobody or for somebody the
-- tile may not name; `other`: a person other than the owner, or what acts for them; `run`: the run that
-- wrote it. It came with a change that lasted from `change_since` to `change_last` (NULL: no further
-- write joins it) and replaced the contents `change_id` of `earlier` (NULL: none were kept).
-- `gone_since`: when the tile left the board.
CREATE TABLE tiles (
  tile         TEXT PRIMARY KEY,
  updated_at   INTEGER NOT NULL,
  size         INTEGER NOT NULL,
  gone_since   INTEGER,
  writer       TEXT NOT NULL,
  by_id        TEXT,
  other        INTEGER NOT NULL,
  run          TEXT,
  data_version INTEGER,
  change_since INTEGER NOT NULL,
  change_last  INTEGER,
  change_id    INTEGER,
  json         TEXT NOT NULL
) STRICT;

-- Contents that were replaced: when they were stored and by whom, and the change that replaced them, from
-- its first write to its last. `put_back`: when the contents it put back had been stored; `changes`: what
-- it changed, 'null' when its writes together changed nothing, NULL when that cannot be told.
CREATE TABLE earlier (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  tile           TEXT NOT NULL,
  stored_at      INTEGER NOT NULL,
  writer         TEXT NOT NULL,
  by_id          TEXT,
  other          INTEGER NOT NULL,
  data_version   INTEGER,
  changed_at     INTEGER NOT NULL,
  changed_until  INTEGER NOT NULL,
  changed_writer TEXT NOT NULL,
  changed_by     TEXT,
  changed_other  INTEGER NOT NULL,
  changed_run    TEXT,
  put_back       INTEGER,
  size           INTEGER NOT NULL,
  changes        TEXT,
  json           TEXT NOT NULL
) STRICT;
CREATE INDEX earlier_tile ON earlier (tile, id, size);
CREATE INDEX earlier_age ON earlier (changed_until);

-- Contents proposed for a tile of the account's board, `@owner/name` for somebody else's. `base`: the
-- version they were made from, NULL for none; `source`: what they came from; `reader`: what the tile's own
-- reader said of the file it read, as JSON. `json` goes with the answer. `taken_at`: the version that
-- taking them over stored; `earlier_id`: what was there before, in the owner's file.
CREATE TABLE proposed (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  tile         TEXT NOT NULL,
  made_at      INTEGER NOT NULL,
  base         INTEGER,
  source       TEXT NOT NULL,
  run          TEXT NOT NULL,
  routine      TEXT,
  conversation TEXT NOT NULL,
  data_version INTEGER,
  state        TEXT NOT NULL,
  taken_at     INTEGER,
  earlier_id   INTEGER,
  size         INTEGER NOT NULL,
  changes      TEXT,
  reader       TEXT,
  json         TEXT
) STRICT;
CREATE INDEX proposed_tile ON proposed (tile, id, size);

-- The last answers of the tiles' queries: per query, whose question it was (`owner` or `visitor`) and
-- its parameters (`key`). `sql_hash` names the query's text: another text's answer is never given.
CREATE TABLE answers (
  tile     TEXT NOT NULL,
  query    TEXT NOT NULL,
  asker    TEXT NOT NULL,
  key      TEXT NOT NULL,
  sql_hash TEXT NOT NULL,
  as_of    INTEGER NOT NULL,
  size     INTEGER NOT NULL,
  answer   TEXT NOT NULL,
  PRIMARY KEY (tile, query, asker, key)
) STRICT;
CREATE INDEX answers_age ON answers (asker, as_of, size);

-- What stands in the account's Today, as the hub made it. `kind`: 'entries', 'page', 'script' or 'order';
-- `tile`: whose lines these are, '' where there is one text of the kind.
CREATE TABLE today (
  kind       TEXT NOT NULL,
  tile       TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  text       TEXT NOT NULL,
  PRIMARY KEY (kind, tile)
) STRICT;

-- Copies of the notes the account shows to others. `entry`: the id of a page or a fact; `sha`: the hash
-- of `words`; `notes_set`: the tile or folder whose assistant noted it, NULL for the board's.
CREATE TABLE shown (
  entry     TEXT NOT NULL,
  sha       TEXT NOT NULL,
  notes_set TEXT,
  page      TEXT NOT NULL,
  words     TEXT NOT NULL,
  PRIMARY KEY (entry, sha)
) STRICT;
";

const CHAT: &str = "
-- What was said in the account's conversations, in the order of `seq`: `message` is the hub's record of it.
-- `key`: what the sender named it, so that a message sent twice is kept once.
CREATE TABLE messages (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  id           TEXT NOT NULL UNIQUE,
  conversation TEXT NOT NULL,
  role         TEXT NOT NULL,
  notice       TEXT,
  run          TEXT,
  key          TEXT UNIQUE,
  message      TEXT NOT NULL
) STRICT;
CREATE INDEX messages_conversation ON messages (conversation, seq);
CREATE INDEX messages_run ON messages (run) WHERE run IS NOT NULL;

-- The runs of the account's agents, in the order they were asked for: `run` is the hub's record of it.
CREATE TABLE runs (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  id           TEXT NOT NULL UNIQUE,
  conversation TEXT NOT NULL,
  status       TEXT NOT NULL,
  routine      TEXT,
  ended_at     INTEGER,
  run          TEXT NOT NULL
) STRICT;
CREATE INDEX runs_conversation ON runs (conversation, seq);
CREATE INDEX runs_underway ON runs (seq) WHERE ended_at IS NULL;

-- The agent session of each conversation. `fresh`: its next run starts it.
CREATE TABLE sessions (
  conversation TEXT PRIMARY KEY,
  session      TEXT NOT NULL,
  fresh        INTEGER NOT NULL
) STRICT;
";

const RECORDS: &str = "
-- The account's other things, each the hub's record of it, in the order they were made. `due`: when it is to
-- be looked at next, NULL where nothing waits for a time. Nothing reads
-- `records_version`, which files of this form have.
CREATE TABLE records (
  seq    INTEGER PRIMARY KEY AUTOINCREMENT,
  kind   TEXT NOT NULL,
  id     TEXT NOT NULL,
  due    INTEGER,
  record TEXT NOT NULL,
  UNIQUE (kind, id)
) STRICT;
CREATE INDEX records_due ON records (due) WHERE due IS NOT NULL;
CREATE TABLE records_version (version INTEGER NOT NULL) STRICT;
INSERT INTO records_version VALUES (0);
";

const TALKS: &str = "
-- The person's own conversations with the server's model. `said_at`: when something was last said in it; `size`: the
-- bytes of its lines.
CREATE TABLE talks (
  id      TEXT PRIMARY KEY,
  title   TEXT NOT NULL,
  said_at INTEGER NOT NULL,
  size    INTEGER NOT NULL
) STRICT;
CREATE INDEX talks_age ON talks (said_at);

-- What was said in them, in the order of `seq`, by the 'person' or as an 'answer'. `ended`: why an answer is not a
-- whole one, NULL for one that is.
CREATE TABLE talk_lines (
  seq     INTEGER PRIMARY KEY AUTOINCREMENT,
  talk    TEXT NOT NULL,
  id      TEXT NOT NULL,
  role    TEXT NOT NULL,
  said_at INTEGER NOT NULL,
  ended   TEXT,
  text    TEXT NOT NULL,
  UNIQUE (talk, id)
) STRICT;
CREATE INDEX talk_lines_talk ON talk_lines (talk, seq);
";

const TALKS_MODEL: &str = "
-- Which of the server's models a conversation goes on with, by its name. NULL where none was chosen in it yet.
ALTER TABLE talks ADD COLUMN model TEXT;
";

/// Who wrote last where the file may not say it, for as long as the file is open: only so that one
/// person's writes in a row are one change.
#[derive(Clone, Debug, PartialEq)]
pub struct Unnamed {
    pub person: String,
    pub run: Option<String>,
}

/// What became of a file that was to be written anew.
#[derive(Debug, PartialEq)]
pub enum Scrubbed {
    Done,
    /// Another process holds it.
    Busy,
    /// Only its log was emptied, as the file takes this many bytes.
    Large(u64),
}

/// An account's open file.
pub struct File {
    db: Connection,
    /// Where it is, unless it is nowhere.
    path: Option<PathBuf>,
    /// What the tiles' rows take together, and the version of the file they were counted in: it changes
    /// when another process writes.
    used: Cell<Option<(i64, i64)>>,
    pub unnamed: RefCell<HashMap<String, Unnamed>>,
    /// The version of the file when that was asked last ([`Self::was_changed_by_others`]).
    seen: Cell<Option<i64>>,
    /// The log is to be emptied once the change that goes on is kept.
    empties: Cell<bool>,
}

impl File {
    /// Opens the file, or makes it where `create` says so. `name` is what an error calls it.
    pub fn open(path: &Path, name: &str, create: bool) -> Result<Self> {
        let mut flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        flags.set(OpenFlags::SQLITE_OPEN_CREATE, create);
        let db = Connection::open_with_flags(path, flags)?;
        db.busy_timeout(BUSY)?;
        let steps = steps_of(&db, name)?;
        tilee_sqlite::write_ahead(&db)?;
        db.execute_batch(SETTINGS)?;
        if steps < STEPS.len() {
            let further = Transaction::new_unchecked(&db, TransactionBehavior::Immediate)?;
            // Another process may have taken them meanwhile.
            for (taken, step) in STEPS.iter().enumerate().skip(steps_of(&further, name)?) {
                further.execute_batch(&format!("{step}PRAGMA user_version = {};", taken + 1))?;
            }
            further.commit()?;
        }
        Ok(Self::of(db, Some(path.to_owned())))
    }

    /// An empty file that is nowhere.
    pub fn nowhere() -> Result<Self> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(&STEPS.concat())?;
        Ok(Self::of(db, None))
    }

    fn of(db: Connection, path: Option<PathBuf>) -> Self {
        db.set_prepared_statement_cache_capacity(STATEMENTS);
        Self { db, path, used: Cell::new(None), unnamed: RefCell::default(), seen: Cell::new(None), empties: Cell::new(false) }
    }

    pub fn db(&self) -> &Connection {
        &self.db
    }

    /// Does `work` in one transaction: all of it, or none when it fails. Within a transaction that is going on it
    /// is a part of that.
    pub fn change<T>(&self, work: impl FnOnce() -> Result<T>) -> Result<T> {
        self.whole(work)
    }

    /// The same, for work that may fail for other reasons than the store's.
    pub fn whole<T, E: From<Error>>(&self, work: impl FnOnce() -> std::result::Result<T, E>) -> std::result::Result<T, E> {
        if !self.db.is_autocommit() {
            return work();
        }
        let transaction = Transaction::new_unchecked(&self.db, TransactionBehavior::Immediate).map_err(Error::from)?;
        let done = work().and_then(|done| Ok(transaction.commit().map(|()| done).map_err(Error::from)?));
        if done.is_err() {
            // What was noted beside the file may be of the change that did not happen.
            self.used.set(None);
            self.unnamed.borrow_mut().clear();
        }
        if self.empties.take() && done.is_ok() {
            // The change is kept, whatever becomes of its log.
            _ = self.empty_log();
        }
        done
    }

    /// Whether another process wrote into it since this was asked last. So it is the first time.
    pub(crate) fn was_changed_by_others(&self) -> Result<bool> {
        let version = self.version()?;
        Ok(self.seen.replace(Some(version)) != Some(version))
    }

    /// What the tiles' rows take together: added up once, then kept.
    pub fn used(&self) -> Result<i64> {
        let version = self.version()?;
        if let Some((counted, used)) = self.used.get()
            && counted == version
        {
            return Ok(used);
        }
        let used = self.db.prepare_cached("SELECT COALESCE(SUM(size), 0) FROM tiles")?.query_one([], |row| row.get(0))?;
        self.used.set(Some((version, used)));
        Ok(used)
    }

    /// The tiles' rows take this much more now, or less.
    pub(crate) fn use_more(&self, bytes: i64) {
        self.used.set(self.used.get().map(|(version, used)| (version, used + bytes)));
    }

    /// The rows are to be added up again.
    pub(crate) fn recount(&self) {
        self.used.set(None);
    }

    fn version(&self) -> Result<i64> {
        Ok(self.db.prepare_cached("PRAGMA data_version")?.query_one([], |row| row.get(0))?)
    }

    /// Writes the log back and empties it, as it holds what was deleted. Not while another process reads
    /// the file: the log is then written back later, as after any write. Within a change it is done right after that,
    /// and is not done yet when this returns.
    pub fn empty_log(&self) -> Result<bool> {
        if !self.db.is_autocommit() {
            self.empties.set(true);
            return Ok(false);
        }
        empty_log(&self.db)
    }

    /// Writes the file anew without what it freed, and empties its log.
    pub fn scrub(&self) -> Result<Scrubbed> {
        let bytes = self.path.as_ref().map(std::fs::metadata).transpose()?.map_or(0, |file| file.len());
        let large = bytes > REWRITTEN_BYTES;
        let done = large || without_waiting(&self.db, |db| db.execute_batch("VACUUM").map(|()| true))?;
        Ok(match done && self.empty_log()? {
            false => Scrubbed::Busy,
            true if large => Scrubbed::Large(bytes),
            true => Scrubbed::Done,
        })
    }
}

/// Writes a file's log back and empties it, at once or not at all.
pub fn empty_log(db: &Connection) -> Result<bool> {
    without_waiting(db, |db| Ok(db.query_one("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get::<_, i64>(0))? == 0))
}

/// Does `work`, which answers whether it was done, at once or not at all.
fn without_waiting(db: &Connection, work: impl FnOnce(&Connection) -> rusqlite::Result<bool>) -> Result<bool> {
    db.busy_timeout(Duration::ZERO)?;
    let done = work(db);
    db.busy_timeout(BUSY)?;
    match done {
        Err(error) if matches!(error.sqlite_error_code(), Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)) => Ok(false),
        done => Ok(done?),
    }
}

/// How many of the steps the file has taken: none where it is empty.
fn steps_of(db: &Connection, name: &str) -> Result<usize> {
    // One statement, so that the steps another process takes meanwhile are seen whole or not at all.
    let look = "SELECT user_version, EXISTS (SELECT 1 FROM sqlite_schema) FROM pragma_user_version";
    let (form, tables): (i64, bool) = db.query_one(look, [], |row| Ok((row.get(0)?, row.get(1)?)))?;
    usize::try_from(form)
        .ok()
        .filter(|&steps| steps <= STEPS.len() && (steps > 0) == tables)
        .ok_or_else(|| Error::OtherForm { file: name.to_owned(), found: format!("form {form}, not {}", STEPS.len()) })
}

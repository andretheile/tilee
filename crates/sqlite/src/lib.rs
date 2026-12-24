//! A part's own SQLite file: opened the same way by every part, and taken step by step to the form the part knows.

use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

use rusqlite::{Connection, ErrorCode, OpenFlags, TransactionBehavior};

/// How long something waits for another that has the file.
const BUSY: Duration = Duration::from_secs(5);

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Store(#[from] rusqlite::Error),
    #[error("the file was written by a newer Tilee")]
    Newer,
}

/// Opens `file` and makes it the first time. Each step takes it one version further. A step that was
/// released is never changed; a new one goes to the end.
///
/// What is committed is on the disk; a part that can bear to lose its last moments says so itself.
pub fn open(file: &Path, steps: &[&str]) -> Result<Connection, Error> {
    let mut db = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    db.busy_timeout(BUSY)?;
    write_ahead(&db)?;
    db.execute_batch("PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;")?;
    let change = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version: u32 = change.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    let left = steps.get(version as usize..).ok_or(Error::Newer)?;
    for (step, version) in left.iter().zip(version + 1..) {
        change.execute_batch(step)?;
        change.pragma_update(None, "user_version", version)?;
    }
    change.commit()?;
    Ok(db)
}

/// Has the file keep a write-ahead log, which it does from then on. When several open a new file at once, SQLite refuses
/// all but one of them at once, whatever `busy_timeout` says; so they try again here.
pub fn write_ahead(db: &Connection) -> rusqlite::Result<()> {
    let until = Instant::now() + BUSY;
    loop {
        match db.pragma_update(None, "journal_mode", "WAL") {
            Err(error) if error.sqlite_error_code() == Some(ErrorCode::DatabaseBusy) && Instant::now() < until => thread::sleep(Duration::from_millis(5)),
            done => return done,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn many_can_open_a_new_file_at_once() {
        for _ in 0..50 {
            let folder = tempfile::tempdir().unwrap();
            let file = folder.path().join("part.sqlite");
            thread::scope(|threads| {
                for _ in 0..8 {
                    threads.spawn(|| open(&file, &["CREATE TABLE a (x)"]).unwrap());
                }
            });
        }
    }

    #[test]
    fn a_file_is_made_once_goes_on_from_where_it_is_and_a_newer_one_is_left_alone() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("part.sqlite");
        let steps = ["CREATE TABLE a (x)", "ALTER TABLE a ADD COLUMN y"];
        open(&file, &steps[..1]).unwrap().execute("INSERT INTO a VALUES (1)", []).unwrap();
        for _ in 0..2 {
            let db = open(&file, &steps).unwrap();
            assert_eq!(db.query_row("SELECT count(*), max(y) FROM a", [], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, Option<i64>>(1)?))).unwrap(), (1, None));
        }
        assert!(matches!(open(&file, &steps[..1]), Err(Error::Newer)));
    }
}

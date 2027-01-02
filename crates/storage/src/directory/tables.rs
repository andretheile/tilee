use std::path::Path;

use rusqlite::{Connection, OpenFlags, Transaction, TransactionBehavior};

use crate::error::{Error, Result};

/// The tables of a file that is asked in SQL. A new file gets them as they were at the oldest version, and then,
/// as an older file does, the steps after that, so that both end up the same. A change of a table is a step at
/// the end, and neither the tables of the oldest version nor a step that a file may have taken ever change.
#[derive(Clone, Copy, Debug)]
pub struct Tables {
    oldest: i32,
    first: &'static [&'static str],
    steps: &'static [&'static str],
}

const LIBRARIES: &str = include_str!("tile_libraries.sql");

impl Tables {
    /// `hub.sqlite`.
    pub const HUB: Self = Self {
        oldest: 77,
        first: &[include_str!("hub.sql"), LIBRARIES],
        steps: &[
            include_str!("looks.sql"),
            include_str!("wishes.sql"),
            include_str!("model.sql"),
            include_str!("computer.sql"),
            include_str!("models.sql"),
            include_str!("model_titles.sql"),
            include_str!("withdrawn.sql"),
            include_str!("looks_before.sql"),
        ],
    };

    /// The oldest version a file may have.
    pub const fn oldest(&self) -> i32 {
        self.oldest
    }

    /// The version every file is brought to.
    pub const fn newest(&self) -> i32 {
        #[expect(clippy::cast_possible_truncation, clippy::cast_possible_wrap, reason = "there are never that many steps")]
        let steps = self.steps.len() as i32;
        self.oldest + steps
    }

    /// The version a file has, looked at without changing it; `None` when there is no file.
    pub fn found(file: &Path) -> Result<Option<i32>> {
        if !file.exists() {
            return Ok(None);
        }
        let db = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        Ok(Some(db.pragma_query_value(None, "user_version", |row| row.get(0))?))
    }

    /// Makes the file, or takes the steps it lacks: each with its version, whole or not at all, and once, also
    /// when another process opens the file at the same moment. A file of any other version stays as it is.
    pub fn bring(&self, file: &Path) -> Result<()> {
        let db = Connection::open(file)?;
        if self.lacking(&db, file)? == Lacking::Nothing {
            return Ok(());
        }
        tilee_sqlite::write_ahead(&db)?;
        let further = Transaction::new_unchecked(&db, TransactionBehavior::Immediate)?;
        let lacking = self.lacking(&further, file)?;
        if lacking == Lacking::Everything {
            further.execute_batch(&self.first.concat())?;
        }
        if let Lacking::Everything | Lacking::Steps(_) = lacking {
            let taken = if let Lacking::Steps(taken) = lacking { taken } else { 0 };
            further.execute_batch(&self.steps[taken..].concat())?;
            further.pragma_update(None, "user_version", self.newest())?;
        }
        Ok(further.commit()?)
    }

    fn lacking(&self, db: &Connection, file: &Path) -> Result<Lacking> {
        // One statement, so that what another process does meanwhile is seen whole or not at all.
        let look = "SELECT user_version, EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'table') FROM pragma_user_version";
        let (found, tables): (i32, bool) = db.query_one(look, [], |row| Ok((row.get(0)?, row.get(1)?)))?;
        let name = || file.file_name().unwrap_or_default().to_string_lossy().into_owned();
        if found > self.newest() {
            return Err(Error::Newer { file: name(), found, newest: self.newest() });
        }
        if found == 0 && !tables {
            return Ok(Lacking::Everything);
        }
        let taken = usize::try_from(found - self.oldest).map_err(|_| Error::Older { file: name(), found, oldest: self.oldest })?;
        Ok(if taken == self.steps.len() { Lacking::Nothing } else { Lacking::Steps(taken) })
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Lacking {
    Nothing,
    /// It took this many already.
    Steps(usize),
    Everything,
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;

    use rusqlite::types::Value;
    use tempfile::TempDir;

    use super::*;

    const MADE_UP: Tables = Tables {
        oldest: 5,
        first: &["CREATE TABLE people (id TEXT PRIMARY KEY) STRICT; INSERT INTO people VALUES ('anna');"],
        steps: &["ALTER TABLE people ADD COLUMN town TEXT;", "UPDATE people SET town = 'Bonn' WHERE town IS NULL;"],
    };

    fn file() -> (TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("hub.sqlite");
        (dir, file)
    }

    /// Everything a file holds, as text.
    fn content(file: &Path) -> String {
        let db = Connection::open(file).unwrap();
        let version: i32 = db.pragma_query_value(None, "user_version", |row| row.get(0)).unwrap();
        let mut found = format!("{version}\n");
        let mut objects = db.prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY type, name").unwrap();
        let objects: Vec<(String, String, Option<String>)> =
            objects.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).unwrap().collect::<rusqlite::Result<_>>().unwrap();
        for (kind, name, sql) in objects {
            found += &format!("{kind} {name} {}\n", sql.unwrap_or_default());
            if kind == "table" {
                let mut rows = db.prepare(&format!("SELECT * FROM {name}")).unwrap();
                let columns = rows.column_count();
                let mut rows = rows.query([]).unwrap();
                while let Some(row) = rows.next().unwrap() {
                    found += &(0..columns).map(|at| format!("{:?} ", row.get::<_, Value>(at).unwrap())).collect::<String>();
                }
            }
        }
        found
    }

    fn at_version(version: i32) -> (TempDir, PathBuf) {
        let (dir, file) = file();
        Connection::open(&file).unwrap().execute_batch(&format!("CREATE TABLE people (id TEXT); INSERT INTO people VALUES ('anna'); PRAGMA user_version = {version}")).unwrap();
        (dir, file)
    }

    #[test]
    fn a_new_file_and_one_of_the_oldest_version_end_up_the_same() {
        let (_new, new) = file();
        MADE_UP.bring(&new).unwrap();
        let (_old, old) = file();
        Tables { steps: &[], ..MADE_UP }.bring(&old).unwrap();
        Tables { steps: &MADE_UP.steps[..1], ..MADE_UP }.bring(&old).unwrap();
        MADE_UP.bring(&old).unwrap();
        assert_eq!(content(&new), content(&old));
        assert!(content(&new).starts_with("7\n") && content(&new).contains("Bonn"));
    }

    #[test]
    fn a_step_is_taken_once() {
        let (_dir, file) = file();
        MADE_UP.bring(&file).unwrap();
        Connection::open(&file).unwrap().execute("UPDATE people SET town = NULL", []).unwrap();
        let before = content(&file);
        MADE_UP.bring(&file).unwrap();
        assert_eq!(content(&file), before);
    }

    #[test]
    fn a_step_that_fails_leaves_the_file_as_it_was() {
        let (_dir, file) = file();
        Tables { steps: &[], ..MADE_UP }.bring(&file).unwrap();
        let before = content(&file);
        let failing = Tables { steps: &["ALTER TABLE people ADD COLUMN town TEXT;", "ALTER TABLE nobody ADD COLUMN town TEXT;"], ..MADE_UP };
        assert!(failing.bring(&file).unwrap_err().to_string().contains("nobody"));
        assert_eq!(content(&file), before);
    }

    #[test]
    fn a_file_of_another_version_is_refused_and_stays_as_it_was() {
        for (version, message) in [
            (
                0,
                "hub.sqlite has schema version 0, older than this hub reads (5 and later); nothing in it was changed. Move it out of the data folder, and the hub starts with a new one",
            ),
            (
                4,
                "hub.sqlite has schema version 4, older than this hub reads (5 and later); nothing in it was changed. Move it out of the data folder, and the hub starts with a new one",
            ),
            (8, "hub.sqlite has schema version 8, newer than this hub (7); update the hub"),
        ] {
            let (_dir, file) = at_version(version);
            let before = fs::read(&file).unwrap();
            assert_eq!(MADE_UP.bring(&file).unwrap_err().to_string(), message);
            assert_eq!(fs::read(&file).unwrap(), before);
        }
    }

    #[test]
    fn an_empty_file_is_a_new_one() {
        let (_new, new) = file();
        MADE_UP.bring(&new).unwrap();
        let (_empty, empty) = file();
        fs::write(&empty, "").unwrap();
        MADE_UP.bring(&empty).unwrap();
        assert_eq!(content(&new), content(&empty));
    }

    #[test]
    fn processes_that_open_a_file_at_once_make_it_once() {
        let (_dir, file) = file();
        std::thread::scope(|threads| {
            for _ in 0..8 {
                threads.spawn(|| MADE_UP.bring(&file).unwrap());
            }
        });
        let (_other, other) = self::file();
        MADE_UP.bring(&other).unwrap();
        assert_eq!(content(&file), content(&other));
    }

    /// The step at which one model became several.
    #[test]
    fn whoever_had_the_one_model_of_a_server_has_it_still() {
        let before = Tables { steps: &Tables::HUB.steps[..4], ..Tables::HUB };
        let people = "INSERT INTO users (id, handle, name, password, created_at, kind, model_given_at)
             VALUES ('1', 'anna', 'Anna', '', '', 'person', '2026-12-01T00:00:00.000Z'), ('2', 'ben', 'Ben', '', '', 'person', NULL);
             INSERT INTO hub_settings (id, model_for_chosen) VALUES (1, 1) ON CONFLICT (id) DO UPDATE SET model_for_chosen = 1;";
        let computer = "UPDATE model_computer SET token = 't', name = 'PC', connected_at = '2026-12-02T00:00:00.000Z', model = 'glimmer', context = 65536;";
        let of = |more: &str| {
            let (_dir, file) = file();
            before.bring(&file).unwrap();
            Connection::open(&file).unwrap().execute_batch(&format!("{people}{more}")).unwrap();
            Tables::HUB.bring(&file).unwrap();
            let db = Connection::open(&file).unwrap();
            let mut all = db
                .prepare(
                    "SELECT concat_ws(' ', m.has, m.name, m.context, m.for_chosen, c.token, c.name, p.account) FROM models m
                     LEFT JOIN model_computers c ON c.model = m.id LEFT JOIN model_people p ON p.model = m.id ORDER BY m.id",
                )
                .unwrap();
            all.query_map([], |row| row.get(0)).unwrap().collect::<rusqlite::Result<Vec<String>>>().unwrap()
        };
        assert_eq!(of(""), ["program 1 1"]);
        assert_eq!(of(computer), ["program 1 1", "computer glimmer 65536 1 t PC 1"]);
    }

    /// The step at which every board was to get the new standard look, and no board that is made later.
    #[test]
    fn only_boards_that_were_there_wait_for_the_standard_look() {
        let (_dir, file) = file();
        Tables { steps: &Tables::HUB.steps[..7], ..Tables::HUB }.bring(&file).unwrap();
        let person = |id: &str| format!("INSERT INTO users (id, handle, name, password, created_at) VALUES ('{id}', 'h{id}', '', '', '');");
        Connection::open(&file).unwrap().execute_batch(&person("1")).unwrap();
        Tables::HUB.bring(&file).unwrap();
        let db = Connection::open(&file).unwrap();
        db.execute_batch(&person("2")).unwrap();
        let waiting: Vec<(String, bool)> =
            db.prepare("SELECT user_id, waits FROM looks_before").unwrap().query_map([], |row| Ok((row.get(0)?, row.get(1)?))).unwrap().collect::<rusqlite::Result<_>>().unwrap();
        assert_eq!(waiting, [("1".to_owned(), true)]);
    }

    /// Files of these versions are there: what they were made with, and the steps they took, are fixed.
    #[test]
    fn what_files_were_made_with_has_not_changed() {
        assert_eq!(Tables::HUB.oldest, 77);
        assert!(Tables::HUB.steps.iter().all(|step| !step.trim().is_empty()));
        let (_dir, file) = file();
        Tables { steps: &[], ..Tables::HUB }.bring(&file).unwrap();
        // FNV-1a.
        let digest = content(&file).bytes().fold(0xcbf2_9ce4_8422_2325, |hash: u64, byte| (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3));
        assert_eq!(digest, 0xb563_1716_736c_38c0, "a change of a table is a step at the end of `steps`: {digest:#x}");
    }
}

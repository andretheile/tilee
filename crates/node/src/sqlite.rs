use std::cell::RefCell;

use napi::bindgen_prelude::*;
use napi_derive::napi;
use rusqlite::types::{Assign, ValueRef};
use rusqlite::{CachedStatement, Connection, OpenFlags, ToSql};
use tilee_storage::{Everyone, Settings, Tables, Time};

/// A SQLite file of the hub's whose questions have not moved to `crates/storage` yet: SQL, asked and answered on
/// the hub's main thread. Every file is opened by this one SQLite, as two of them in a process undo each
/// other's locks.
#[napi]
pub struct Sqlite {
    /// None once it is closed.
    db: RefCell<Option<Connection>>,
    /// Of `hub.sqlite`, the one file that is asked in JSON.
    settings: Option<Settings>,
}

/// What the hub has files of that it asks in SQL.
#[napi(string_enum = "camelCase")]
#[derive(Clone, Copy)]
pub enum Kept {
    /// `hub.sqlite`.
    Hub,
    /// `tile-libraries.sqlite`, of a hub without accounts.
    TileLibraries,
}

impl Kept {
    fn tables(self) -> Tables {
        match self {
            Self::Hub => Tables::HUB,
            Self::TileLibraries => Tables::TILE_LIBRARIES,
        }
    }
}

/// Makes such a file, or brings its tables to this hub's version.
#[napi]
pub fn bring_tables(file: String, of: Kept) -> Result<()> {
    of.tables().bring(file.as_ref()).map_err(|error| Error::from_reason(error.to_string()))
}

#[napi(object)]
pub struct Versions {
    pub oldest: i32,
    pub newest: i32,
}

/// The oldest version of such a file's tables that is read, and this hub's.
#[napi]
pub fn table_versions(of: Kept) -> Versions {
    let tables = of.tables();
    Versions { oldest: tables.oldest(), newest: tables.newest() }
}

/// How many statements a connection keeps prepared: more than the hub's SQL texts that run often.
const STATEMENTS: usize = 1000;

#[napi(object)]
pub struct Ran {
    pub changes: i64,
    pub last_insert_rowid: i64,
}

#[napi]
impl Sqlite {
    /// Opens the file, or makes it unless it is only to be read.
    #[napi(constructor)]
    pub fn new(path: String, read_only: bool) -> Result<Self, String> {
        let access = if read_only { OpenFlags::SQLITE_OPEN_READ_ONLY } else { OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE };
        let db = Connection::open_with_flags(path, access | OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(said)?;
        Ok(Self::of(db, None))
    }

    /// Opens the `hub.sqlite` of a data folder, or makes it. The settings are JSON.
    #[napi(factory)]
    pub fn hub(data_dir: String, settings: String) -> Result<Self, String> {
        let settings = serde_json::from_str(&settings).map_err(|error| Error::new("Refused".to_owned(), error.to_string()))?;
        Ok(Self::of(tilee_storage::open_directory(data_dir.as_ref()).map_err(refused)?, Some(settings)))
    }

    /// Asks `hub.sqlite` in JSON, and is answered in JSON (`crates/storage/src/directory`). Within a transaction
    /// that SQL began here, the question is a part of it.
    #[napi]
    pub fn ask(&self, now: i64, question: String) -> Result<String, String> {
        let settings = self.settings.ok_or_else(|| Error::new("Refused".to_owned(), "only hub.sqlite is asked in JSON"))?;
        self.with(|db| Everyone::at(db, Time(now), settings).answer(&question).map_err(refused))
    }

    /// Runs statements without values, one after the other.
    #[napi]
    pub fn exec(&self, sql: String) -> Result<(), String> {
        self.with(|db| db.execute_batch(&sql).map_err(said))
    }

    #[napi]
    pub fn run(&self, sql: String, values: Vec<Value>) -> Result<Ran, String> {
        self.with(|db| {
            let mut statement = prepared(db, &sql, values)?;
            let mut rows = statement.raw_query();
            while rows.next().map_err(said)?.is_some() {}
            Ok(Ran { changes: db.changes().cast_signed(), last_insert_rowid: db.last_insert_rowid() })
        })
    }

    /// The first row, or undefined.
    #[napi]
    pub fn get<'env>(&self, env: &'env Env, sql: String, values: Vec<Value>) -> Result<Either<Object<'env>, ()>, String> {
        Ok(self.rows(env, &sql, values, 1)?.pop().map_or(Either::B(()), Either::A))
    }

    #[napi]
    pub fn all<'env>(&self, env: &'env Env, sql: String, values: Vec<Value>) -> Result<Vec<Object<'env>>, String> {
        self.rows(env, &sql, values, usize::MAX)
    }

    #[napi(getter)]
    pub fn in_transaction(&self) -> bool {
        self.db.borrow().as_ref().is_some_and(|db| !db.is_autocommit())
    }

    #[napi]
    pub fn close(&self) -> Result<(), String> {
        match self.db.take() {
            Some(db) => db.close().map_err(|(_, error)| said(error)),
            None => Err(closed()),
        }
    }

    fn of(db: Connection, settings: Option<Settings>) -> Self {
        db.set_prepared_statement_cache_capacity(STATEMENTS);
        Self { db: RefCell::new(Some(db)), settings }
    }

    fn with<T>(&self, ask: impl FnOnce(&Connection) -> Result<T, String>) -> Result<T, String> {
        ask(self.db.borrow().as_ref().ok_or_else(closed)?)
    }

    fn rows<'env>(&self, env: &'env Env, sql: &str, values: Vec<Value>, most: usize) -> Result<Vec<Object<'env>>, String> {
        self.with(|db| {
            let mut statement = prepared(db, sql, values)?;
            let mut rows = statement.raw_query();
            let mut names = Vec::new();
            let mut found = Vec::new();
            while found.len() < most
                && let Some(row) = rows.next().map_err(said)?
            {
                if found.is_empty() {
                    // Only now: the first step sees what changed in the schema since the statement was prepared.
                    names = row.as_ref().column_names().map(|name| env.create_string(name)).collect::<Result<_>>().map_err(told)?;
                }
                let mut object = Object::new(env).map_err(told)?;
                for (at, name) in names.iter().enumerate() {
                    let value = match row.get_ref(at).map_err(said)? {
                        ValueRef::Null => Null.into_unknown(env),
                        ValueRef::Integer(number) => number.into_unknown(env),
                        ValueRef::Real(number) => number.into_unknown(env),
                        ValueRef::Text(text) => String::from_utf8_lossy(text).as_ref().into_unknown(env),
                        ValueRef::Blob(bytes) => Uint8Array::new(bytes.to_vec()).into_unknown(env),
                    };
                    object.set_property(*name, value.map_err(told)?).map_err(told)?;
                }
                found.push(object);
            }
            Ok(found)
        })
    }
}

type Value = Either4<Null, f64, String, Uint8Array>;

struct Bound(Value);

/// The largest whole number up to which JavaScript tells every whole number from the next.
const WHOLE: f64 = 9_007_199_254_740_991.0;

impl ToSql for Bound {
    fn to_sql(&self, to: Assign) -> rusqlite::Result<()> {
        match &self.0 {
            Either4::A(_) => ValueRef::Null,
            #[expect(clippy::cast_possible_truncation, reason = "a whole number in this range has no fraction to lose")]
            Either4::B(number) if number.fract() == 0.0 && number.abs() <= WHOLE => ValueRef::Integer(*number as i64),
            Either4::B(number) => ValueRef::Real(*number),
            Either4::C(text) => ValueRef::Text(text.as_bytes()),
            Either4::D(bytes) => ValueRef::Blob(bytes),
        }
        .to_sql(to)
    }
}

fn prepared<'db>(db: &'db Connection, sql: &str, values: Vec<Value>) -> Result<CachedStatement<'db>, String> {
    let mut statement = db.prepare_cached(sql).map_err(said)?;
    if values.len() != statement.parameter_count() {
        return Err(Error::new("InvalidParameterCount".to_owned(), format!("{} values for a statement that takes {}", values.len(), statement.parameter_count())));
    }
    for (at, value) in values.into_iter().enumerate() {
        statement.raw_bind_parameter(at + 1, Bound(value)).map_err(said)?;
    }
    Ok(statement)
}

fn said(error: rusqlite::Error) -> Error<String> {
    let code = error.sqlite_error_code().map_or_else(|| "SqliteError".to_owned(), |code| format!("{code:?}"));
    Error::new(code, error.to_string())
}

fn refused(error: tilee_storage::Error) -> Error<String> {
    match error {
        tilee_storage::Error::Database(error) => said(error),
        error => Error::new("Refused".to_owned(), error.to_string()),
    }
}

fn told(error: Error) -> Error<String> {
    Error::new(error.status.as_ref().to_owned(), error.reason.clone())
}

fn closed() -> Error<String> {
    Error::new("Closed".to_owned(), "the database is closed".to_owned())
}

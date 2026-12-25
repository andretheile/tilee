//! What the hub reads in the database: a query of a tile, and what there is at all.
//!
//! A query is the tile's own, which the hub has looked at, and here it runs as a role that reads what a viewer may, in a
//! transaction that only reads: it cannot be led to do more. It has as long as the hub waits for it, and is given up as
//! soon as it is larger than an answer may be.

use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use serde_json::value::RawValue;
use tilee_rules::db_answer::{COLUMNS, KIND_MAX};
use tilee_rules::text::first_units;
use tilee_workspace::database::{self, Described, Session};
use tilee_workspace::refusal::Refusal;

use super::{Failed, failed, values};

/// Of what the server says is wrong, which may have a whole value in it, so much is told.
const MESSAGE: usize = 1000;
/// A message of the server's may be so much longer than what is in it, such as by the lengths of the values.
const AROUND: usize = 64 * 1024;

#[derive(Deserialize)]
pub struct Query {
    sql: String,
    params: Vec<Value>,
    limits: Limits,
}

#[derive(Clone, Copy, Deserialize)]
struct Limits {
    ms: u64,
    rows: u32,
    bytes: usize,
}

/// What a query found.
#[derive(Serialize)]
pub struct Found {
    columns: Vec<Column>,
    rows: Box<RawValue>,
    /// There may be more than were asked for.
    more: bool,
}

#[derive(Serialize)]
struct Column {
    name: String,
    #[serde(rename = "type")]
    kind: String,
}

impl Default for Found {
    fn default() -> Self {
        Self { columns: Vec::new(), rows: serde_json::value::to_raw_value(&[(); 0]).unwrap_or_default(), more: false }
    }
}

impl Query {
    pub fn within(&self) -> Duration {
        Duration::from_millis(self.limits.ms)
    }

    pub fn run(&self, end: Instant) -> Result<Found, Failed> {
        let mut session = Session::of_the_runner(end)?;
        self.find(&mut session).map_err(|refusal| match closed_function(&refusal) {
            Some(function) => failed("sql_error", why_closed(function, is_of_the_workspace(&mut session, function))),
            None => refusal.into(),
        })
    }

    fn find(&self, session: &mut Session) -> Result<Found, Refusal> {
        let Limits { ms, rows: most, bytes } = self.limits;
        // After the first look at the data, nothing makes it a transaction that writes.
        session.query(&format!(
            "begin read only; set local statement_timeout = {ms}; set local idle_in_transaction_session_timeout = {}; \
             set local client_connection_check_interval = 1000; select 1",
            ms.saturating_add(5000)
        ))?;
        let not_run = |why: String| Refusal::new("0A000", format!("Not run: {why}"));
        let Described { parameters, columns } = session.prepare(&self.sql)?;
        let columns = columns.ok_or_else(|| not_run("the statement returns no rows; only a query that reads is run.".to_owned()))?;
        if parameters != self.params.len() {
            return Err(not_run(format!("the query takes {parameters} parameters, and {} were given.", self.params.len())));
        }
        if columns.len() > COLUMNS {
            return Err(Refusal::new("EMSGSIZE", format!("The query returns {} columns; a widget's query may return at most {COLUMNS}.", columns.len())));
        }
        let kinds = kinds(session, &columns)?;
        let given: Vec<_> = self.params.iter().map(text).collect();
        let too_large = || Refusal::new("EMSGSIZE", format!("The answer is larger than {bytes} bytes."));
        session.takes_at_most(bytes.saturating_add(AROUND));
        let mut rows = "[".to_owned();
        let more = session.execute(&given, most, |row| {
            rows.push_str(if rows.len() == 1 { "[" } else { ",[" });
            for (at, (column, value)) in columns.iter().zip(&row).enumerate() {
                if at > 0 {
                    rows.push(',');
                }
                values::write(&mut rows, column.kind, value.as_deref());
            }
            rows.push(']');
            if rows.len() > bytes { Err(too_large()) } else { Ok(()) }
        });
        let more = more.map_err(|refusal| if refusal.is("EMSGSIZE") { too_large() } else { refusal })?;
        rows.push(']');
        let rows = RawValue::from_string(rows).map_err(|error| Refusal::new("22000", error.to_string()))?;
        let columns = columns.into_iter().zip(kinds).map(|(column, kind)| Column { name: column.name, kind }).collect();
        Ok(Found { columns, rows, more })
    }
}

/// A value as the server reads it.
fn text(value: &Value) -> Option<String> {
    match value {
        Value::Null => None,
        Value::String(text) => Some(text.clone()),
        other => Some(other.to_string()),
    }
}

/// How the server names the type of each column.
fn kinds(session: &mut Session, columns: &[database::Column]) -> Result<Vec<String>, Refusal> {
    if columns.is_empty() {
        return Ok(Vec::new());
    }
    let asked: Vec<_> = columns.iter().enumerate().map(|(at, column)| format!("({at}, {}, {})", column.kind, column.modifier)).collect();
    let named = session.query(&format!("select pg_catalog.format_type(c.kind::oid, c.modifier) from (values {}) c (at, kind, modifier) order by c.at", asked.join(", ")))?;
    Ok(named.into_iter().map(|mut row| first_units(&row.pop().flatten().unwrap_or_default(), KIND_MAX).to_owned()).collect())
}

/// The function that the server did not let the query run.
fn closed_function(refusal: &Refusal) -> Option<&str> {
    refusal.message.strip_prefix("permission denied for function ").filter(|_| refusal.is("42501"))
}

/// Whether the workspace made a function of this name, which its builder can open to queries then.
fn is_of_the_workspace(session: &mut Session, function: &str) -> bool {
    let found = session.query(&format!(
        "rollback; select from pg_catalog.pg_proc where proname operator(pg_catalog.=) {} \
         and proowner operator(pg_catalog.=) (select oid from pg_catalog.pg_roles where rolname operator(pg_catalog.=) 'board_rw') \
         and pronamespace operator(pg_catalog.<>) all (array['pg_catalog'::pg_catalog.regnamespace, 'information_schema'::pg_catalog.regnamespace]) limit 1",
        database::literal(function)
    ));
    found.is_ok_and(|rows| !rows.is_empty())
}

fn why_closed(function: &str, is_of_the_workspace: bool) -> String {
    let closed = format!("permission denied for function {function}: it is closed to the queries of widgets");
    if !is_of_the_workspace {
        // One of the server's own, or of an extension: nobody here opens it.
        return format!("{closed}.");
    }
    format!(
        "{closed} until the builder opens it with GRANT EXECUTE ON FUNCTION {function}(<argument types>) TO board_ro, never for one that runs text it is given (manual/storage.md)"
    )
}

impl From<Refusal> for Failed {
    fn from(Refusal { code, message }: Refusal) -> Self {
        // The server's own codes have a class, and what went wrong on the way to it has a name (`ECONNREFUSED`).
        let is_away = |code: &str| ["08", "28", "3D", "53", "57", "E"].iter().any(|class| code.starts_with(class));
        match &*code {
            "57014" | "ETIMEDOUT" => failed("timeout", "The query took longer than it may."),
            "EMSGSIZE" => failed("too_large", message),
            "25006" => failed("sql_error", format!("The query tried to change something; a widget's query only reads ({}).", first_units(&message, MESSAGE))),
            code if is_away(code) => failed("unavailable", format!("The database cannot be reached: {message}")),
            _ => failed("sql_error", first_units(&message, MESSAGE)),
        }
    }
}

/// What there is in the database, for its person: `{"tables", "bytes"}`, and that there is none.
#[derive(Serialize)]
#[serde(transparent)]
pub struct Contents(Box<RawValue>);

impl Contents {
    pub fn none() -> Self {
        Self(serde_json::value::to_raw_value(&serde_json::json!({ "tables": [], "bytes": 0, "present": false })).unwrap_or_default())
    }
}

/// The server estimates how many rows a table has, and says -1 while it did not.
const CONTENTS: &str = "select pg_catalog.json_build_object(
  'bytes', pg_catalog.pg_database_size(pg_catalog.current_database()),
  'tables', coalesce((select pg_catalog.json_agg(t) from (
    select c.relname as name, c.reltuples::int8 as rows, pg_catalog.pg_total_relation_size(c.oid) as bytes,
      coalesce((select pg_catalog.json_agg(a) from (
        select attname as name, pg_catalog.left(pg_catalog.format_type(atttypid, atttypmod), 64) as type
        from pg_catalog.pg_attribute where attrelid = c.oid and attnum > 0 and not attisdropped order by attnum limit 200) a), '[]') as columns
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'm') order by c.relname limit 500) t), '[]'))::text";

pub fn contents(end: Instant) -> Result<Contents, Failed> {
    let said = Session::of_the_runner(end)?.value(CONTENTS)?;
    RawValue::from_string(said).map(Contents).map_err(|error| failed("unavailable", error.to_string()))
}

pub fn size(end: Instant) -> Result<u64, Failed> {
    let size = Session::of_the_runner(end)?.value("select pg_catalog.pg_database_size(pg_catalog.current_database())")?;
    size.parse().map_err(|_| failed("unavailable", format!("{size:?} is no size")))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_failure_is_the_querys_or_the_databases() {
        let says = |code: &str, message: &str| {
            let Failed { code, message } = Refusal::new(code, message).into();
            (code, message)
        };
        assert_eq!(says("42P01", "relation \"x\" does not exist"), ("sql_error", "relation \"x\" does not exist".into()));
        assert_eq!(says("57014", "canceling statement due to statement timeout").0, "timeout");
        assert_eq!(says("ETIMEDOUT", "").0, "timeout");
        assert_eq!(says("EMSGSIZE", "The answer is larger than 9 bytes."), ("too_large", "The answer is larger than 9 bytes.".into()));
        assert_eq!(says("57P01", "terminating connection"), ("unavailable", "The database cannot be reached: terminating connection".into()));
        assert_eq!(says("ECONNREFUSED", "Connection refused").0, "unavailable");
        assert!(says("25006", "cannot execute INSERT in a read-only transaction").1.ends_with("only reads (cannot execute INSERT in a read-only transaction)."));
        assert_eq!(says("22P02", &"x".repeat(5000)).1.len(), MESSAGE);
    }

    #[test]
    fn a_closed_function_is_opened_by_the_builder_or_by_nobody() {
        let refusal = |code, message| Refusal::new(code, message);
        assert_eq!(closed_function(&refusal("42501", "permission denied for function doubled")), Some("doubled"));
        assert_eq!(closed_function(&refusal("42501", "permission denied for table doubled")), None);
        assert_eq!(why_closed("f", false), "permission denied for function f: it is closed to the queries of widgets.");
        assert!(why_closed("f", true).contains(" until the builder opens it with GRANT EXECUTE ON FUNCTION f(<argument types>) TO board_ro, never"));
    }

    #[test]
    fn what_is_given_goes_as_text() {
        let given: Vec<_> = json!([null, "a", 1.5, -2, true]).as_array().unwrap().iter().map(text).collect();
        assert_eq!(given, [None, Some("a".into()), Some("1.5".into()), Some("-2".into()), Some("true".into())]);
    }
}

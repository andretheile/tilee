//! What a runner answers about its database.

use std::sync::Arc;

use axum::Json;
use axum::response::{IntoResponse, Response};
use serde::de::{DeserializeOwned, Error as _, IgnoredAny};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::value::RawValue;
use tilee_rules::text::{one_line, units};
use tilee_storage::Time;

/// What a query found. The rows are passed on as the runner wrote them, and only their form is looked at.
#[derive(Debug, Serialize, Deserialize)]
#[serde(try_from = "Said")]
pub(super) struct Rows {
    columns: Vec<Column>,
    rows: Box<RawValue>,
    /// There are more than were asked for.
    more: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(try_from = "SaidColumn")]
pub(super) struct Column {
    name: String,
    #[serde(rename = "type")]
    kind: String,
}

/// The most rows of an answer, which the runner is told as well.
pub(super) const ROWS: usize = 5000;
const COLUMNS: usize = 500;
/// How deep a value may be nested, such as that of a column of JSON.
const DEPTH: usize = 32;
const NAME: usize = 128;
const KIND: usize = 64;
const MESSAGE: usize = 1000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Said {
    columns: Vec<Column>,
    rows: Box<RawValue>,
    more: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SaidColumn {
    name: String,
    #[serde(rename = "type")]
    kind: String,
}

impl TryFrom<SaidColumn> for Column {
    type Error = String;

    fn try_from(SaidColumn { name, kind }: SaidColumn) -> Result<Self, String> {
        if units(&name) > NAME || units(&kind) > KIND {
            return Err(format!("a column is {{ \"name\", \"type\" }}, texts of at most {NAME} and {KIND} characters"));
        }
        Ok(Self { name, kind })
    }
}

impl TryFrom<Said> for Rows {
    type Error = String;

    fn try_from(Said { columns, rows, more }: Said) -> Result<Self, String> {
        if columns.len() > COLUMNS {
            return Err(format!("at most {COLUMNS} columns"));
        }
        // The two lists around a value count too.
        if depth(rows.get()) > DEPTH + 2 {
            return Err(format!("a value is nested more than {DEPTH} deep"));
        }
        let values: Vec<Vec<IgnoredAny>> = serde_json::from_str(rows.get()).map_err(|_| "rows must be a list of rows")?;
        if values.len() > ROWS {
            return Err(format!("at most {ROWS} rows"));
        }
        if values.iter().any(|row| row.len() != columns.len()) {
            return Err("every row is a list with one value per column".to_owned());
        }
        Ok(Self { columns, rows, more })
    }
}

/// How deep lists and objects are nested in a JSON text.
fn depth(json: &str) -> usize {
    let (mut depth, mut deepest, mut in_text) = (0_usize, 0, false);
    let mut bytes = json.bytes();
    while let Some(byte) = bytes.next() {
        match byte {
            b'\\' if in_text => _ = bytes.next(),
            b'"' => in_text = !in_text,
            _ if in_text => {}
            b'[' | b'{' => {
                depth += 1;
                deepest = deepest.max(depth);
            }
            b']' | b'}' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    deepest
}

impl Rows {
    /// About how many bytes it takes in memory.
    pub fn size(&self) -> usize {
        self.rows.get().len() + self.columns.iter().map(|column| column.name.len() + column.kind.len() + size_of::<Column>()).sum::<usize>()
    }
}

/// An answer for who asked.
#[derive(Clone, Debug)]
pub(super) struct Given {
    pub rows: Arc<Rows>,
    /// When the workspace answered.
    pub as_of: Time,
    /// Whether it is an earlier answer, as the workspace gives none now; `None` for who is not told.
    pub stale: Option<bool>,
}

impl Given {
    /// Without what says when the workspace was awake: to the quarter of an hour before.
    pub fn told_less(self) -> Self {
        let as_of = Time(self.as_of.0 - self.as_of.0.rem_euclid(super::QUARTER));
        Self { as_of, stale: None, ..self }
    }
}

impl IntoResponse for Given {
    fn into_response(self) -> Response {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Shown<'a> {
            #[serde(flatten)]
            rows: &'a Rows,
            as_of: Time,
            #[serde(skip_serializing_if = "Option::is_none")]
            stale: Option<bool>,
        }
        Json(Shown { rows: &self.rows, as_of: self.as_of, stale: self.stale }).into_response()
    }
}

/// What a runner answers: a `T`, or `{ "error": { "code", "message" } }`.
pub(crate) struct Reply<T>(pub Result<T, Failed>);

/// Why the database gave no answer.
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "code", rename_all = "snake_case")]
pub(crate) enum Failed {
    Timeout,
    TooLarge,
    /// The database refused the statement, and says why.
    SqlError {
        #[serde(default, deserialize_with = "message")]
        message: String,
    },
    Unavailable,
}

/// Whatever else a runner sends for a message, it is none.
fn message<'de, D: Deserializer<'de>>(from: D) -> Result<String, D::Error> {
    let said = serde_json::Value::deserialize(from)?;
    Ok(one_line(said.as_str().unwrap_or_default(), MESSAGE))
}

impl<'de, T: DeserializeOwned> Deserialize<'de> for Reply<T> {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Error {
            error: Failed,
        }
        let said = Box::<RawValue>::deserialize(from)?;
        if let Ok(Error { error }) = serde_json::from_str(said.get()) {
            return Ok(Self(Err(error)));
        }
        serde_json::from_str(said.get()).map(|answer| Self(Ok(answer))).map_err(D::Error::custom)
    }
}

/// What is in the database, for its owner.
#[derive(Debug, Deserialize)]
#[serde(try_from = "SaidContents")]
pub(super) struct Contents {
    pub tables: Vec<Table>,
    pub bytes: i64,
    /// `false` until something needs the database for the first time.
    pub present: bool,
}

#[derive(Debug, Serialize)]
pub(super) struct Table {
    name: String,
    columns: Vec<Column>,
    /// As the database estimates it; -1 while it did not.
    rows: i64,
    bytes: i64,
}

const TABLES: usize = 1000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SaidContents {
    tables: Vec<SaidTable>,
    bytes: f64,
    #[serde(default = "yes")]
    present: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SaidTable {
    name: String,
    columns: Vec<Column>,
    rows: f64,
    bytes: f64,
}

pub(super) fn yes() -> bool {
    true
}

impl TryFrom<SaidContents> for Contents {
    type Error = String;

    fn try_from(SaidContents { tables, bytes, present }: SaidContents) -> Result<Self, String> {
        if tables.len() > TABLES {
            return Err(format!("at most {TABLES} tables"));
        }
        let count = |number: f64, least: f64| if number >= least { Ok(number.round() as i64) } else { Err("a number of rows or bytes is none") };
        let table = |SaidTable { name, columns, rows, bytes }| {
            if name.is_empty() || units(&name) > NAME || columns.len() > COLUMNS {
                return Err(format!("a table has a name of at most {NAME} characters, and at most {COLUMNS} columns"));
            }
            Ok(Table { name, columns, rows: count(rows, -1.0)?, bytes: count(bytes, 0.0)? })
        };
        Ok(Self { tables: tables.into_iter().map(table).collect::<Result<_, _>>()?, bytes: count(bytes, 0.0)?, present })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn rows(answer: &Value) -> Option<Rows> {
        let reply: Reply<Rows> = serde_json::from_str(&answer.to_string()).ok()?;
        Some(reply.0.unwrap())
    }

    fn nested(times: usize) -> Value {
        (0..times).fold(json!("[{"), |value, _| json!([value]))
    }

    #[test]
    fn an_answer_has_as_many_values_in_a_row_as_columns() {
        let good =
            json!({ "columns": [{ "name": "week", "type": "date" }, { "name": "km", "type": "float8" }], "rows": [["2026-11-16", 42.5], [null, nested(32)]], "more": false });
        assert_eq!(json!(rows(&good).unwrap()), good);
        let with = |name: &str, what: Value| {
            let mut answer = good.clone();
            answer[name] = what;
            answer
        };
        for bad in [
            with("rows", json!([["2026-11-16"]])),
            with("rows", json!([[1, nested(33)]])),
            with("rows", json!([{ "week": 1 }])),
            with("rows", json!(vec![json!([1, 2]); ROWS + 1])),
            with("more", json!("no")),
            with("sql", json!("select")),
            with("columns", json!([{ "name": "week", "type": "date" }, { "name": "k".repeat(129), "type": "float8" }])),
            with("columns", json!([{ "name": "week", "type": "date" }, { "name": "km", "type": "float8", "size": 8 }])),
            json!({ "columns": vec![json!({ "name": "a", "type": "b" }); 501], "rows": [], "more": false }),
            json!([]),
        ] {
            assert!(rows(&bad).is_none(), "{}", &bad.to_string()[..60.min(bad.to_string().len())]);
        }
    }

    #[test]
    fn an_error_has_a_code_and_the_databases_words_on_one_line() {
        let error = |error: Value| serde_json::from_str::<Reply<Rows>>(&json!({ "error": error }).to_string()).ok().map(|reply| reply.0.unwrap_err());
        assert!(matches!(error(json!({ "code": "sql_error", "message": "no such\ntable" })), Some(Failed::SqlError { message }) if message == "no such table"));
        assert!(matches!(error(json!({ "code": "sql_error" })), Some(Failed::SqlError { message }) if message.is_empty()));
        assert!(matches!(error(json!({ "code": "timeout", "message": 7 })), Some(Failed::Timeout)));
        assert!(error(json!({ "code": "other" })).is_none() && error(json!("timeout")).is_none());
        assert!(serde_json::from_str::<Reply<Rows>>(r#"{"error":{"code":"timeout"},"rows":[]}"#).is_err());
    }

    #[test]
    fn what_is_in_the_database_has_names_and_numbers() {
        let read =
            |rows: Value, bytes: Value| serde_json::from_value::<Contents>(json!({ "tables": [{ "name": "weekly", "columns": [], "rows": rows, "bytes": 8192 }], "bytes": bytes }));
        let contents = read(json!(-1), json!(8192.4)).unwrap();
        assert_eq!((contents.tables[0].rows, contents.bytes, contents.present), (-1, 8192, true));
        assert!(read(json!(-2), json!(0)).is_err() && read(json!(0), json!(-1)).is_err());
    }
}

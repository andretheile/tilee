use rusqlite::ToSql;
use rusqlite::types::{Assign, FromSql, FromSqlError, FromSqlResult, ValueRef};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;

/// JSON that a file holds and an answer passes on, as it was given.
#[derive(Debug, Serialize, Deserialize)]
#[serde(transparent)]
pub(super) struct Json(Box<RawValue>);

impl Json {
    pub fn text(&self) -> &str {
        self.0.get()
    }
}

impl From<Box<RawValue>> for Json {
    fn from(raw: Box<RawValue>) -> Self {
        Self(raw)
    }
}

impl ToSql for Json {
    fn to_sql(&self, to: Assign<'_>) -> rusqlite::Result<()> {
        self.text().to_sql(to)
    }
}

impl FromSql for Json {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        RawValue::from_string(value.as_str()?.to_owned()).map(Self).map_err(|error| FromSqlError::Other(Box::new(error)))
    }
}

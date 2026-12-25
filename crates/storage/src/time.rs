use rusqlite::ToSql;
use rusqlite::types::{Assign, FromSql, FromSqlError, FromSqlResult, ValueRef};
use tilee_clock::{NoTime, Time};

/// A moment in a file that has it as text, which sorts as moments do.
#[derive(Clone, Copy, Debug)]
pub struct Text(pub Time);

impl ToSql for Text {
    fn to_sql(&self, to: Assign<'_>) -> rusqlite::Result<()> {
        self.0.to_string().to_sql(to)
    }
}

impl FromSql for Text {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        value.as_str()?.parse().map(Self).map_err(|error: NoTime| FromSqlError::Other(Box::new(error)))
    }
}

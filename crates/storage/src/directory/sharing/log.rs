use rusqlite::params;
use serde::Serialize;
use serde_json::{Value, json};

use crate::directory::Everyone;
use crate::error::Result;
use crate::time::Text;

/// How many lines are kept of an account.
const LINES: i64 = 200;

/// A sentence for a person: a code of the hub's sentences (`crates/rules/src/said/hub.rs`), with its values.
#[derive(Debug, Serialize)]
pub struct Said {
    code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    values: Option<Value>,
}

impl Said {
    pub fn code(code: &str) -> Self {
        Self { code: code.to_owned(), values: None }
    }

    pub fn list(code: &str, list: &str) -> Self {
        Self { code: code.to_owned(), values: Some(json!({ "list": list })) }
    }
}

#[derive(Debug, Serialize)]
pub struct Line {
    pub at: String,
    pub tile: String,
    /// What it says in English, where no code does.
    pub text: String,
    pub said: Option<Value>,
}

/// What a change of the sharing answers, with the codes of the lines it wrote in the owner's log.
#[derive(Debug, Serialize)]
struct Logged<T> {
    answer: T,
    logged: Vec<String>,
}

impl Everyone<'_> {
    /// The newest lines about the owner's sharing, the last one first.
    pub fn log(&self, owner: &str) -> Result<Vec<Line>> {
        let mut lines = self.db.prepare_cached("SELECT at, widget, change, said FROM share_log WHERE owner_id = ? ORDER BY id DESC LIMIT ?")?;
        let lines = lines.query_map(params![owner, LINES], |row| {
            let said: Option<String> = row.get(3)?;
            Ok(Line { at: row.get(0)?, tile: row.get(1)?, text: row.get(2)?, said: said.and_then(|said| serde_json::from_str(&said).ok()) })
        })?;
        Ok(lines.collect::<rusqlite::Result<_>>()?)
    }

    /// Adds a line, within the change it tells of.
    pub(super) fn note(&self, owner: &str, tile: &str, said: &Said) -> Result<()> {
        let mut add = self.db.prepare_cached("INSERT INTO share_log (owner_id, at, widget, change, said) VALUES (?, ?, ?, '', ?)")?;
        add.execute(params![owner, Text(self.now), tile, serde_json::to_string(said)?])?;
        let mut forget =
            self.db.prepare_cached("DELETE FROM share_log WHERE owner_id = ?1 AND id NOT IN (SELECT id FROM share_log WHERE owner_id = ?1 ORDER BY id DESC LIMIT ?2)")?;
        forget.execute(params![owner, LINES])?;
        self.logged.borrow_mut().push(said.code.clone());
        Ok(())
    }

    /// Adds a line about something that is kept elsewhere, such as the switch that lets a tile know its people. `code` is
    /// that of a sentence of the hub's.
    pub fn log_share(&self, owner: &str, tile: &str, code: &str) -> Result<()> {
        self.change(|| self.note(owner, tile, &Said::code(code)))
    }

    /// The codes of the lines that were written since this was asked last, for the server's monitoring.
    pub fn logged(&self) -> Vec<String> {
        self.logged.take()
    }

    /// The answer of a question that may have written such lines.
    pub(super) fn with_logged<T: Serialize>(&self, answer: T) -> serde_json::Result<String> {
        serde_json::to_string(&Logged { answer, logged: self.logged() })
    }

    /// A person as such a line names them. It goes with their account, by the handle.
    pub(super) fn said_of(&self, code: &str, person: &str) -> Result<Said> {
        let mut named = self.db.prepare_cached("SELECT name, handle FROM users WHERE id = ?")?;
        let values = named.query_one([person], |row| Ok(json!({ "name": row.get::<_, String>(0)?, "handle": row.get::<_, String>(1)? })))?;
        Ok(Said { code: code.to_owned(), values: Some(values) })
    }
}

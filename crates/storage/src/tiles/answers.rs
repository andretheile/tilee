//! The last answers of the tiles' queries, so that a board still shows something while its workspace
//! starts. They are a cache: they have a budget of their own, the oldest go first, and visitors' before the
//! owner's own.

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tilee_clock::Time;

use super::contents::{list, row_bytes};
use crate::error::Result;
use crate::question::Account;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewAnswer {
    pub tile: String,
    pub query: String,
    pub asker: Asker,
    /// The parameters it answers.
    pub key: String,
    /// The hash of the query's text.
    pub sql_hash: String,
    pub as_of: Time,
}

/// A tile's query and the hash of its text.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Query {
    pub tile: String,
    pub query: String,
    pub sql_hash: String,
}

/// Whose question it was: the owner's own board's, or a visitor's.
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Asker {
    Owner,
    Visitor,
}

impl Asker {
    fn name(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Visitor => "visitor",
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeptAnswer {
    pub as_of: Time,
}

impl Account<'_> {
    /// Keeps an answer, unless it is larger than all of them may be.
    pub fn keep_answer(&self, new: &NewAnswer, answer: &str) -> Result<bool> {
        let size = row_bytes(answer);
        if size > self.options.budgets.answers {
            return Ok(false);
        }
        self.file.change(|| {
            let (db, asker) = (self.db(), new.asker.name());
            let id = db
                .prepare_cached("INSERT OR REPLACE INTO answers (tile, query, asker, key, sql_hash, as_of, size, answer) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")?
                .insert(params![new.tile, new.query, asker, new.key, new.sql_hash, new.as_of, size, answer])?;
            db.prepare_cached(
                "DELETE FROM answers WHERE rowid IN (SELECT rowid FROM answers WHERE tile = ? AND query = ? AND asker = ? ORDER BY as_of DESC, key LIMIT -1 OFFSET ?)",
            )?
            .execute(params![new.tile, new.query, asker, self.options.budgets.answers_per_query])?;
            let mut bytes: i64 = db.prepare_cached("SELECT COALESCE(SUM(size), 0) FROM answers")?.query_one([], |row| row.get(0))?;
            if bytes > self.options.budgets.answers {
                let mut oldest = db.prepare_cached("SELECT rowid, size FROM answers WHERE rowid <> ? ORDER BY asker = 'owner', as_of, rowid")?;
                let oldest: Vec<(i64, i64)> = oldest.query_map([id], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
                for (id, size) in oldest {
                    if bytes > self.options.budgets.answers {
                        db.prepare_cached("DELETE FROM answers WHERE rowid = ?")?.execute([id])?;
                        bytes -= size;
                    }
                }
            }
            Ok(true)
        })
    }

    /// The newest answer for these parameters, whoever asked, while the query's text is the same.
    pub fn last_answer(&self, tile: &str, query: &str, key: &str, sql_hash: &str) -> Result<Option<(KeptAnswer, Option<String>)>> {
        let mut row = self.db().prepare_cached("SELECT as_of, answer FROM answers WHERE tile = ? AND query = ? AND key = ? AND sql_hash = ? ORDER BY as_of DESC LIMIT 1")?;
        Ok(row.query_one([tile, query, key, sql_hash], |row| Ok((KeptAnswer { as_of: row.get(0)? }, row.get(1)?))).optional()?)
    }

    /// Deletes the answers of every query that is not among these, and answers how many there were.
    pub fn keep_answers_only(&self, queries: &[Query]) -> Result<usize> {
        let there: Vec<String> = queries.iter().map(|Query { tile, query, sql_hash }| format!("{tile}\n{query}\n{sql_hash}")).collect();
        let mut gone = self.db().prepare_cached("DELETE FROM answers WHERE tile || char(10) || query || char(10) || sql_hash NOT IN (SELECT value FROM json_each(?))")?;
        Ok(gone.execute([list(&there)?])?)
    }
}

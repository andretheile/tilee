//! The handles of deleted accounts, and those of workspaces that are on machines.
//!
//! A handle is not given to somebody else as soon as its account is gone: people still know the old one by it, and
//! its workspace may still be on a machine. What is kept of a deleted account's handle is an HMAC of it.

use std::fmt;

use aws_lc_rs::hmac;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tilee_clock::Time;
use tilee_rules::addresses::RESERVED_HANDLES;

use super::Everyone;
use crate::error::Result;
use crate::time::Text;

/// A workspace that is on a machine, as that said last.
#[derive(Debug, PartialEq)]
pub struct ListedWorkspace {
    pub machine: String,
    pub reported_at: Option<String>,
}

/// A handle's HMAC, and when its account was deleted.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Retired {
    pub hash: String,
    pub retired_at: Time,
}

/// How long a deleted account's handle is nobody's.
const RETIRED_DAYS: i64 = 365;

/// Has the reserved handles as the table `reserved` of this connection.
pub(super) fn reserve(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TEMP TABLE reserved (handle TEXT PRIMARY KEY) WITHOUT ROWID, STRICT;")?;
    let mut reserve = db.prepare("INSERT INTO reserved VALUES (?)")?;
    for handle in RESERVED_HANDLES {
        reserve.execute([handle])?;
    }
    Ok(())
}

/// The key under which the handles of deleted accounts are kept, made of the server's secret.
#[derive(Clone, Copy)]
pub struct RetiredKey([u8; 32]);

impl RetiredKey {
    #[must_use]
    pub fn of(secret: &[u8]) -> Self {
        let key = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, secret), b"retired handles v1");
        Self(key.as_ref().try_into().expect("HMAC-SHA-256 has 32 bytes"))
    }

    fn hash(self, handle: &str) -> String {
        let hash = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, &self.0), handle.as_bytes());
        hash.as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
    }
}

impl fmt::Debug for RetiredKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("RetiredKey")
    }
}

impl Everyone<'_> {
    /// Whether the account of this handle was deleted, as far as that is still known.
    pub fn was_deleted(&self, handle: &str) -> Result<bool> {
        Ok(self.is_retired(handle)? || self.db.prepare_cached("SELECT 1 FROM workspace_removals WHERE handle = ?")?.exists([handle])?)
    }

    fn is_retired(&self, handle: &str) -> Result<bool> {
        let mut retired = self.db.prepare_cached("SELECT 1 FROM retired_handles WHERE hash = ? AND retired_at > ?")?;
        Ok(retired.exists(params![self.settings.retired.hash(handle), self.retired_since()])?)
    }

    /// Has it be nobody's for a while, as its account is deleted.
    pub fn retire(&self, handle: &str) -> Result<()> {
        let mut retire = self.db.prepare_cached("INSERT INTO retired_handles (hash, retired_at) VALUES (?, ?) ON CONFLICT DO UPDATE SET retired_at = excluded.retired_at")?;
        retire.execute(params![self.settings.retired.hash(handle), Text(self.now)])?;
        Ok(())
    }

    /// When the account whose handle this was, was deleted.
    pub fn retired_at(&self, handle: &str) -> Result<Option<String>> {
        let mut retired = self.db.prepare_cached("SELECT retired_at FROM retired_handles WHERE hash = ? AND retired_at > ?")?;
        Ok(retired.query_one(params![self.settings.retired.hash(handle), self.retired_since()], |row| row.get(0)).optional()?)
    }

    /// A handle that was retired before this can be had again.
    fn retired_since(&self) -> Text {
        Text(self.now.days_before(RETIRED_DAYS))
    }

    /// Adds the retired handles that a copy outside of the file has, and answers with all.
    pub fn keep_retired(&self, retired: &[Retired]) -> Result<Vec<Retired>> {
        self.change(|| {
            let mut keep = self.db.prepare_cached(
                "INSERT INTO retired_handles (hash, retired_at) SELECT ?1, ?2 WHERE ?2 > ?3 ON CONFLICT DO UPDATE SET retired_at = MAX(retired_at, excluded.retired_at)",
            )?;
            for Retired { hash, retired_at } in retired {
                keep.execute(params![hash, Text(*retired_at), self.retired_since()])?;
            }
            let mut all = self.db.prepare_cached("SELECT hash, retired_at FROM retired_handles WHERE retired_at > ? ORDER BY hash")?;
            let all = all.query_map([self.retired_since()], |row| Ok(Retired { hash: row.get(0)?, retired_at: row.get::<_, Text>(1)?.0 }))?;
            Ok(all.collect::<rusqlite::Result<_>>()?)
        })
    }

    /// Deletes those that can be had again.
    pub fn forget_retired(&self) -> Result<()> {
        self.db.execute("DELETE FROM retired_handles WHERE retired_at <= ?", [self.retired_since()])?;
        Ok(())
    }

    /// The machine that says that it has a workspace of this name.
    pub fn listed_workspace(&self, handle: &str) -> Result<Option<ListedWorkspace>> {
        let mut listed = self.db.prepare_cached("SELECT machine, reported_at FROM listed_workspaces WHERE handle = ? ORDER BY machine LIMIT 1")?;
        Ok(listed.query_one([handle], |row| Ok(ListedWorkspace { machine: row.get(0)?, reported_at: row.get(1)? })).optional()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Files have retired handles under this hash.
    #[test]
    fn a_retired_handle_has_the_hash_that_files_have() {
        let hash = RetiredKey::of(b"the server's secret").hash("anna");
        assert_eq!(hash, "c5c8e1e885c3ccc830703d6e23abab43ae8ee51425e67fbab22a08d82610c486");
    }
}

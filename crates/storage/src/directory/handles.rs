//! Which handles a new account may have.
//!
//! A handle is not given to somebody else as soon as its account is gone: people still know the old one by it, and
//! its workspace may still be on a machine. What is kept of a deleted account's handle is an HMAC of it.

use std::fmt;

use aws_lc_rs::hmac;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Deserializer, Serialize, de};
use tilee_rules::addresses::{Handle, RESERVED_HANDLES};

use super::Everyone;
use super::refusal::Refusal;
use crate::error::Result;
use crate::time::Text;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Question {
    /// Why no new account can have a handle, or null where one can. `invite`, the hash of an invitation's code, may
    /// be for this very handle.
    Problem { handle: String, invite: Option<String>, listed: bool },
    /// Whether a handle was an account's that was deleted in the last twelve months.
    IsRetired { handle: String },
    /// The machine that says that it has a workspace of this name.
    Listed { handle: String },
}

/// A workspace that is on a machine, as that said last.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListedWorkspace {
    pub machine: String,
    pub reported_at: Option<String>,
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

/// From the server's secret as its file has it, in hexadecimal.
impl<'de> Deserialize<'de> for RetiredKey {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        let hex = String::deserialize(deserializer)?;
        let secret: Option<Vec<u8>> = hex.as_bytes().chunks(2).map(|byte| u8::from_str_radix(str::from_utf8(byte).ok().filter(|byte| byte.len() == 2)?, 16).ok()).collect();
        secret.map(|secret| Self::of(&secret)).ok_or_else(|| de::Error::custom("the secret is not hexadecimal"))
    }
}

impl fmt::Debug for RetiredKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("RetiredKey")
    }
}

impl Everyone<'_> {
    pub(super) fn answer_handles(&self, question: Question) -> Result<String> {
        Ok(match question {
            Question::Problem { handle, invite, listed } => serde_json::to_string(&self.handle_problem(&handle, invite.as_deref(), listed)?),
            Question::IsRetired { handle } => serde_json::to_string(&self.is_retired(&handle)?),
            Question::Listed { handle } => serde_json::to_string(&self.listed_workspace(&handle)?),
        }?)
    }

    /// Why no new account can have a handle. The one that an open invitation is for is taken, but not for that
    /// invitation (`invite`). So is that of a workspace that a machine still has, so that a new account never meets
    /// what another left there: only an invitation for this very handle and an administrator (`listed`) can say that
    /// the workspace is the new account's own.
    pub fn handle_problem(&self, handle: &str, invite: Option<&str>, listed: bool) -> Result<Option<Refusal>> {
        match Handle::try_from(handle) {
            Err(_) => return Ok(Some(Refusal::Invalid)),
            Ok(handle) if !handle.is_for_accounts() => return Ok(Some(Refusal::Reserved)),
            Ok(_) => {}
        }
        let mut taken = self.db.prepare_cached(
            "WITH invited AS (SELECT hash FROM invites WHERE handle = ?1 AND used_at IS NULL AND withdrawn_at IS NULL AND expires_at > ?2)
             SELECT EXISTS (SELECT 1 FROM users WHERE handle = ?1)
               OR EXISTS (SELECT 1 FROM account_deletions WHERE handle = ?1)
               OR EXISTS (SELECT 1 FROM workspace_removals WHERE handle = ?1)
               OR EXISTS (SELECT 1 FROM invited WHERE hash IS NOT ?3)
               OR NOT (?4 OR EXISTS (SELECT 1 FROM invited WHERE hash = ?3)) AND EXISTS (SELECT 1 FROM listed_workspaces WHERE handle = ?1)",
        )?;
        let taken = taken.query_one(params![handle, Text(self.now), invite, listed], |row| row.get(0))? || self.is_retired(handle)?;
        Ok(taken.then_some(Refusal::Taken))
    }

    /// Whether the account of this handle was deleted, as far as that is still known.
    pub fn was_deleted(&self, handle: &str) -> Result<bool> {
        Ok(self.is_retired(handle)? || self.db.prepare_cached("SELECT 1 FROM workspace_removals WHERE handle = ?")?.exists([handle])?)
    }

    fn is_retired(&self, handle: &str) -> Result<bool> {
        let mut retired = self.db.prepare_cached("SELECT 1 FROM retired_handles WHERE hash = ? AND retired_at > ?")?;
        Ok(retired.exists(params![self.settings.retired.hash(handle), self.retired_since()])?)
    }

    pub(super) fn retire(&self, handle: &str) -> Result<()> {
        let mut retire = self.db.prepare_cached("INSERT INTO retired_handles (hash, retired_at) VALUES (?, ?) ON CONFLICT DO UPDATE SET retired_at = excluded.retired_at")?;
        retire.execute(params![self.settings.retired.hash(handle), Text(self.now)])?;
        Ok(())
    }

    /// When the account whose handle this was, was deleted.
    pub(super) fn retired_at(&self, handle: &str) -> Result<Option<String>> {
        let mut retired = self.db.prepare_cached("SELECT retired_at FROM retired_handles WHERE hash = ? AND retired_at > ?")?;
        Ok(retired.query_one(params![self.settings.retired.hash(handle), self.retired_since()], |row| row.get(0)).optional()?)
    }

    /// A handle that was retired before this can be had again.
    pub(super) fn retired_since(&self) -> Text {
        Text(self.now.days_before(RETIRED_DAYS))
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
        let hash = "c5c8e1e885c3ccc830703d6e23abab43ae8ee51425e67fbab22a08d82610c486";
        assert_eq!(RetiredKey::of(b"the server's secret").hash("anna"), hash);
        let settings: crate::Settings = serde_json::from_str(r#"{"pages":false,"secret":"74686520736572766572277320736563726574"}"#).unwrap();
        assert_eq!(settings.retired.hash("anna"), hash);
        for secret in ["7", "747", "7é", "zz"] {
            assert!(serde_json::from_value::<RetiredKey>(serde_json::json!(secret)).is_err(), "{secret}");
        }
    }
}

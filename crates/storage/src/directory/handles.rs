//! Which handles a new account may have.
//!
//! A handle is not given to somebody else as soon as its account is gone: people still know the old one by it, and
//! its workspace may still be on a machine. What is kept of a deleted account's handle is an HMAC of it.

use std::fmt;

use aws_lc_rs::hmac;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Deserializer, Serialize, de};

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
pub struct Listed {
    machine: String,
    reported_at: Option<String>,
}

/// The handles that nobody can take, besides those shorter than three letters: the server has something of its own
/// at such an address, or it is what a part of it is called. An account that has one keeps it, without a page.
const RESERVED: &[&str] = &[
    "api",
    "p",
    "s",
    "w",
    "a",
    "assets",
    "invite",
    "reset",
    "shared",
    "lists",
    "widget",
    "settings",
    "library",
    "explore",
    "admin",
    "login",
    "logout",
    "about",
    "help",
    "static",
    "favicon.ico",
    "robots.txt",
    "local",
    "welcome",
    "forgot",
    "privacy",
    "hub",
    "embed",
    "provisioner",
    "workspace",
    "board",
    "traefik",
    "gallery",
    "signup",
    "hilfe",
    "imprint",
    "impressum",
    "terms",
    "nutzungsbedingungen",
];

/// The names that pass for the server, whoever runs it, or the product. An account that has one keeps it.
const SERVERS: &[&str] = &[
    "administrator",
    "root",
    "support",
    "security",
    "abuse",
    "info",
    "postmaster",
    "hostmaster",
    "webmaster",
    "tilee",
    "www",
    "app",
    "status",
    "team",
    "staff",
    "official",
    "register",
    "join",
    "mail",
    "noreply",
    "no-reply",
    "contact",
    "legal",
    "system",
    "operator",
    "moderator",
    // The addresses of the apps with access begin with these.
    "oauth",
    "mcp",
];

/// How long a deleted account's handle is nobody's.
const RETIRED_DAYS: i64 = 365;

/// Has the reserved handles as the table `reserved` of this connection.
pub(super) fn reserve(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TEMP TABLE reserved (handle TEXT PRIMARY KEY) WITHOUT ROWID, STRICT;")?;
    let mut reserve = db.prepare("INSERT INTO reserved VALUES (?)")?;
    for handle in RESERVED {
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

fn is_handle(text: &str) -> bool {
    let is_letter = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    text.len() <= 40 && text.bytes().next().is_some_and(is_letter) && text.bytes().all(|byte| is_letter(byte) || byte == b'_' || byte == b'-')
}

/// Whether a handle reads as an account's lasting number.
fn is_number(handle: &str) -> bool {
    handle.len() == 15 && !handle.starts_with('0') && handle.bytes().all(|byte| byte.is_ascii_digit())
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
    pub(super) fn handle_problem(&self, handle: &str, invite: Option<&str>, listed: bool) -> Result<Option<Refusal>> {
        if !is_handle(handle) {
            return Ok(Some(Refusal::Invalid));
        }
        if handle.len() < 3 || RESERVED.contains(&handle) || SERVERS.contains(&handle) || is_number(handle) {
            return Ok(Some(Refusal::Reserved));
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

    fn listed_workspace(&self, handle: &str) -> Result<Option<Listed>> {
        let mut listed = self.db.prepare_cached("SELECT machine, reported_at FROM listed_workspaces WHERE handle = ? ORDER BY machine LIMIT 1")?;
        Ok(listed.query_one([handle], |row| Ok(Listed { machine: row.get(0)?, reported_at: row.get(1)? })).optional()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_reserved_handles_are_those_of_every_part() {
        let cases: serde_json::Value = serde_json::from_str(include_str!("../../../../docs/test-vectors/handles.json")).unwrap();
        let mut reserved = RESERVED.to_vec();
        reserved.sort_unstable();
        assert_eq!(serde_json::json!(reserved), cases["reserved"]);
    }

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

    #[test]
    fn a_handle_begins_with_a_letter_or_digit() {
        for handle in ["a", "anna", "0anna", "an-na_1", &"a".repeat(40)] {
            assert!(is_handle(handle), "{handle}");
        }
        for handle in ["", "-anna", "_anna", "Anna", "änna", "an na", "an.na", &"a".repeat(41)] {
            assert!(!is_handle(handle), "{handle}");
        }
    }
}

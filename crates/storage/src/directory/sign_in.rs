//! Who a request comes from: a person's session in a browser, or the token of an account's workspace. Both are
//! kept, and asked for, by their SHA-256 alone.

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::Everyone;
use super::people::Profile;
use crate::error::Result;
use crate::time::{Text, Time};

const HOUR: i64 = 60 * 60_000;
/// A session ends this long after its last use.
const SESSION: i64 = 30 * 24 * HOUR;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum Question {
    Start { person: String, session: String },
    SignedIn { session: String },
    Acts { session: String },
    ActAs { session: String, account: Option<String> },
    End { session: String },
    ForgetEnded,
    Token { token: String, answering: bool },
    Holds { account: String, token: String, answering: bool },
}

/// Whom a session signs in.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedIn {
    pub person: Profile,
    /// The page account it acts for, while the person manages it.
    pub acting_as: Option<Profile>,
    /// Its use was noted, at most once an hour: the browser is to keep it as long again.
    pub renewed: bool,
}

/// Whom a session acts for: the ids of the person, and of the account, which is the person's or a page account.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Acts {
    pub person: String,
    pub account: String,
}

/// Whose a workspace's token is.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenOf {
    pub account: String,
    /// It is one that the person made, and this is the first time it is used.
    pub first_use: bool,
}

/// A session as it is found: of a person who is served, and used in time or not.
struct Found {
    last_used: Time,
    acting: bool,
    person: Profile,
    acting_as: Option<Profile>,
}

/// A session with its person and the page account it acts for, if the person still manages that.
const FIND: &str = "
SELECT s.last_used_at, s.acting_as IS NOT NULL,
  p.id, p.handle, p.name, p.created_at, p.kind, p.workspace_mode, a.id, a.handle, a.name, a.created_at, a.kind, a.workspace_mode
FROM sessions s
JOIN standing p ON p.id = s.user_id AND p.kind = 'person'
LEFT JOIN page_managers m ON m.account_id = s.acting_as AND m.manager_id = p.id
LEFT JOIN standing a ON a.id = m.account_id AND a.kind = 'page'
WHERE s.hash = ?";

/// Whether an account's workspace may still answer what it is asked at the beginning of the account's deletion,
/// to sign its programs out. That of an account an administrator suspended may not.
const ANSWERING: &str = "u.suspended_at IS NULL AND EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id AND d.step IN ('marked', 'logout'))";

impl Everyone<'_> {
    pub(super) fn answer_sign_in(&self, question: Question) -> Result<String> {
        Ok(match question {
            Question::Start { person, session } => serde_json::to_string(&self.start_session(&person, &session)?),
            Question::SignedIn { session } => serde_json::to_string(&self.signed_in(&session)?),
            Question::Acts { session } => serde_json::to_string(&self.acts(&session)?),
            Question::ActAs { session, account } => serde_json::to_string(&self.act_as(&session, account.as_deref())?),
            Question::End { session } => serde_json::to_string(&self.end_session(&session)?),
            Question::ForgetEnded => serde_json::to_string(&self.forget_ended_sessions()?),
            Question::Token { token, answering } => serde_json::to_string(&self.token(&token, answering)?),
            Question::Holds { account, token, answering } => serde_json::to_string(&self.holds(&account, &token, answering)?),
        }?)
    }

    /// Starts a session. False for whoever cannot sign in: a page account, whose managers act for it, or an account
    /// that is not served.
    fn start_session(&self, person: &str, session: &str) -> Result<bool> {
        let mut start =
            self.db.prepare_cached("INSERT INTO sessions (hash, user_id, created_at, last_used_at) SELECT ?1, id, ?3, ?3 FROM standing WHERE id = ?2 AND kind = 'person'")?;
        Ok(start.execute(params![session, person, Text(self.now)])? > 0)
    }

    /// Whom a session signs in, which counts as a use of it.
    pub fn signed_in(&self, session: &str) -> Result<Option<SignedIn>> {
        let Some(found) = self.session(session)? else { return Ok(None) };
        let renewed = found.last_used.0 <= self.now.0 - HOUR;
        if renewed {
            self.db.prepare_cached("UPDATE sessions SET last_used_at = ? WHERE hash = ?")?.execute(params![Text(self.now), session])?;
        }
        if found.acting && found.acting_as.is_none() {
            self.act_as(session, None)?;
        }
        Ok(Some(SignedIn { person: found.person, acting_as: found.acting_as, renewed }))
    }

    /// Whom a session acts for right now, which counts as no use of it.
    pub fn acts(&self, session: &str) -> Result<Option<Acts>> {
        Ok(self.session(session)?.map(|Found { person, acting_as, .. }| Acts { account: acting_as.map_or_else(|| person.id.clone(), |page| page.id), person: person.id }))
    }

    fn session(&self, session: &str) -> Result<Option<Found>> {
        let found = self
            .db
            .prepare_cached(FIND)?
            .query_one([session], |row| {
                let acting_as = row.get::<_, Option<String>>(8)?.map(|_| Profile::read(row, 8)).transpose()?;
                Ok(Found { last_used: row.get::<_, Text>(0)?.0, acting: row.get(1)?, person: Profile::read(row, 2)?, acting_as })
            })
            .optional()?;
        Ok(found.filter(|found| found.last_used.0 > self.now.0 - SESSION))
    }

    /// Makes a session act for a page account that its person manages, or for the person again. False, and nothing
    /// changes, where the person does not manage it, or there is no such session.
    fn act_as(&self, session: &str, account: Option<&str>) -> Result<bool> {
        let mut act = self.db.prepare_cached(
            "UPDATE sessions SET acting_as = ?2 WHERE hash = ?1 AND (?2 IS NULL OR EXISTS (
               SELECT 1 FROM page_managers m JOIN standing a ON a.id = m.account_id AND a.kind = 'page' WHERE m.account_id = ?2 AND m.manager_id = user_id))",
        )?;
        Ok(act.execute(params![session, account])? > 0)
    }

    fn end_session(&self, session: &str) -> Result<bool> {
        Ok(self.db.prepare_cached("DELETE FROM sessions WHERE hash = ?")?.execute([session])? > 0)
    }

    /// Deletes the sessions that ended by themselves, and says how many there were.
    fn forget_ended_sessions(&self) -> Result<usize> {
        Ok(self.db.execute("DELETE FROM sessions WHERE last_used_at <= ?", [Text(Time(self.now.0 - SESSION))])?)
    }

    /// The account whose workspace has this token, which counts as a use of it. `answering`: also one that may only
    /// answer now ([`ANSWERING`]).
    pub fn token(&self, token: &str, answering: bool) -> Result<Option<TokenOf>> {
        let Some(account) = self.account_of(token, answering)? else { return Ok(None) };
        const FIRST: &str = "own = 1 AND first_used_at IS NULL";
        // Asked first, as nearly every use is a further one, and a write waits for others.
        let first_use = self.db.prepare_cached(&format!("SELECT 1 FROM workspace_tokens WHERE hash = ? AND {FIRST}"))?.exists([token])?
            && self.db.execute(&format!("UPDATE workspace_tokens SET first_used_at = ? WHERE hash = ? AND {FIRST}"), params![Text(self.now), token])? > 0;
        Ok(Some(TokenOf { account, first_use }))
    }

    /// Whether this is still the token of the account's workspace, for a runner that stays connected.
    pub fn holds(&self, account: &str, token: &str, answering: bool) -> Result<bool> {
        Ok(self.account_of(token, answering)?.is_some_and(|of| of == account))
    }

    fn account_of(&self, token: &str, answering: bool) -> Result<Option<String>> {
        let mut account = self.db.prepare_cached(&format!(
            "SELECT u.id FROM workspace_tokens t JOIN users u ON u.id = t.user_id
             WHERE t.hash = ?1 AND (EXISTS (SELECT 1 FROM standing s WHERE s.id = u.id) OR (?2 AND {ANSWERING}))"
        ))?;
        Ok(account.query_one(params![token, answering], |row| row.get(0)).optional()?)
    }
}

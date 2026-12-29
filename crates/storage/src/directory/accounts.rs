//! Of each account who it is, what it chose, and whether it is served.

use std::sync::Arc;

use rusqlite::{OptionalExtension, params};
use tilee_clock::Time;
use tilee_rules::Language;

use super::Everyone;
use super::people::Profile;
use super::refusal::{Outcome, Refusal};
use crate::error::Result;
use crate::time::Text;

/// Whether an account is there, and served.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum State {
    Unknown,
    Served,
    /// By an administrator; or it is a page account of which no manager is served.
    Suspended,
    /// Its deletion has begun, and it is still there.
    Deleting,
    /// It is not there any longer, but its deletion is not done.
    Deleted,
}

/// An account in the list of all.
#[derive(Debug)]
pub struct Listed {
    pub account: Profile,
    pub has_token: bool,
    /// When its workspace was last there.
    pub last_seen: Option<String>,
}

/// How many accounts there are, without those that are being deleted: their places are free already.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Count {
    /// Persons and page accounts.
    pub accounts: i64,
    pub persons: i64,
}

#[derive(Debug, PartialEq)]
pub struct Choices {
    pub language: Option<String>,
    pub timezone: Option<String>,
    /// The terms of use that the person accepted last.
    pub terms: Option<Terms>,
    pub has_password: bool,
    /// The person may use the builder. For a page account that depends on who acts for it.
    pub builder: bool,
}

#[derive(Debug, PartialEq)]
pub struct Terms {
    pub hash: String,
    pub at: String,
}

/// The address that a person proved is theirs.
#[derive(Debug)]
pub struct Address {
    /// As it is compared.
    pub lookup: String,
    /// As it was typed, which mails go to.
    pub display: String,
}

const PROFILE: &str = Profile::COLUMNS;

impl Everyone<'_> {
    pub fn account(&self, id: &str) -> Result<Option<Profile>> {
        let mut account = self.db.prepare_cached(&format!("SELECT {PROFILE} FROM users WHERE id = ?"))?;
        Ok(account.query_one([id], |row| Profile::read(row, 0)).optional()?)
    }

    pub(super) fn person(&self, id: &str) -> Result<Option<Profile>> {
        Ok(self.account(id)?.filter(Profile::is_person))
    }

    pub fn called(&self, handle: &str) -> Result<Option<Profile>> {
        let mut account = self.db.prepare_cached(&format!("SELECT {PROFILE} FROM users WHERE handle = ?"))?;
        Ok(account.query_one([handle], |row| Profile::read(row, 0)).optional()?)
    }

    /// Every account, by its handle.
    pub fn accounts(&self) -> Result<Vec<Listed>> {
        let mut accounts = self.db.prepare(&format!(
            "SELECT {PROFILE}, EXISTS (SELECT 1 FROM workspace_tokens t WHERE t.user_id = u.id), (SELECT s.last_seen_at FROM workspace_state s WHERE s.user_id = u.id)
             FROM users u ORDER BY handle"
        ))?;
        let accounts = accounts.query_map([], |row| Ok(Listed { account: Profile::read(row, 0)?, has_token: row.get(6)?, last_seen: row.get(7)? }))?;
        Ok(accounts.collect::<rusqlite::Result<_>>()?)
    }

    /// The page accounts that a person manages, by their names.
    pub fn managed_by(&self, person: &str) -> Result<Vec<Profile>> {
        let mut managed = self.db.prepare_cached(&format!(
            "SELECT {PROFILE} FROM users WHERE kind = 'page' AND id IN (SELECT account_id FROM page_managers WHERE manager_id = ?) ORDER BY name COLLATE NOCASE, handle"
        ))?;
        let managed = managed.query_map([person], |row| Profile::read(row, 0))?;
        Ok(managed.collect::<rusqlite::Result<_>>()?)
    }

    /// What an account is called, also while it is being deleted.
    pub fn handle(&self, id: &str) -> Result<Option<String>> {
        let mut handle = self.db.prepare_cached("SELECT handle FROM users WHERE id = ?1 UNION ALL SELECT handle FROM account_deletions WHERE user_id = ?1 LIMIT 1")?;
        Ok(handle.query_one([id], |row| row.get(0)).optional()?)
    }

    pub fn state(&self, id: &str) -> Result<State> {
        let mut state = self.db.prepare_cached(
            "SELECT EXISTS (SELECT 1 FROM users WHERE id = ?1), EXISTS (SELECT 1 FROM account_deletions WHERE user_id = ?1), EXISTS (SELECT 1 FROM standing WHERE id = ?1)",
        )?;
        let (is_there, deleting, served) = state.query_one([id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
        Ok(match (is_there, deleting) {
            (true, true) => State::Deleting,
            (false, true) => State::Deleted,
            (false, false) => State::Unknown,
            (true, false) if served => State::Served,
            (true, false) => State::Suspended,
        })
    }

    pub fn count(&self) -> Result<Count> {
        let mut count = self.db.prepare_cached(
            "SELECT COUNT(*), COUNT(CASE WHEN kind <> 'page' THEN 1 END) FROM users u WHERE NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id)",
        )?;
        Ok(count.query_one([], |row| Ok(Count { accounts: row.get(0)?, persons: row.get(1)? }))?)
    }

    /// Calls an account by another name.
    pub fn rename(&self, account: &str, name: &str) -> Result<()> {
        self.db.prepare_cached("UPDATE users SET name = ? WHERE id = ?")?.execute([name, account])?;
        Ok(())
    }

    /// What an account has set, or is allowed.
    pub fn choices(&self, account: &str) -> Result<Option<Choices>> {
        let mut choices =
            self.db.prepare_cached("SELECT language, timezone, terms_hash, terms_accepted_at, password <> '', kind = 'page' OR builder_off_at IS NULL FROM users WHERE id = ?")?;
        let choices = choices.query_one([account], |row| {
            let terms: Option<String> = row.get(2)?;
            Ok(Choices {
                language: row.get(0)?,
                timezone: row.get(1)?,
                terms: terms.map(|hash| Ok::<_, rusqlite::Error>(Terms { hash, at: row.get(3)? })).transpose()?,
                has_password: row.get(4)?,
                builder: row.get(5)?,
            })
        });
        Ok(choices.optional()?)
    }

    /// The language an account reads, which is English until it chose one.
    pub fn language(&self, account: &str) -> Result<Language> {
        let mut language = self.db.prepare_cached("SELECT language FROM users WHERE id = ?")?;
        let language: Option<Option<String>> = language.query_one([account], |row| row.get(0)).optional()?;
        Ok(language.flatten().and_then(|language| language.parse().ok()).unwrap_or_default())
    }

    /// The time zone an account lives in, which is UTC until it chose one.
    pub fn timezone(&self, account: &str) -> Result<String> {
        let mut timezone = self.db.prepare_cached("SELECT timezone FROM users WHERE id = ?")?;
        let timezone: Option<Option<String>> = timezone.query_one([account], |row| row.get(0)).optional()?;
        Ok(timezone.flatten().unwrap_or_else(|| "UTC".to_owned()))
    }

    /// Chooses the language of an account; with `first` only while it has none.
    pub fn set_language(&self, account: &str, language: &str, first: bool) -> Result<()> {
        self.db.prepare_cached("UPDATE users SET language = ?2 WHERE id = ?1 AND NOT (?3 AND language IS NOT NULL)")?.execute(params![account, language, first])?;
        Ok(())
    }

    /// Chooses the time zone of an account, and says whether it is another one.
    pub fn set_timezone(&self, account: &str, timezone: &str) -> Result<bool> {
        Ok(self.db.prepare_cached("UPDATE users SET timezone = ?2 WHERE id = ?1 AND timezone IS NOT ?2")?.execute([account, timezone])? > 0)
    }

    /// The e-mail address of an account, if it has one.
    pub fn address(&self, account: &str) -> Result<Option<Address>> {
        let mut address = self.db.prepare_cached("SELECT address, display FROM account_addresses WHERE user_id = ?")?;
        Ok(address.query_one([account], |row| Ok(Address { lookup: row.get(0)?, display: row.get(1)? })).optional()?)
    }

    /// Puts these in the place of what the account chose, or of nothing.
    pub fn restore_choices(&self, account: &str, language: Option<Language>, timezone: Option<&str>) -> Result<()> {
        let mut choices = self.db.prepare_cached("UPDATE users SET language = ?2, timezone = ?3 WHERE id = ?1")?;
        choices.execute(params![account, language.map(Language::as_str), timezone])?;
        Ok(())
    }

    /// Accepts the terms of use whose text has this hash. False where the account is no person's.
    pub fn accept_terms(&self, person: &str, terms: &str) -> Result<bool> {
        let mut accept = self.db.prepare_cached("UPDATE users SET terms_hash = ?, terms_accepted_at = ? WHERE id = ? AND kind = 'person'")?;
        Ok(accept.execute(params![terms, Text(self.now), person])? > 0)
    }

    /// Whether a person's agents may build for them. The answer says whether that was otherwise before.
    pub fn set_builder(&self, person: &str, on: bool) -> Result<Outcome<bool>> {
        self.change(|| {
            let Some(account) = self.account(person)? else { return Ok(Err(Refusal::NotFound)) };
            if !account.is_person() {
                return Ok(Err(Refusal::NotAPerson));
            }
            let mut set = self.db.prepare_cached("UPDATE users SET builder_off_at = ?2 WHERE id = ?1 AND (builder_off_at IS NULL) = (?2 IS NOT NULL)")?;
            Ok(Ok(set.execute(params![person, (!on).then_some(Text(self.now))])? > 0))
        })
    }

    /// Whether an account may use the model that the server itself has.
    pub fn may_use_model(&self, account: &str) -> Result<bool> {
        let mut may = self.db.prepare_cached("SELECT model_given_at IS NOT NULL FROM users WHERE id = ?")?;
        let is_given: Option<bool> = may.query_one([account], |row| row.get(0)).optional()?;
        Ok(match is_given {
            Some(is_given) => is_given || !self.model_is_for_chosen()?,
            None => false,
        })
    }

    /// Whether only those accounts may use the server's model that an administrator gave it to.
    pub fn model_is_for_chosen(&self) -> Result<bool> {
        Ok(self.db.prepare_cached("SELECT model_for_chosen FROM hub_settings WHERE id = 1")?.query_one([], |row| row.get(0)).optional()?.unwrap_or(false))
    }

    /// Lets every account use the server's model, or those alone that an administrator gave it to. The answer says whether
    /// that was otherwise before.
    pub fn set_model_for_chosen(&self, on: bool) -> Result<bool> {
        Ok(self.db.execute("UPDATE hub_settings SET model_for_chosen = ?1 WHERE id = 1 AND model_for_chosen <> ?1", [on])? > 0)
    }

    /// Gives an account the server's model, or takes it back. The answer says whether that was otherwise before.
    pub fn give_model(&self, account: &str, on: bool) -> Result<Outcome<bool>> {
        self.change(|| {
            if self.account(account)?.is_none() {
                return Ok(Err(Refusal::NotFound));
            }
            let mut give = self.db.prepare_cached("UPDATE users SET model_given_at = ?2 WHERE id = ?1 AND (model_given_at IS NULL) = (?2 IS NOT NULL)")?;
            Ok(Ok(give.execute(params![account, on.then_some(Text(self.now))])? > 0))
        })
    }

    /// Suspending an account ends its sessions, and that others act for it. Nothing else of it is deleted. False when it
    /// was so already, or there is no such account.
    pub fn suspend(&self, account: &str, suspended: bool) -> Result<bool> {
        self.change(|| {
            if !suspended {
                return Ok(self.db.execute("UPDATE users SET suspended_at = NULL WHERE id = ? AND suspended_at IS NOT NULL", [account])? > 0);
            }
            let changed = self.db.execute("UPDATE users SET suspended_at = ? WHERE id = ? AND suspended_at IS NULL", params![Text(self.now), account])? > 0;
            self.db.execute("DELETE FROM sessions WHERE user_id = ?", [account])?;
            self.nobody_acts_for(account)?;
            Ok(changed)
        })
    }

    /// The accounts that were suspended at this moment or later and still are, each with when, the last one last.
    pub fn suspended_since(&self, moment: Time) -> Result<Vec<(Arc<str>, Time)>> {
        let mut suspended = self.db.prepare_cached("SELECT id, suspended_at FROM users WHERE suspended_at >= ? ORDER BY suspended_at")?;
        let suspended = suspended.query_map([Text(moment)], |row| Ok((row.get(0)?, row.get::<_, Text>(1)?.0)))?;
        Ok(suspended.collect::<rusqlite::Result<_>>()?)
    }
}

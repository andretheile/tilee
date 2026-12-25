//! Of each account who it is, what it chose, and whether it is served.

use std::sync::Arc;

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tilee_clock::Time;
use tilee_rules::Language;

use super::Everyone;
use super::people::Profile;
use super::refusal::{Outcome, Refusal};
use crate::error::Result;
use crate::time::Text;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Question {
    /// Who an account is.
    Account {
        id: String,
    },
    /// The account that has a handle.
    Called {
        handle: String,
    },
    /// The handle of an account, also while nothing but the deletion of it is left.
    Handle {
        id: String,
    },
    /// Whether an account is there, and served.
    State {
        id: String,
    },
    /// How many accounts there are.
    Count,

    Rename {
        account: String,
        name: String,
    },
    /// What an account chose, and what an administrator chose for it.
    Choices {
        account: String,
    },
    /// Chooses a language; with `first` only while the account has none.
    SetLanguage {
        account: String,
        language: String,
        first: bool,
    },
    /// Chooses a time zone, and says whether it is another one.
    SetTimezone {
        account: String,
        timezone: String,
    },
    /// Accepts the terms of use whose text has this hash.
    AcceptTerms {
        person: String,
        terms: String,
    },

    /// Lets a person use the builder or not, and says whether they could before.
    SetBuilder {
        person: String,
        on: bool,
    },
    /// Whether a new person may use the builder.
    BuilderForNew,
    SetBuilderForNew {
        on: bool,
    },
    /// Suspends an account or lifts that, and says whether it was otherwise before.
    Suspend {
        account: String,
        suspended: bool,
    },
}

/// Whether an account is there, and served.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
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

/// How many accounts there are, without those that are being deleted: their places are free already.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Count {
    /// Persons and page accounts.
    pub accounts: i64,
    pub persons: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Choices {
    pub language: Option<String>,
    pub timezone: Option<String>,
    /// The terms of use that the person accepted last.
    pub terms: Option<Terms>,
    pub has_password: bool,
    /// The person may use the builder. For a page account that depends on who acts for it.
    pub builder: bool,
}

#[derive(Debug, Serialize)]
pub struct Terms {
    pub hash: String,
    at: String,
}

/// The columns of [`Profile::read`].
pub(super) const PROFILE: &str = "id, handle, name, created_at, kind, workspace_mode";

impl Everyone<'_> {
    pub(super) fn answer_accounts(&self, question: Question) -> Result<String> {
        use Question::*;
        let json = match question {
            Account { id } => serde_json::to_string(&self.account(&id)?),
            Called { handle } => serde_json::to_string(&self.called(&handle)?),
            Handle { id } => serde_json::to_string(&self.handle(&id)?),
            State { id } => serde_json::to_string(&self.state(&id)?),
            Count => serde_json::to_string(&self.count()?),
            Rename { account, name } => serde_json::to_string(&self.rename(&account, &name)?),
            Choices { account } => serde_json::to_string(&self.choices(&account)?),
            SetLanguage { account, language, first } => serde_json::to_string(&self.set_language(&account, &language, first)?),
            SetTimezone { account, timezone } => serde_json::to_string(&self.set_timezone(&account, &timezone)?),
            AcceptTerms { person, terms } => serde_json::to_string(&self.accept_terms(&person, &terms)?),
            SetBuilder { person, on } => serde_json::to_string(&self.set_builder(&person, on)?),
            BuilderForNew => serde_json::to_string(&self.builder_for_new()?),
            SetBuilderForNew { on } => serde_json::to_string(&self.set_builder_for_new(on)?),
            Suspend { account, suspended } => serde_json::to_string(&self.suspend(&account, suspended)?),
        };
        Ok(json?)
    }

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

    pub(super) fn is_being_deleted(&self, id: &str) -> Result<bool> {
        Ok(self.db.prepare_cached("SELECT 1 FROM account_deletions WHERE user_id = ?")?.exists([id])?)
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

    /// Whether a new person may use the builder.
    pub fn builder_for_new(&self) -> Result<bool> {
        Ok(self.db.prepare_cached("SELECT new_builder_off = 0 FROM hub_settings WHERE id = 1")?.query_one([], |row| row.get(0)).optional()?.unwrap_or(true))
    }

    pub fn set_builder_for_new(&self, on: bool) -> Result<()> {
        self.db.execute("UPDATE hub_settings SET new_builder_off = ? WHERE id = 1", [!on])?;
        Ok(())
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

    pub(super) fn nobody_acts_for(&self, account: &str) -> Result<()> {
        self.db.execute("UPDATE sessions SET acting_as = NULL WHERE acting_as = ?", [account])?;
        Ok(())
    }
}

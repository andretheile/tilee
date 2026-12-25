//! The page accounts, which stand for a thing such as a club: nobody signs in to one, and the persons who manage it
//! act for it. Whoever has managed it longest is its owner, at first the one who made it.

use rusqlite::params;
use serde::{Deserialize, Serialize};
use tilee_clock::Time;

use super::Everyone;
use super::accounts::PROFILE;
use super::people::Profile;
use super::refusal::{Outcome, Refusal};
use crate::error::Result;
use crate::time::Text;

const DAY: i64 = 24 * 60 * 60_000;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Question {
    Manages {
        person: String,
        account: String,
    },
    /// The page accounts that a person manages.
    ManagedBy {
        person: String,
    },
    /// The persons who manage a page account, the owner first.
    Managers {
        account: String,
    },
    /// The id of a page account's owner.
    Owner {
        account: String,
    },
    /// The page accounts that nobody else manages.
    OnlyManagedBy {
        person: String,
    },

    /// Makes a page account, and the person its owner. `listed` as an administrator says it (handles.rs).
    Create {
        id: String,
        handle: String,
        name: String,
        person: String,
        limits: Limits,
        listed: bool,
    },
    /// Has a person manage a page account as well. `most` is how many they may. False where they do already.
    Add {
        account: String,
        person: String,
        most: i64,
    },
    /// Takes a person off a page account, asked for by somebody who manages it.
    Remove {
        account: String,
        person: String,
        asker: String,
    },
}

/// Null: as many as there are.
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Limits {
    /// How many page accounts a person may manage.
    pub managed: i64,
    /// How many of them a person may make in 24 hours, so that nobody uses up handles by making and deleting them.
    pub in_a_day: Option<i64>,
    /// How many accounts the server takes.
    pub accounts: Option<i64>,
}

/// A program that may publish tiles to an account.
#[derive(Debug, Serialize)]
pub struct Source {
    pub id: String,
    pub name: String,
}

/// The manager is not being deleted: one who is manages nothing any longer.
const STAYS: &str = "NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = p.id)";

impl Everyone<'_> {
    pub(super) fn answer_managers(&self, question: Question) -> Result<String> {
        use Question::*;
        let json = match question {
            Manages { person, account } => serde_json::to_string(&self.manages(&person, &account)?),
            ManagedBy { person } => serde_json::to_string(&self.managed_by(&person)?),
            Managers { account } => serde_json::to_string(&self.managers(&account)?),
            Owner { account } => serde_json::to_string(&self.owner(&account)?),
            OnlyManagedBy { person } => serde_json::to_string(&self.only_managed_by(&person)?),
            Create { id, handle, name, person, limits, listed } => serde_json::to_string(&self.create_page_account(&id, &handle, &name, &person, limits, listed)?),
            Add { account, person, most } => serde_json::to_string(&self.add_manager(&account, &person, most)?),
            Remove { account, person, asker } => serde_json::to_string(&self.remove_manager(&account, &person, &asker)?),
        };
        Ok(json?)
    }

    pub fn manages(&self, person: &str, account: &str) -> Result<bool> {
        let mut manages = self.db.prepare_cached(
            "SELECT 1 FROM page_managers m JOIN users a ON a.id = m.account_id AND a.kind = 'page' JOIN users p ON p.id = m.manager_id AND p.kind = 'person'
             WHERE m.account_id = ? AND m.manager_id = ?",
        )?;
        Ok(manages.exists([account, person])?)
    }

    /// The page accounts that a person manages, by their names.
    pub fn managed_by(&self, person: &str) -> Result<Vec<Profile>> {
        self.profiles(
            &format!("SELECT {PROFILE} FROM users WHERE kind = 'page' AND id IN (SELECT account_id FROM page_managers WHERE manager_id = ?) ORDER BY name COLLATE NOCASE, handle"),
            person,
        )
    }

    /// The persons who manage a page account, the owner first.
    pub fn managers(&self, account: &str) -> Result<Vec<Profile>> {
        self.profiles(
            &format!("SELECT {PROFILE} FROM page_managers m JOIN users p ON p.id = m.manager_id AND p.kind = 'person' WHERE m.account_id = ? ORDER BY m.added_at, m.rowid"),
            account,
        )
    }

    /// The id of a page account's owner.
    pub fn owner(&self, account: &str) -> Result<Option<String>> {
        let owner =
            format!("SELECT p.id FROM page_managers m JOIN users p ON p.id = m.manager_id AND p.kind = 'person' WHERE m.account_id = ? AND {STAYS} ORDER BY m.added_at, m.rowid");
        Ok(self.column(&owner, [account])?.into_iter().next())
    }

    /// The page accounts that would be left with nobody without this person, by their handles.
    pub fn only_managed_by(&self, person: &str) -> Result<Vec<Profile>> {
        self.profiles(
            &format!(
                "SELECT {PROFILE} FROM users a WHERE kind = 'page' AND id IN (SELECT account_id FROM page_managers WHERE manager_id = ?1)
                   AND NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = a.id)
                   AND NOT EXISTS (
                     SELECT 1 FROM page_managers m JOIN users p ON p.id = m.manager_id AND p.kind = 'person' WHERE m.account_id = a.id AND p.id <> ?1 AND {STAYS})
                 ORDER BY handle"
            ),
            person,
        )
    }

    fn profiles(&self, sql: &str, of: &str) -> Result<Vec<Profile>> {
        let mut profiles = self.db.prepare_cached(sql)?;
        let profiles = profiles.query_map([of], |row| Profile::read(row, 0))?;
        Ok(profiles.collect::<rusqlite::Result<_>>()?)
    }

    /// Makes a page account, and the person its owner. `listed` as an administrator says it (handles.rs).
    pub fn create_page_account(&self, id: &str, handle: &str, name: &str, person: &str, limits: Limits, listed: bool) -> Result<Outcome<Option<Profile>>> {
        self.change(|| {
            if let Some(problem) = self.handle_problem(handle, None, listed)? {
                return Ok(Err(problem));
            }
            if self.person(person)?.is_none() {
                return Ok(Err(Refusal::NotAPerson));
            }
            if self.count_managed_by(person)? >= limits.managed {
                return Ok(Err(Refusal::TooMany));
            }
            if let Some(retry_at) = limits.in_a_day.map(|most| self.next_page_account(person, most)).transpose()?.flatten() {
                return Ok(Err(Refusal::TooManyToday { retry_at }));
            }
            if let Some(accounts) = limits.accounts
                && self.count()?.accounts >= accounts
            {
                return Ok(Err(Refusal::AccountsFull));
            }
            if self.has_number(id)? {
                return Ok(Err(Refusal::IdTaken));
            }
            let now = Text(self.now);
            self.db.execute("INSERT INTO users (id, handle, name, password, created_at, kind) VALUES (?, ?, ?, '', ?, 'page')", params![id, handle, name, now])?;
            self.db.execute("INSERT INTO page_managers (account_id, manager_id, added_at) VALUES (?, ?, ?)", params![id, person, now])?;
            if limits.in_a_day.is_some() {
                self.db.execute("INSERT INTO page_accounts_made (person_id, made_at) VALUES (?, ?)", params![person, now])?;
            }
            Ok(Ok(self.account(id)?))
        })
    }

    fn count_managed_by(&self, person: &str) -> Result<i64> {
        let mut count = self.db.prepare_cached("SELECT COUNT(*) FROM page_managers m JOIN users a ON a.id = m.account_id AND a.kind = 'page' WHERE m.manager_id = ?")?;
        Ok(count.query_one([person], |row| row.get(0))?)
    }

    /// When a person may make a page account again, if they made so many within a day.
    fn next_page_account(&self, person: &str, most: i64) -> Result<Option<Time>> {
        self.db.execute("DELETE FROM page_accounts_made WHERE person_id = ? AND made_at <= ?", params![person, Text(self.now.days_before(1))])?;
        let mut made = self.db.prepare("SELECT made_at FROM page_accounts_made WHERE person_id = ? ORDER BY made_at DESC LIMIT 1 OFFSET ? - 1")?;
        let mut made = made.query(params![person, most])?;
        Ok(made.next()?.map(|row| row.get::<_, Text>(0)).transpose()?.map(|at| Time(at.0.0 + DAY)))
    }

    /// Has a person manage a page account as well. `most` is how many they may. False where they do already.
    pub fn add_manager(&self, account: &str, person: &str, most: i64) -> Result<Outcome<bool>> {
        self.change(|| {
            if self.person(person)?.is_none() {
                return Ok(Err(Refusal::NotAPerson));
            }
            if self.manages(person, account)? {
                return Ok(Ok(false));
            }
            if self.count_managed_by(person)? >= most {
                return Ok(Err(Refusal::TooMany));
            }
            self.db.execute("INSERT INTO page_managers (account_id, manager_id, added_at) VALUES (?, ?, ?)", params![account, person, Text(self.now)])?;
            Ok(Ok(true))
        })
    }

    /// Any manager may leave, but only the owner takes another one off, and the last one stays: somebody can always
    /// act for the account, and delete it. Answers with the sources that ended.
    pub fn remove_manager(&self, account: &str, person: &str, asker: &str) -> Result<Outcome<Vec<Source>>> {
        self.change(|| {
            if !self.manages(person, account)? {
                return Ok(Err(Refusal::NotFound));
            }
            if asker != person && self.owner(account)?.is_none_or(|owner| owner != asker) {
                return Ok(Err(Refusal::NotOwner));
            }
            let others = self.column(
                &format!("SELECT p.id FROM page_managers m JOIN users p ON p.id = m.manager_id AND p.kind = 'person' WHERE m.account_id = ? AND p.id <> ? AND {STAYS}"),
                [account, person],
            )?;
            if others.is_empty() {
                return Ok(Err(Refusal::Last));
            }
            Ok(Ok(self.take_off(account, person)?))
        })
    }

    /// Takes a person off a page account, as a part of a change: their sessions act for it no more, and the sources
    /// that they made for it end, which this answers with.
    pub(super) fn take_off(&self, account: &str, person: &str) -> Result<Vec<Source>> {
        self.db.execute("DELETE FROM page_managers WHERE account_id = ? AND manager_id = ?", [account, person])?;
        self.db.execute("UPDATE sessions SET acting_as = NULL WHERE user_id = ? AND acting_as = ?", [person, account])?;
        let mut sources = self.db.prepare("SELECT id, name FROM publish_sources WHERE user_id = ? AND created_by = ? ORDER BY created_at, id")?;
        let sources = sources.query_map([account, person], |row| Ok(Source { id: row.get(0)?, name: row.get(1)? }))?.collect::<rusqlite::Result<_>>()?;
        self.db.execute("DELETE FROM publish_sources WHERE user_id = ? AND created_by = ?", [account, person])?;
        Ok(sources)
    }
}

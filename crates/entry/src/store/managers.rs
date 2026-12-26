//! The page accounts, which stand for a thing such as a club: nobody signs in to one, and the persons who manage it
//! act for it. Whoever has managed it longest is its owner, at first the one who made it.

use rusqlite::{Params, params};
use tilee_storage::{Everyone, Profile, Result, Text, Time};

use super::handles::handle_problem;
use super::{Outcome, Refusal, find_person, joining};

const DAY: i64 = 24 * 60 * 60_000;

/// Null: as many as there are.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Limits {
    /// How many page accounts a person may manage.
    pub managed: i64,
    /// How many of them a person may make in 24 hours, so that nobody uses up handles by making and deleting them.
    pub in_a_day: Option<i64>,
    /// How many accounts the server takes.
    pub accounts: Option<i64>,
}

/// A program that may publish tiles to an account.
#[derive(Debug, PartialEq)]
pub(crate) struct Source {
    pub id: String,
    pub name: String,
}

const PROFILE: &str = Profile::COLUMNS;
/// The manager is not being deleted: one who is manages nothing any longer.
const STAYS: &str = "NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = p.id)";

pub(crate) fn manages(everyone: &Everyone<'_>, person: &str, account: &str) -> Result<bool> {
    let mut manages = everyone.db().prepare_cached(
        "SELECT 1 FROM page_managers m JOIN users a ON a.id = m.account_id AND a.kind = 'page' JOIN users p ON p.id = m.manager_id AND p.kind = 'person'
         WHERE m.account_id = ? AND m.manager_id = ?",
    )?;
    Ok(manages.exists([account, person])?)
}

/// The persons who manage a page account, the owner first.
pub(crate) fn managers(everyone: &Everyone<'_>, account: &str) -> Result<Vec<Profile>> {
    profiles(
        everyone,
        &format!("SELECT {PROFILE} FROM page_managers m JOIN users p ON p.id = m.manager_id AND p.kind = 'person' WHERE m.account_id = ? ORDER BY m.added_at, m.rowid"),
        account,
    )
}

/// The id of a page account's owner.
pub(crate) fn owner(everyone: &Everyone<'_>, account: &str) -> Result<Option<String>> {
    let owner =
        format!("SELECT p.id FROM page_managers m JOIN users p ON p.id = m.manager_id AND p.kind = 'person' WHERE m.account_id = ? AND {STAYS} ORDER BY m.added_at, m.rowid");
    Ok(ids(everyone, &owner, [account])?.into_iter().next())
}

/// The page accounts that would be left with nobody without this person, by their handles.
pub(crate) fn only_managed_by(everyone: &Everyone<'_>, person: &str) -> Result<Vec<Profile>> {
    profiles(
        everyone,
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

/// The first column of each row.
fn ids(everyone: &Everyone<'_>, sql: &str, of: impl Params) -> Result<Vec<String>> {
    let mut ids = everyone.db().prepare_cached(sql)?;
    let ids = ids.query_map(of, |row| row.get(0))?;
    Ok(ids.collect::<rusqlite::Result<_>>()?)
}

fn profiles(everyone: &Everyone<'_>, sql: &str, of: &str) -> Result<Vec<Profile>> {
    let mut profiles = everyone.db().prepare_cached(sql)?;
    let profiles = profiles.query_map([of], |row| Profile::read(row, 0))?;
    Ok(profiles.collect::<rusqlite::Result<_>>()?)
}

/// Makes a page account, and the person its owner. `listed` as an administrator says it (handles.rs).
pub(crate) fn create_page_account(everyone: &Everyone<'_>, id: &str, handle: &str, name: &str, person: &str, limits: Limits, listed: bool) -> Result<Outcome<Option<Profile>>> {
    everyone.change(|| {
        if let Some(problem) = handle_problem(everyone, handle, None, listed)? {
            return Ok(Err(problem));
        }
        if find_person(everyone, person)?.is_none() {
            return Ok(Err(Refusal::NotAPerson));
        }
        if count_managed_by(everyone, person)? >= limits.managed {
            return Ok(Err(Refusal::TooMany));
        }
        if let Some(retry_at) = limits.in_a_day.map(|most| next_page_account(everyone, person, most)).transpose()?.flatten() {
            return Ok(Err(Refusal::TooManyToday { retry_at }));
        }
        if let Some(accounts) = limits.accounts
            && everyone.count()?.accounts >= accounts
        {
            return Ok(Err(Refusal::AccountsFull));
        }
        if joining::has_number(everyone, id)? {
            return Ok(Err(Refusal::IdTaken));
        }
        let now = Text(everyone.now());
        everyone.db().execute("INSERT INTO users (id, handle, name, password, created_at, kind) VALUES (?, ?, ?, '', ?, 'page')", params![id, handle, name, now])?;
        everyone.db().execute("INSERT INTO page_managers (account_id, manager_id, added_at) VALUES (?, ?, ?)", params![id, person, now])?;
        if limits.in_a_day.is_some() {
            everyone.db().execute("INSERT INTO page_accounts_made (person_id, made_at) VALUES (?, ?)", params![person, now])?;
        }
        Ok(Ok(everyone.account(id)?))
    })
}

fn count_managed_by(everyone: &Everyone<'_>, person: &str) -> Result<i64> {
    let mut count = everyone.db().prepare_cached("SELECT COUNT(*) FROM page_managers m JOIN users a ON a.id = m.account_id AND a.kind = 'page' WHERE m.manager_id = ?")?;
    Ok(count.query_one([person], |row| row.get(0))?)
}

/// When a person may make a page account again, if they made so many within a day.
fn next_page_account(everyone: &Everyone<'_>, person: &str, most: i64) -> Result<Option<Time>> {
    everyone.db().execute("DELETE FROM page_accounts_made WHERE person_id = ? AND made_at <= ?", params![person, Text(everyone.now().days_before(1))])?;
    let mut made = everyone.db().prepare("SELECT made_at FROM page_accounts_made WHERE person_id = ? ORDER BY made_at DESC LIMIT 1 OFFSET ? - 1")?;
    let mut made = made.query(params![person, most])?;
    Ok(made.next()?.map(|row| row.get::<_, Text>(0)).transpose()?.map(|at| Time(at.0.0 + DAY)))
}

/// Has a person manage a page account as well. `most` is how many they may. False where they do already.
pub(crate) fn add_manager(everyone: &Everyone<'_>, account: &str, person: &str, most: i64) -> Result<Outcome<bool>> {
    everyone.change(|| {
        if find_person(everyone, person)?.is_none() {
            return Ok(Err(Refusal::NotAPerson));
        }
        if manages(everyone, person, account)? {
            return Ok(Ok(false));
        }
        if count_managed_by(everyone, person)? >= most {
            return Ok(Err(Refusal::TooMany));
        }
        everyone.db().execute("INSERT INTO page_managers (account_id, manager_id, added_at) VALUES (?, ?, ?)", params![account, person, Text(everyone.now())])?;
        Ok(Ok(true))
    })
}

/// Any manager may leave, but only the owner takes another one off, and the last one stays: somebody can always
/// act for the account, and delete it. Answers with the sources that ended.
pub(crate) fn remove_manager(everyone: &Everyone<'_>, account: &str, person: &str, asker: &str) -> Result<Outcome<Vec<Source>>> {
    everyone.change(|| {
        if !manages(everyone, person, account)? {
            return Ok(Err(Refusal::NotFound));
        }
        if asker != person && owner(everyone, account)?.is_none_or(|owner| owner != asker) {
            return Ok(Err(Refusal::NotOwner));
        }
        let others = ids(
            everyone,
            &format!("SELECT p.id FROM page_managers m JOIN users p ON p.id = m.manager_id AND p.kind = 'person' WHERE m.account_id = ? AND p.id <> ? AND {STAYS}"),
            [account, person],
        )?;
        if others.is_empty() {
            return Ok(Err(Refusal::Last));
        }
        Ok(Ok(take_off(everyone, account, person)?))
    })
}

/// Takes a person off a page account, as a part of a change: their sessions act for it no more, and the sources
/// that they made for it end, which this answers with.
pub(super) fn take_off(everyone: &Everyone<'_>, account: &str, person: &str) -> Result<Vec<Source>> {
    everyone.db().execute("DELETE FROM page_managers WHERE account_id = ? AND manager_id = ?", [account, person])?;
    everyone.db().execute("UPDATE sessions SET acting_as = NULL WHERE user_id = ? AND acting_as = ?", [person, account])?;
    let mut sources = everyone.db().prepare("SELECT id, name FROM publish_sources WHERE user_id = ? AND created_by = ? ORDER BY created_at, id")?;
    let sources = sources.query_map([account, person], |row| Ok(Source { id: row.get(0)?, name: row.get(1)? }))?.collect::<rusqlite::Result<_>>()?;
    everyone.db().execute("DELETE FROM publish_sources WHERE user_id = ? AND created_by = ?", [account, person])?;
    Ok(sources)
}

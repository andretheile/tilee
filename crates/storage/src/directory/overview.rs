//! The accounts of the server as its administrators see them.

use std::collections::HashMap;

use rusqlite::params;
use serde::{Deserialize, Serialize};

use super::Everyone;
use super::accounts::{PROFILE, State};
use super::people::{Kind, Named, Profile};
use crate::error::Result;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Question {
    /// Every account, by its handle.
    Accounts,
    /// The same with what an administrator is told of each, the newest first.
    Details,
    /// The persons who are served and did not accept the terms of use whose text has this hash: how many, and the
    /// first of them by their handles.
    WithoutTerms { terms: String, first: usize },
}

/// An account in the list of all.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listed {
    #[serde(flatten)]
    pub account: Profile,
    pub has_token: bool,
    /// When its workspace was last there.
    pub last_seen: Option<String>,
}

/// An account as an administrator is told of it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Details {
    #[serde(flatten)]
    pub account: Profile,
    /// Of a page account, the owner first.
    pub managers: Vec<String>,
    pub address: Option<Confirmed>,
    pub came: Came,
    /// Whether the workspace sleeps, on a server where they do.
    pub sleep: Option<String>,
    /// When its workspace was last there.
    pub runner_seen: Option<String>,
    /// When the person last used the page, or somebody last acted for the page account.
    pub last_seen: Option<String>,
    pub state: State,
    /// The person may use the builder.
    pub builder: bool,
    /// An agent was signed in once in its workspace.
    pub agent_connected: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Confirmed {
    pub display: String,
    pub confirmed_at: String,
}

/// How an account came to be here.
#[derive(Debug, Serialize)]
#[serde(tag = "how", rename_all = "camelCase")]
pub enum Came {
    /// A person made it as a page account.
    Page,
    /// By an invitation: `by` is the administrator, while they have an account, and `recorded` whether the
    /// invitation is still kept.
    Invitation {
        by: Option<String>,
        recorded: bool,
    },
    Registration,
}

/// The persons who did not accept the terms of use.
#[derive(Debug, Serialize)]
pub struct WithoutTerms {
    pub count: usize,
    /// The first of them, by their handles.
    pub people: Vec<Named>,
}

impl Everyone<'_> {
    pub(super) fn answer_overview(&self, question: Question) -> Result<String> {
        Ok(match question {
            Question::Accounts => serde_json::to_string(&self.accounts()?),
            Question::Details => serde_json::to_string(&self.details()?),
            Question::WithoutTerms { terms, first } => serde_json::to_string(&self.without_terms(&terms, first)?),
        }?)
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

    /// The same with what an administrator is told of each, the newest first.
    pub fn details(&self) -> Result<Vec<Details>> {
        let mut managers: HashMap<String, Vec<String>> = HashMap::new();
        let mut of = self.db.prepare("SELECT m.account_id, p.handle FROM page_managers m JOIN users p ON p.id = m.manager_id ORDER BY m.added_at, m.rowid")?;
        let mut of = of.query([])?;
        while let Some(row) = of.next()? {
            managers.entry(row.get(0)?).or_default().push(row.get(1)?);
        }
        let mut accounts = self.db.prepare(&format!(
            "WITH person_seen AS (SELECT user_id, MAX(last_used_at) AS at FROM sessions GROUP BY user_id),
                  page_seen AS (SELECT acting_as, MAX(last_used_at) AS at FROM sessions WHERE acting_as IS NOT NULL GROUP BY acting_as),
                  invited AS (SELECT i.used_by, MAX(m.handle) AS by_whom FROM invites i LEFT JOIN users m ON m.id = i.made_by
                              WHERE i.used_by IS NOT NULL AND i.used_at IS NOT NULL GROUP BY i.used_by)
             SELECT {}, a.display, a.verified_at, i.used_by IS NOT NULL, i.by_whom, EXISTS (SELECT 1 FROM onboarding o WHERE o.user_id = u.id),
               (SELECT s.state FROM workspace_sleep s WHERE s.user_id = u.id), (SELECT s.last_seen_at FROM workspace_state s WHERE s.user_id = u.id),
               CASE u.kind WHEN 'page' THEN g.at ELSE p.at END,
               EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id), u.suspended_at IS NOT NULL, u.builder_off_at IS NULL,
               EXISTS (SELECT 1 FROM onboarding o WHERE o.user_id = u.id AND o.connected_at IS NOT NULL)
             FROM users u
             LEFT JOIN account_addresses a ON a.user_id = u.id
             LEFT JOIN invited i ON i.used_by = u.id
             LEFT JOIN person_seen p ON p.user_id = u.id
             LEFT JOIN page_seen g ON g.acting_as = u.id
             ORDER BY u.created_at DESC, u.handle",
            PROFILE.split(", ").map(|column| format!("u.{column}")).collect::<Vec<_>>().join(", ")
        ))?;
        let accounts = accounts.query_map([], |row| {
            let account = Profile::read(row, 0)?;
            let address: Option<String> = row.get(6)?;
            let (invited, onboarded): (bool, bool) = (row.get(8)?, row.get(10)?);
            let (deleting, suspended): (bool, bool) = (row.get(14)?, row.get(15)?);
            Ok(Details {
                managers: managers.remove(&account.id).unwrap_or_default(),
                address: address.map(|display| Ok::<_, rusqlite::Error>(Confirmed { display, confirmed_at: row.get(7)? })).transpose()?,
                came: match (account.kind, invited) {
                    (Kind::Page, _) => Came::Page,
                    (Kind::Person, true) => Came::Invitation { by: row.get(9)?, recorded: true },
                    (Kind::Person, false) if onboarded => Came::Invitation { by: None, recorded: false },
                    (Kind::Person, false) => Came::Registration,
                },
                sleep: row.get(11)?,
                runner_seen: row.get(12)?,
                last_seen: row.get(13)?,
                state: match (deleting, suspended) {
                    (true, _) => State::Deleting,
                    (false, true) => State::Suspended,
                    (false, false) => State::Served,
                },
                builder: row.get(16)?,
                agent_connected: row.get(17)?,
                account,
            })
        })?;
        Ok(accounts.collect::<rusqlite::Result<_>>()?)
    }

    /// The persons who are served and did not accept the terms of use whose text has this hash, with the `first` of them.
    pub fn without_terms(&self, terms: &str, first: usize) -> Result<WithoutTerms> {
        let mut people = self.db.prepare("SELECT handle, name FROM standing WHERE kind = 'person' AND terms_hash IS NOT ? ORDER BY handle")?;
        let people = people.query_map(params![terms], |row| Ok(Named { handle: row.get(0)?, name: row.get(1)? }))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(WithoutTerms { count: people.len(), people: people.into_iter().take(first).collect() })
    }
}

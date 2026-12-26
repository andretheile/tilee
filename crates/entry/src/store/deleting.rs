//! The deletion of an account, which takes many steps: its files, its workspace, a mail. It begins with a mark; from
//! that moment nobody is served the account any more, its place is free and its handle is retired. One process of the
//! hub at a time carries the steps out, whoever has the mark's lease, and any other goes on where one stopped.

use rusqlite::types::{FromSql, FromSqlResult, ValueRef};
use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use tilee_storage::{Everyone, Kind, Profile, Result, Text, Time, WorkspaceMode};

use super::managers::{self, Source};
use super::{Outcome, Refusal};

/// Who has an account deleted.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum By {
    Person,
    Admin,
}

impl By {
    const fn column(self) -> &'static str {
        match self {
            Self::Person => "person",
            Self::Admin => "admin",
        }
    }
}

impl FromSql for By {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        Ok(if value.as_str()? == "admin" { Self::Admin } else { Self::Person })
    }
}

/// The page accounts that go with a person, which nobody else manages.
#[derive(Debug)]
pub(crate) enum With {
    All,
    /// These, by their handles. It must be all of them, so that somebody knows what goes.
    These(Vec<String>),
}

/// The accounts that are being deleted now, first the one that was asked for.
#[derive(Debug, PartialEq)]
pub(crate) struct Begun {
    pub accounts: Vec<String>,
    /// The person was taken off these page accounts, which others manage too.
    pub taken_off: Vec<TakenOff>,
}

#[derive(Debug, PartialEq)]
pub(crate) struct TakenOff {
    pub account: String,
    /// The sources that ended with that.
    pub sources: Vec<Source>,
}

/// An account that is being deleted, as it was when that began.
#[derive(Debug, PartialEq)]
pub(crate) struct Deletion {
    pub user: String,
    pub handle: String,
    pub kind: Kind,
    pub workspace: WorkspaceMode,
    pub by: By,
    pub started_at: Time,
    /// The last step that is done.
    pub step: String,
    pub step_at: Time,
    /// Where the person is told, and in which language.
    pub mail_to: Option<String>,
    pub language: Option<String>,
    /// What became of its workspace: the job that removes it, or why there is none.
    pub job: Option<String>,
    /// In how many days that is gone.
    pub days: Option<i64>,
}

const DELETION: &str = "SELECT user_id, handle, kind, workspace, by_whom, started_at, step, step_at, mail_to, language, job, days FROM account_deletions";

impl Deletion {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            user: row.get(0)?,
            handle: row.get(1)?,
            kind: row.get(2)?,
            workspace: row.get(3)?,
            by: row.get(4)?,
            started_at: row.get::<_, Text>(5)?.0,
            step: row.get(6)?,
            step_at: row.get::<_, Text>(7)?.0,
            mail_to: row.get(8)?,
            language: row.get(9)?,
            job: row.get(10)?,
            days: row.get(11)?,
        })
    }
}

/// Marks an account as being deleted, and with a person the page accounts that nobody else manages. Off the
/// others they are taken at once, so that somebody else owns those from now on. With `mail` the person is told
/// at the end.
pub(crate) fn begin_deletion(everyone: &Everyone<'_>, account: &str, by: By, with: &With, mail: bool) -> Result<Outcome<Begun>> {
    everyone.erasing(|| {
        everyone.change(|| {
            let Some(asked) = everyone.account(account)? else { return Ok(Err(Refusal::NotFound)) };
            if deletion(everyone, account)?.is_some() {
                return Ok(Err(Refusal::Deleting));
            }
            let mut going = vec![asked];
            let mut taken_off = Vec::new();
            if going[0].is_person() {
                let only = managers::only_managed_by(everyone, account)?;
                if let With::These(handles) = with
                    && !(only.iter().all(|page| handles.contains(&page.handle)) && handles.iter().all(|handle| only.iter().any(|page| page.handle == *handle)))
                {
                    return Ok(Err(Refusal::LastManager { page_accounts: only.into_iter().map(|page| page.handle).collect() }));
                }
                going.extend(only);
                for page in everyone.managed_by(account)? {
                    if !going.contains(&page) && !deletion(everyone, &page.id)?.is_some() {
                        taken_off.push(TakenOff { sources: managers::take_off(everyone, &page.id, account)?, account: page.id });
                    }
                }
            }
            for account in &going {
                mark_deleted(everyone, account, by, mail)?;
            }
            Ok(Ok(Begun { accounts: going.into_iter().map(|account| account.id).collect(), taken_off }))
        })
    })
}

fn mark_deleted(everyone: &Everyone<'_>, account: &Profile, by: By, mail: bool) -> Result<()> {
    let Profile { id, handle, kind, workspace_mode, .. } = account;
    everyone.db().execute(
        "INSERT INTO account_deletions (user_id, handle, kind, workspace, by_whom, started_at, step, step_at, mail_to, language)
         SELECT u.id, u.handle, ?2, ?3, ?4, ?5, 'marked', ?5, a.display, CASE WHEN a.display IS NOT NULL THEN u.language END
         FROM users u LEFT JOIN account_addresses a ON a.user_id = u.id AND ?6 WHERE u.id = ?1",
        params![id, kind, workspace_mode, by.column(), Text(everyone.now()), mail],
    )?;
    everyone.retire(handle)?;
    everyone.end_sessions(id)?;
    everyone.nobody_acts_for(id)?;
    everyone.db().execute("DELETE FROM password_resets WHERE user_id = ?", [id])?;
    // What others saw or put aside of its shares has its id in its name.
    let shares = format!("share:{id}/");
    everyone.db().execute("DELETE FROM notice_seen WHERE substr(key, 1, length(?1)) = ?1", [shares])?;
    Ok(())
}

/// Every account that is being deleted, the oldest first.
pub(crate) fn deletions(everyone: &Everyone<'_>) -> Result<Vec<Deletion>> {
    let mut deletions = everyone.db().prepare_cached(&format!("{DELETION} ORDER BY started_at, handle"))?;
    let deletions = deletions.query_map([], Deletion::read)?;
    Ok(deletions.collect::<rusqlite::Result<_>>()?)
}

pub(crate) fn deletion(everyone: &Everyone<'_>, account: &str) -> Result<Option<Deletion>> {
    Ok(everyone.db().prepare_cached(&format!("{DELETION} WHERE user_id = ?"))?.query_one([account], Deletion::read).optional()?)
}

fn note_deletion(everyone: &Everyone<'_>, sql: &str, values: impl rusqlite::Params) -> Result<bool> {
    Ok(everyone.db().execute(sql, values)? > 0)
}

/// Takes a deletion until then, or keeps it as long; `false` while another process has it.
pub(crate) fn lease(everyone: &Everyone<'_>, account: &str, owner: &str, until: Time) -> Result<bool> {
    note_deletion(
        everyone,
        "UPDATE account_deletions SET lease_owner = ?2, lease_until = ?3 WHERE user_id = ?1 AND (lease_owner IS NULL OR lease_owner = ?2 OR lease_until <= ?4)",
        params![account, owner, until, everyone.now()],
    )
}

pub(crate) fn release(everyone: &Everyone<'_>, account: &str, owner: &str) -> Result<bool> {
    note_deletion(everyone, "UPDATE account_deletions SET lease_owner = NULL, lease_until = NULL WHERE user_id = ? AND lease_owner = ?", [account, owner])
}

/// Keeps that a step is done, after that one, by whoever has the lease; `false` where another went on.
pub(crate) fn step(everyone: &Everyone<'_>, account: &str, after: &str, done: &str, owner: &str) -> Result<bool> {
    note_deletion(
        everyone,
        "UPDATE account_deletions SET step = ?3, step_at = ?5 WHERE user_id = ?1 AND step = ?2 AND lease_owner = ?4",
        params![account, after, done, owner, Text(everyone.now())],
    )
}

/// Keeps what became of the workspace: the id of the job that removes it, or why there is none.
pub(crate) fn keep_job(everyone: &Everyone<'_>, account: &str, job: &str) -> Result<bool> {
    note_deletion(everyone, "UPDATE account_deletions SET job = ? WHERE user_id = ?", [job, account])
}

/// Keeps in how many days it is gone.
pub(crate) fn keep_days(everyone: &Everyone<'_>, account: &str, days: i64) -> Result<bool> {
    note_deletion(everyone, "UPDATE account_deletions SET days = ? WHERE user_id = ?", params![days, account])
}

/// Deletes an account that is marked, with everything that refers to it. An invitation stays: the one that it accepted
/// was used by nobody who is still here, one that it made is nobody's, and one that waits for its handle is withdrawn.
/// What has only its handle or its id in it, and belongs to others, is not found here.
pub(crate) fn erase(everyone: &Everyone<'_>, Deletion { user, handle, .. }: &Deletion) -> Result<()> {
    everyone.db().execute("UPDATE invites SET used_by = NULL, handle = NULL WHERE used_by = ?", [user])?;
    everyone.db().execute("UPDATE invites SET made_by = NULL WHERE made_by = ?", [user])?;
    everyone.db().execute("UPDATE invites SET handle = NULL, withdrawn_at = COALESCE(withdrawn_at, ?) WHERE handle = ?", params![Text(everyone.now()), handle])?;
    // What others were told of sharing with it.
    everyone.db().execute("DELETE FROM share_log WHERE CASE WHEN json_valid(said) THEN json_extract(said, '$.values.handle') END = ?", [handle])?;
    everyone.db().execute("DELETE FROM users WHERE id = ?", [user])?;
    Ok(())
}

/// Ends the mark once everything is done; `false` where another process did that.
pub(crate) fn end_deletion(everyone: &Everyone<'_>, account: &str, owner: &str) -> Result<bool> {
    everyone.erasing(|| note_deletion(everyone, "DELETE FROM account_deletions WHERE user_id = ? AND step = 'mailed' AND lease_owner = ?", [account, owner]))
}

/// Marks the accounts that a backup brought back: each has a handle that was retired after it was made. Of those that go
/// together, the first is the one whose it was. Nobody is sent a mail again.
pub(crate) fn delete_again(everyone: &Everyone<'_>) -> Result<Vec<Vec<String>>> {
    everyone.change(|| {
        let mut accounts = everyone
            .db()
            .prepare("SELECT u.id, u.handle, u.created_at FROM users u WHERE NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id) ORDER BY u.handle")?;
        let accounts = accounts.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?.collect::<rusqlite::Result<Vec<(String, String, String)>>>()?;
        let mut deleted = Vec::new();
        for (account, handle, created_at) in accounts {
            if everyone.retired_at(&handle)?.is_some_and(|retired_at| retired_at > created_at)
                && let Ok(Begun { accounts, .. }) = begin_deletion(everyone, &account, By::Admin, &With::All, false)?
            {
                deleted.push(accounts);
            }
        }
        Ok(deleted)
    })
}

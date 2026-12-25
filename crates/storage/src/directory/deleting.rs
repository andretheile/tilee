//! The deletion of an account, which takes many steps: its files, its workspace, a mail. It begins with a mark; from
//! that moment nobody is served the account any more, its place is free and its handle is retired. One process of the
//! hub at a time carries the steps out, whoever has the mark's lease, and any other goes on where one stopped.

use rusqlite::types::{FromSql, FromSqlResult, ValueRef};
use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use tilee_clock::Time;

use super::Everyone;
use super::managers::Source;
use super::people::{Kind, Profile, WorkspaceMode};
use super::refusal::{Outcome, Refusal};
use crate::error::{Error, Result};
use crate::time::Text;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Question {
    /// Begins an account's deletion.
    Begin {
        account: String,
        by: By,
        with: With,
    },
    /// Every account that is being deleted, the oldest first.
    All,
    One {
        account: String,
    },
    /// Takes a mark's lease until then, or keeps it as long. False while another has it.
    Lease {
        account: String,
        owner: String,
        until: Time,
    },
    Release {
        account: String,
        owner: String,
    },
    /// Notes that a step is done, after that one, by whoever has the lease. False where another went on.
    Step {
        account: String,
        after: String,
        done: String,
        owner: String,
    },
    /// Notes what became of the workspace: the id of the job that removes it, or why there is none.
    SetJob {
        account: String,
        job: String,
    },
    /// Notes in how many days the workspace will be gone, as the mail says.
    SetDays {
        account: String,
        days: i64,
    },
    /// Everything is done, the mail too: the mark goes, and the handle stays retired.
    End {
        account: String,
        owner: String,
    },

    /// Adds retired handles that a copy outside of the file has, and answers with all.
    KeepRetired {
        retired: Vec<Retired>,
    },
    /// Begins the deletion of the accounts that a backup brought back: there is one with a handle that was retired
    /// after it was made. Nobody is sent a mail again.
    DeleteAgain,
}

/// Who has an account deleted.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum By {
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
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum With {
    All,
    /// These, by their handles. It must be all of them, so that somebody knows what goes.
    These(Vec<String>),
}

/// The accounts that are being deleted now, first the one that was asked for.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Begun {
    pub accounts: Vec<String>,
    /// The person was taken off these page accounts, which others manage too.
    pub taken_off: Vec<TakenOff>,
}

#[derive(Debug, Serialize)]
pub struct TakenOff {
    pub account: String,
    /// The sources that ended with that.
    pub sources: Vec<Source>,
}

/// An account that is being deleted, as it was when that began.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Deletion {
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

/// A handle's HMAC, and when its account was deleted.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Retired {
    pub hash: String,
    pub retired_at: Time,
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

impl Everyone<'_> {
    pub(super) fn answer_deleting(&self, question: Question) -> Result<String> {
        use Question::*;
        let json = match question {
            Begin { account, by, with } => serde_json::to_string(&self.begin_deletion(&account, by, &with, true)?),
            All => serde_json::to_string(&self.deletions()?),
            One { account } => serde_json::to_string(&self.deletion(&account)?),
            Lease { account, owner, until } => serde_json::to_string(&self.lease(&account, &owner, until)?),
            Release { account, owner } => serde_json::to_string(&self.release(&account, &owner)?),
            Step { account, after, done, owner } => serde_json::to_string(&self.step(&account, &after, &done, &owner)?),
            SetJob { account, job } => serde_json::to_string(&self.keep_job(&account, &job)?),
            SetDays { account, days } => serde_json::to_string(&self.keep_days(&account, days)?),
            End { account, owner } => serde_json::to_string(&self.end_deletion(&account, &owner)?),
            KeepRetired { retired } => serde_json::to_string(&self.keep_retired(&retired)?),
            DeleteAgain => serde_json::to_string(&self.delete_again()?),
        };
        Ok(json?)
    }

    /// Marks an account as being deleted, and with a person the page accounts that nobody else manages. Off the
    /// others they are taken at once, so that somebody else owns those from now on. With `mail` the person is told
    /// at the end.
    pub fn begin_deletion(&self, account: &str, by: By, with: &With, mail: bool) -> Result<Outcome<Begun>> {
        self.erasing(|| {
            self.change(|| {
                let Some(asked) = self.account(account)? else { return Ok(Err(Refusal::NotFound)) };
                if self.is_being_deleted(account)? {
                    return Ok(Err(Refusal::Deleting));
                }
                let mut going = vec![asked];
                let mut taken_off = Vec::new();
                if going[0].is_person() {
                    let only = self.only_managed_by(account)?;
                    if let With::These(handles) = with
                        && !(only.iter().all(|page| handles.contains(&page.handle)) && handles.iter().all(|handle| only.iter().any(|page| page.handle == *handle)))
                    {
                        return Ok(Err(Refusal::LastManager { page_accounts: only.into_iter().map(|page| page.handle).collect() }));
                    }
                    going.extend(only);
                    for page in self.managed_by(account)? {
                        if !going.contains(&page) && !self.is_being_deleted(&page.id)? {
                            taken_off.push(TakenOff { sources: self.take_off(&page.id, account)?, account: page.id });
                        }
                    }
                }
                for account in &going {
                    self.mark_deleted(account, by, mail)?;
                }
                Ok(Ok(Begun { accounts: going.into_iter().map(|account| account.id).collect(), taken_off }))
            })
        })
    }

    fn mark_deleted(&self, account: &Profile, by: By, mail: bool) -> Result<()> {
        let Profile { id, handle, kind, workspace_mode, .. } = account;
        self.db.execute(
            "INSERT INTO account_deletions (user_id, handle, kind, workspace, by_whom, started_at, step, step_at, mail_to, language)
             SELECT u.id, u.handle, ?2, ?3, ?4, ?5, 'marked', ?5, a.display, CASE WHEN a.display IS NOT NULL THEN u.language END
             FROM users u LEFT JOIN account_addresses a ON a.user_id = u.id AND ?6 WHERE u.id = ?1",
            params![id, kind, workspace_mode, by.column(), Text(self.now), mail],
        )?;
        self.retire(handle)?;
        self.end_sessions(id)?;
        self.nobody_acts_for(id)?;
        self.db.execute("DELETE FROM password_resets WHERE user_id = ?", [id])?;
        // What others saw or put aside of its shares has its id in its name.
        let shares = format!("share:{id}/");
        self.db.execute("DELETE FROM notice_seen WHERE substr(key, 1, length(?1)) = ?1", [shares])?;
        Ok(())
    }

    /// Every account that is being deleted, the oldest first.
    pub fn deletions(&self) -> Result<Vec<Deletion>> {
        let mut deletions = self.db.prepare_cached(&format!("{DELETION} ORDER BY started_at, handle"))?;
        let deletions = deletions.query_map([], Deletion::read)?;
        Ok(deletions.collect::<rusqlite::Result<_>>()?)
    }

    pub fn deletion(&self, account: &str) -> Result<Option<Deletion>> {
        Ok(self.db.prepare_cached(&format!("{DELETION} WHERE user_id = ?"))?.query_one([account], Deletion::read).optional()?)
    }

    fn note_deletion(&self, sql: &str, values: impl rusqlite::Params) -> Result<bool> {
        Ok(self.db.execute(sql, values)? > 0)
    }

    /// Takes a deletion until then, or keeps it as long; `false` while another process has it.
    pub fn lease(&self, account: &str, owner: &str, until: Time) -> Result<bool> {
        self.note_deletion(
            "UPDATE account_deletions SET lease_owner = ?2, lease_until = ?3 WHERE user_id = ?1 AND (lease_owner IS NULL OR lease_owner = ?2 OR lease_until <= ?4)",
            params![account, owner, until, self.now],
        )
    }

    pub fn release(&self, account: &str, owner: &str) -> Result<bool> {
        self.note_deletion("UPDATE account_deletions SET lease_owner = NULL, lease_until = NULL WHERE user_id = ? AND lease_owner = ?", [account, owner])
    }

    /// Keeps that a step is done, after that one, by whoever has the lease; `false` where another went on.
    pub fn step(&self, account: &str, after: &str, done: &str, owner: &str) -> Result<bool> {
        self.note_deletion(
            "UPDATE account_deletions SET step = ?3, step_at = ?5 WHERE user_id = ?1 AND step = ?2 AND lease_owner = ?4",
            params![account, after, done, owner, Text(self.now)],
        )
    }

    /// Keeps what became of the workspace: the id of the job that removes it, or why there is none.
    pub fn keep_job(&self, account: &str, job: &str) -> Result<bool> {
        self.note_deletion("UPDATE account_deletions SET job = ? WHERE user_id = ?", [job, account])
    }

    /// Keeps in how many days it is gone.
    pub fn keep_days(&self, account: &str, days: i64) -> Result<bool> {
        self.note_deletion("UPDATE account_deletions SET days = ? WHERE user_id = ?", params![days, account])
    }

    /// Deletes an account that is marked, with everything that refers to it. An invitation stays: the one that it accepted
    /// was used by nobody who is still here, one that it made is nobody's, and one that waits for its handle is withdrawn.
    /// What has only its handle or its id in it, and belongs to others, is not found here.
    pub fn erase(&self, Deletion { user, handle, .. }: &Deletion) -> Result<()> {
        self.db.execute("UPDATE invites SET used_by = NULL, handle = NULL WHERE used_by = ?", [user])?;
        self.db.execute("UPDATE invites SET made_by = NULL WHERE made_by = ?", [user])?;
        self.db.execute("UPDATE invites SET handle = NULL, withdrawn_at = COALESCE(withdrawn_at, ?) WHERE handle = ?", params![Text(self.now), handle])?;
        // What others were told of sharing with it.
        self.db.execute("DELETE FROM share_log WHERE CASE WHEN json_valid(said) THEN json_extract(said, '$.values.handle') END = ?", [handle])?;
        self.db.execute("DELETE FROM users WHERE id = ?", [user])?;
        Ok(())
    }

    /// Ends the mark once everything is done; `false` where another process did that.
    pub fn end_deletion(&self, account: &str, owner: &str) -> Result<bool> {
        self.erasing(|| self.note_deletion("DELETE FROM account_deletions WHERE user_id = ? AND step = 'mailed' AND lease_owner = ?", [account, owner]))
    }

    /// Has what is deleted meanwhile overwritten also where a whole page of the file gets free.
    pub fn erasing<T, E: From<Error>>(&self, steps: impl FnOnce() -> std::result::Result<T, E>) -> std::result::Result<T, E> {
        self.db.execute_batch("PRAGMA secure_delete = ON").map_err(Error::from)?;
        let done = steps();
        self.db.execute_batch("PRAGMA secure_delete = FAST").map_err(Error::from)?;
        done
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

    pub(super) fn forget_retired(&self) -> Result<()> {
        self.db.execute("DELETE FROM retired_handles WHERE retired_at <= ?", [self.retired_since()])?;
        Ok(())
    }

    /// Marks the accounts that a backup brought back: each has a handle that was retired after it was made. Of those that go
    /// together, the first is the one whose it was. Nobody is sent a mail again.
    pub fn delete_again(&self) -> Result<Vec<Vec<String>>> {
        self.change(|| {
            let mut accounts = self
                .db
                .prepare("SELECT u.id, u.handle, u.created_at FROM users u WHERE NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = u.id) ORDER BY u.handle")?;
            let accounts = accounts.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?.collect::<rusqlite::Result<Vec<(String, String, String)>>>()?;
            let mut deleted = Vec::new();
            for (account, handle, created_at) in accounts {
                if self.retired_at(&handle)?.is_some_and(|retired_at| retired_at > created_at)
                    && let Ok(Begun { accounts, .. }) = self.begin_deletion(&account, By::Admin, &With::All, false)?
                {
                    deleted.push(accounts);
                }
            }
            Ok(deleted)
        })
    }
}

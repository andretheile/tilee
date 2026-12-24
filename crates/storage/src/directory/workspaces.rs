//! Where the board of an account lives: on the hub, in a workspace that the server made, or in one that the person
//! runs. A workspace that comes takes the hub's board over, and one that goes gives it back; what of that is still to
//! be done is kept with the account.

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use tilee_clock::Time;

use super::Everyone;
use super::people::WorkspaceMode;
use super::refusal::{Outcome, Refusal};
use crate::error::Result;
use crate::time::Text;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Question {
    /// Moves an account's board; null for an account that is not there.
    Move {
        account: String,
        to: WorkspaceMode,
    },
    /// What is still to be done with an account's board.
    Board {
        account: String,
    },
    /// Every board that came back and is not brought back yet.
    BoardsBack,
    /// A board that came back is brought back.
    BroughtBack {
        account: String,
        how: Back,
    },
    /// A board is handed over. False where it is not this hand-over that waits.
    HandedOver {
        account: String,
        handover: String,
    },

    /// What is known of the token of an account's workspace, without the token.
    Token {
        account: String,
    },
    /// Gives an account's workspace a token, by its hash, in the place of the one it has. `own`: the person made it.
    /// False for an account that is not there.
    SetToken {
        account: String,
        token: String,
        own: bool,
    },
    /// Ends the token of an account's workspace; with `token` only while it is this one.
    EndToken {
        account: String,
        token: Option<String>,
    },

    /// The places for workspaces on a server that has so many.
    Places {
        total: i64,
    },
    /// Has the server make a workspace for a person whose board is on the hub, with a job of this id. It ends then,
    /// unless the workspace is ready.
    Request {
        person: String,
        places: i64,
        job: String,
        ends: Time,
    },
    /// Such a request, while it waits.
    Requested {
        person: String,
    },
    /// Whose requests should have ended.
    RequestsOver,
    /// When the next request ends.
    NextRequestEnd,
    /// The workspace is ready. False without a request.
    FinishRequest {
        person: String,
    },
    /// Ends a request without a workspace: the board is on the hub again. Null without a request.
    GiveUpRequest {
        person: String,
    },
    /// Queues a job of this id that makes a workspace.
    QueueCreate {
        handle: String,
        job: String,
    },

    /// The workspaces that wait for an administrator to remove them, the oldest first.
    Removals,
    /// One that waits from now on. False where it waited already.
    AddRemoval {
        handle: String,
        deleted_at: String,
        until: String,
        reason: String,
    },
    EndRemoval {
        handle: String,
    },
}

/// How a board came back to the hub.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Back {
    /// From a workspace that had taken it over: what that published is the board now.
    Taken,
    /// Before any had: the board that the hub kept is the board again.
    Waited,
}

impl Back {
    /// As `users.board_handover` has it, in the place of a hand-over's id.
    const fn column(self) -> &'static str {
        match self {
            Self::Taken => "back",
            Self::Waited => "back-waited",
        }
    }

    fn of(column: &str) -> Option<Self> {
        [Self::Taken, Self::Waited].into_iter().find(|back| back.column() == column)
    }
}

/// What is still to be done with the board of an account that moved.
#[derive(Debug, Default, Serialize)]
pub struct Moving {
    /// The id of the hand-over that a workspace is still to take.
    pub handover: Option<String>,
    /// It came back like this, and is still to be brought back.
    pub back: Option<Back>,
}

#[derive(Debug, Serialize)]
pub struct BoardBack {
    pub user: String,
    pub back: Back,
}

#[derive(Debug, Serialize)]
pub struct Moved {
    pub from: WorkspaceMode,
    pub to: WorkspaceMode,
    /// How it came back to the hub, if it did just now.
    pub back: Option<Back>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceToken {
    pub created_at: String,
    /// The person made it, for a workspace of their own.
    pub own: bool,
    /// Of one that the person made.
    pub first_used_at: Option<String>,
}

/// The workspaces that the server has room for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Places {
    pub total: i64,
    pub used: i64,
    /// By invitations that are open.
    pub held: i64,
    pub left: i64,
}

/// Somebody asked for a workspace that the server makes.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRequest {
    pub requested_at: Time,
    pub ends_at: Time,
}

/// A workspace that the server made and whose account is deleted, which no provisioner removes.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Removal {
    pub handle: String,
    pub deleted_at: String,
    pub since: String,
    /// The day until which the person was told it would be gone.
    pub until: String,
    /// The code of why it waits.
    pub reason: String,
}

impl Everyone<'_> {
    pub(super) fn answer_workspaces(&self, question: Question) -> Result<String> {
        use Question::*;
        let json = match question {
            Move { account, to } => serde_json::to_string(&self.change(|| self.move_workspace(&account, to))?),
            Board { account } => serde_json::to_string(&self.moving(&account)?),
            BoardsBack => serde_json::to_string(&self.boards_back()?),
            BroughtBack { account, how } => serde_json::to_string(&self.brought_back(&account, how)?),
            HandedOver { account, handover } => serde_json::to_string(&self.handed_over(&account, &handover)?),
            Token { account } => serde_json::to_string(&self.workspace_token(&account)?),
            SetToken { account, token, own } => serde_json::to_string(&self.set_workspace_token(&account, &token, own)?),
            EndToken { account, token } => serde_json::to_string(&self.end_workspace_token(&account, token.as_deref())?),
            Places { total } => serde_json::to_string(&self.places(total)?),
            Request { person, places, job, ends } => serde_json::to_string(&self.request(&person, places, &job, ends)?),
            Requested { person } => serde_json::to_string(&self.requested(&person)?),
            RequestsOver => serde_json::to_string(&self.requests_over()?),
            NextRequestEnd => {
                let next: Option<String> = self.db.query_one("SELECT MIN(ends_at) FROM managed_requests WHERE ends_at > ?", [Text(self.now)], |row| row.get(0))?;
                serde_json::to_string(&next)
            }
            FinishRequest { person } => serde_json::to_string(&self.end_request(&person)?),
            GiveUpRequest { person } => serde_json::to_string(&self.give_up_request(&person)?),
            QueueCreate { handle, job } => serde_json::to_string(&self.queue_create(&handle, &job)?),
            Removals => serde_json::to_string(&self.removals()?),
            AddRemoval { handle, deleted_at, until, reason } => serde_json::to_string(&self.add_removal(&handle, &deleted_at, &until, &reason)?),
            EndRemoval { handle } => serde_json::to_string(&self.end_removal(&handle)?),
        };
        Ok(json?)
    }

    /// The one way in which an account's workspace mode changes, as a part of a change. A board that leaves the hub
    /// waits for the workspace to take it over; one that comes back is to be brought back by whoever asked.
    pub fn move_workspace(&self, account: &str, to: WorkspaceMode) -> Result<Option<Moved>> {
        let Some(from) = self.account(account)?.map(|account| account.workspace_mode) else { return Ok(None) };
        let mut back = None;
        if from != to {
            if to == WorkspaceMode::Hub {
                let Moving { handover, back: before } = self.moving(account)?;
                back = Some(if handover.is_some() || before == Some(Back::Waited) { Back::Waited } else { Back::Taken });
                self.db.execute("UPDATE users SET board_handover = ? WHERE id = ?", params![back.map(Back::column), account])?;
            } else if from == WorkspaceMode::Hub {
                // Another workspace is given the same board, and one that was still to be brought back is given as
                // the hub has it.
                self.db.execute(
                    "UPDATE users SET board_handover = lower(hex(randomblob(20))) WHERE id = ? AND (board_handover IS NULL OR board_handover IN (?, ?))",
                    [account, Back::Taken.column(), Back::Waited.column()],
                )?;
            }
            self.db.execute("UPDATE users SET workspace_mode = ? WHERE id = ?", params![to, account])?;
        }
        Ok(Some(Moved { from, to, back }))
    }

    /// What is still to be done with an account's board.
    pub fn moving(&self, account: &str) -> Result<Moving> {
        let mut column = self.db.prepare_cached("SELECT board_handover FROM users WHERE id = ?")?;
        let column: Option<String> = column.query_one([account], |row| row.get(0)).optional()?.flatten();
        let back = column.as_deref().and_then(Back::of);
        Ok(Moving { handover: column.filter(|_| back.is_none()), back })
    }

    /// A workspace has the board now. False where it is not this hand-over that waits.
    pub fn handed_over(&self, account: &str, handover: &str) -> Result<bool> {
        Ok(self.db.execute("UPDATE users SET board_handover = NULL WHERE id = ? AND board_handover = ?", [account, handover])? > 0)
    }

    /// Every board that came back and is not brought back yet.
    pub fn boards_back(&self) -> Result<Vec<BoardBack>> {
        let mut boards = self.db.prepare("SELECT id, board_handover = ?1 FROM users WHERE board_handover IN (?1, ?2)")?;
        let boards = boards
            .query_map([Back::Taken.column(), Back::Waited.column()], |row| Ok(BoardBack { user: row.get(0)?, back: if row.get(1)? { Back::Taken } else { Back::Waited } }))?;
        Ok(boards.collect::<rusqlite::Result<_>>()?)
    }

    /// A board that came back is brought back, if that is still what it waits for.
    pub fn brought_back(&self, account: &str, how: Back) -> Result<()> {
        self.db.execute("UPDATE users SET board_handover = NULL WHERE id = ? AND board_handover = ? AND workspace_mode = 'hub'", [account, how.column()])?;
        Ok(())
    }

    pub fn workspace_token(&self, account: &str) -> Result<Option<WorkspaceToken>> {
        let mut token = self.db.prepare_cached("SELECT created_at, own, first_used_at FROM workspace_tokens WHERE user_id = ?")?;
        Ok(token.query_one([account], |row| Ok(WorkspaceToken { created_at: row.get(0)?, own: row.get(1)?, first_used_at: row.get(2)? })).optional()?)
    }

    /// Gives the account's workspace this token, by its hash, in the place of the one it had. `own`: the person made it. False
    /// without such an account.
    pub fn set_workspace_token(&self, account: &str, token: &str, own: bool) -> Result<bool> {
        let set = "INSERT OR REPLACE INTO workspace_tokens (user_id, hash, created_at, own) SELECT id, ?2, ?3, ?4 FROM users WHERE id = ?1";
        Ok(self.db.execute(set, params![account, token, Text(self.now), own])? > 0)
    }

    /// Ends the token of an account's workspace; with `token` only while it is this one. Whether it did.
    pub fn end_workspace_token(&self, account: &str, token: Option<&str>) -> Result<bool> {
        Ok(self.db.execute("DELETE FROM workspace_tokens WHERE user_id = ?1 AND hash = COALESCE(?2, hash)", params![account, token])? > 0)
    }

    /// Every account whose workspace the server makes uses a place, from the invitation or the job that makes it
    /// until the workspace is removed, which may be later than the account. An invitation that is open holds one.
    pub fn places(&self, total: i64) -> Result<Places> {
        let used: i64 = self.db.query_one(
            "SELECT COUNT(*) FROM (
               SELECT u.handle FROM users u WHERE u.workspace_mode = 'provisioned' AND (
                 EXISTS (SELECT 1 FROM workspace_tokens t WHERE t.user_id = u.id)
                 OR EXISTS (SELECT 1 FROM onboarding o WHERE o.user_id = u.id)
                 OR EXISTS (SELECT 1 FROM invites i WHERE i.used_by = u.id AND i.used_at IS NOT NULL)
                 OR EXISTS (SELECT 1 FROM workspace_jobs j WHERE j.handle = u.handle AND j.type = 'create' AND j.state <> 'failed'))
               UNION SELECT handle FROM account_deletions WHERE workspace = 'provisioned' AND job IS NOT NULL AND job NOT IN ('none', 'removed')
               UNION SELECT handle FROM workspace_removals)",
            [],
            |row| row.get(0),
        )?;
        let held: i64 = self.db.query_one("SELECT COUNT(*) FROM invites WHERE used_at IS NULL AND withdrawn_at IS NULL AND expires_at > ?", [Text(self.now)], |row| row.get(0))?;
        Ok(Places { total, used, held, left: (total - used - held).max(0) })
    }

    /// Has the server make a workspace for a person whose board is on the hub, with the job of this id, while one of its
    /// `places` is left. It is asked for until `ends`.
    pub fn request(&self, person: &str, places: i64, job: &str, ends: Time) -> Result<Outcome<()>> {
        self.change(|| {
            let Some(account) = self.person(person)? else { return Ok(Err(Refusal::NotFound)) };
            if account.workspace_mode != WorkspaceMode::Hub {
                return Ok(Err(Refusal::NotHub));
            }
            if self.places(places)?.left < 1 {
                return Ok(Err(Refusal::NoPlacesLeft));
            }
            self.move_workspace(person, WorkspaceMode::Provisioned)?;
            self.db.execute("INSERT OR REPLACE INTO managed_requests (user_id, requested_at, ends_at) VALUES (?, ?, ?)", params![person, Text(self.now), Text(ends)])?;
            self.queue_create(&account.handle, job)?;
            Ok(Ok(()))
        })
    }

    /// The request of a person for a workspace that the server makes, while it waits.
    pub fn requested(&self, person: &str) -> Result<Option<WorkspaceRequest>> {
        let mut request = self.db.prepare_cached("SELECT requested_at, ends_at FROM managed_requests WHERE user_id = ?")?;
        Ok(request.query_one([person], |row| Ok(WorkspaceRequest { requested_at: row.get::<_, Text>(0)?.0, ends_at: row.get::<_, Text>(1)?.0 })).optional()?)
    }

    /// Whose requests should have ended by now.
    pub fn requests_over(&self) -> Result<Vec<String>> {
        self.column("SELECT user_id FROM managed_requests WHERE ends_at <= ? ORDER BY ends_at", [Text(self.now)])
    }

    /// The workspace is ready, so the request is over. False without one.
    pub fn end_request(&self, person: &str) -> Result<bool> {
        Ok(self.db.execute("DELETE FROM managed_requests WHERE user_id = ?", [person])? > 0)
    }

    /// Ends a request without a workspace: the board is on the hub again. `None` without a request.
    pub fn give_up_request(&self, person: &str) -> Result<Option<Moved>> {
        self.change(|| {
            if !self.end_request(person)? {
                return Ok(None);
            }
            match self.account(person)?.map(|account| account.workspace_mode) {
                Some(WorkspaceMode::Provisioned) => self.move_workspace(person, WorkspaceMode::Hub),
                Some(mode) => Ok(Some(Moved { from: mode, to: mode, back: None })),
                None => Ok(None),
            }
        })
    }

    /// Queues a job of this id that makes a workspace.
    pub fn queue_create(&self, handle: &str, job: &str) -> Result<()> {
        let queue = "INSERT INTO workspace_jobs (id, handle, type, state, created_at, updated_at) VALUES (?1, ?2, 'create', 'queued', ?3, ?3)";
        self.db.execute(queue, params![job, handle, Text(self.now)])?;
        Ok(())
    }

    /// The workspaces that wait for an administrator to remove them, the oldest first.
    pub fn removals(&self) -> Result<Vec<Removal>> {
        let mut removals = self.db.prepare_cached("SELECT handle, deleted_at, since, until, reason FROM workspace_removals ORDER BY since, handle")?;
        let removals = removals.query_map([], |row| Ok(Removal { handle: row.get(0)?, deleted_at: row.get(1)?, since: row.get(2)?, until: row.get(3)?, reason: row.get(4)? }))?;
        Ok(removals.collect::<rusqlite::Result<_>>()?)
    }

    /// The workspace of a deleted account waits for an administrator from now on. False where it waited already.
    pub fn add_removal(&self, handle: &str, deleted_at: &str, until: &str, reason: &str) -> Result<bool> {
        let add = "INSERT OR IGNORE INTO workspace_removals (handle, deleted_at, since, until, reason) VALUES (?, ?, ?, ?, ?)";
        Ok(self.db.execute(add, params![handle, deleted_at, Text(self.now), until, reason])? > 0)
    }

    /// It is removed. False where it did not wait.
    pub fn end_removal(&self, handle: &str) -> Result<bool> {
        Ok(self.db.execute("DELETE FROM workspace_removals WHERE handle = ?", [handle])? > 0)
    }
}

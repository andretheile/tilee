//! How somebody comes to have an account: by an invitation of an administrator's, which holds a place for them until
//! it runs out, or by themselves where the server is open.

use rusqlite::{OptionalExtension, Row, ToSql, params};
use serde::{Deserialize, Serialize};
use tilee_clock::Time;
use tilee_rules::email::EmailAddress;

use super::Everyone;
use super::accounts::Count;
use super::people::{Named, Profile, WorkspaceMode};
use super::refusal::{Outcome, Refusal};
use crate::error::Result;
use crate::time::Text;

const DAY: i64 = 24 * 60 * 60_000;
/// How long an invitation can be used.
const INVITATION: i64 = 7 * DAY;
/// How long an invitation that ended is kept for the administrators, and how many of these they see.
const ENDED_DAYS: i64 = 90;
const ENDED_SHOWN: i64 = 50;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Question {
    /// Makes an invitation, while the server has a place.
    Invite(NewInvitation),
    Invitation {
        id: String,
    },
    /// The open invitations, the oldest first, and then those that ended, the newest first.
    Invitations,
    Withdraw {
        id: String,
    },
    /// The invitation of a code's hash, while it is open.
    Open {
        code: String,
    },
    /// When the next open invitation runs out.
    NextEnd,
    /// Whether an invitation ran out since then.
    AnyRanOut {
        since: Time,
    },

    /// Makes the account of an invitation, and uses that up. `workspace` is null for a board on the hub.
    Accept {
        code: String,
        person: Box<NewPerson>,
        workspace: Option<NewWorkspace>,
    },
    /// Makes an account without an invitation, with its board on the hub, while the server takes so many.
    Register {
        person: Box<NewPerson>,
        accounts: i64,
        persons: Option<i64>,
    },

    /// Whether one more sign-up without an invitation has to wait, and how long. The client and the address are
    /// hashes.
    HeldBack {
        client: String,
        address: String,
        limits: Limits,
    },
    /// Counts such a sign-up.
    SignUp {
        client: String,
        address: String,
    },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewInvitation {
    pub id: String,
    /// The hash of its code.
    pub code: String,
    /// The only handle that it can be used for.
    pub handle: Option<String>,
    pub note: Option<String>,
    /// The administrator, or null for whoever runs the server.
    pub made_by: Option<String>,
    /// How many workspaces the server has room for.
    pub places: i64,
    /// The administrator says that the workspace of this name on a machine is the new account's own (handles.rs).
    pub listed: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewPerson {
    pub id: String,
    pub handle: String,
    pub name: String,
    /// Its hash; empty for somebody who signs in through a provider alone.
    pub password: String,
    pub language: Option<String>,
    pub timezone: Option<String>,
    /// The hash of the terms of use they accepted.
    pub terms: Option<String>,
    /// The address that they proved is theirs.
    pub address: Option<NewAddress>,
    pub identity: Option<NewIdentity>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewAddress {
    /// As it is compared.
    pub lookup: String,
    /// As it was typed, which mails go to.
    pub display: String,
}

impl From<&EmailAddress> for NewAddress {
    fn from(address: &EmailAddress) -> Self {
        Self { lookup: address.lookup(), display: address.to_string() }
    }
}

/// Who somebody is at a provider that signs them in.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewIdentity {
    pub id: String,
    pub provider: String,
    pub issuer: String,
    pub subject: String,
}

/// A workspace that the server makes for a new account.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewWorkspace {
    /// How many the server has room for, or null where nobody counts them.
    pub places: Option<i64>,
    /// Whether the person is led through the first steps.
    pub onboarding: bool,
    /// The id of the job that makes it, where a provisioner does and whoever asks does not see to that.
    pub job: Option<String>,
}

/// How many may sign up without an invitation.
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Limits {
    /// Of everybody.
    pub per_day: i64,
    /// Of one client in a day.
    pub per_client: i64,
    /// Between two for the same address.
    pub again_after_ms: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeldBack {
    pub limit: Limit,
    pub retry_after_ms: i64,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Limit {
    Day,
    Client,
    Address,
}

/// An invitation as its administrators see it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Invitation {
    pub id: String,
    note: Option<String>,
    created_at: String,
    expires_at: String,
    state: InvitationState,
    ended_at: Option<String>,
    /// The handle of the administrator, while they have an account.
    made_by: Option<String>,
    /// The only handle that it can be used for.
    handle: Option<String>,
    /// The account that it made, while there is one.
    account: Option<Named>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InvitationState {
    Open,
    Used,
    Withdrawn,
    Expired,
}

/// An invitation that somebody can use.
#[derive(Debug, Serialize)]
pub struct OpenInvitation {
    pub id: String,
    /// The only handle that it can be used for.
    pub handle: Option<String>,
}

const OPEN: &str = "i.used_at IS NULL AND i.withdrawn_at IS NULL AND i.expires_at > ?";
const ENDED_AT: &str = "COALESCE(i.used_at, i.withdrawn_at, i.expires_at)";
const INVITATIONS: &str = "
SELECT i.id, i.note, i.created_at, i.expires_at, i.used_at, i.withdrawn_at, m.handle, i.handle, u.handle, u.name
FROM invites i LEFT JOIN users m ON m.id = i.made_by LEFT JOIN users u ON u.id = i.used_by AND i.used_at IS NOT NULL";

impl Everyone<'_> {
    pub(super) fn answer_joining(&self, question: Question) -> Result<String> {
        use Question::*;
        let json = match question {
            Invite(invitation) => serde_json::to_string(&self.invite(&invitation)?),
            Invitation { id } => serde_json::to_string(&self.invitation(&id)?),
            Invitations => serde_json::to_string(&self.invitations()?),
            Withdraw { id } => serde_json::to_string(&self.withdraw(&id)?),
            Open { code } => serde_json::to_string(&self.open_invitation(&code)?),
            NextEnd => serde_json::to_string(&self.next_end()?),
            AnyRanOut { since } => serde_json::to_string(&self.any_ran_out(since)?),
            Accept { code, person, workspace } => serde_json::to_string(&self.accept(&code, &person, workspace.as_ref())?),
            Register { person, accounts, persons } => serde_json::to_string(&self.register(&person, accounts, persons)?),
            HeldBack { client, address, limits } => serde_json::to_string(&self.held_back(&client, &address, limits)?),
            SignUp { client, address } => serde_json::to_string(&self.sign_up(&client, &address)?),
        };
        Ok(json?)
    }

    /// Makes an invitation, while the server has a place.
    pub fn invite(&self, invitation: &NewInvitation) -> Result<Outcome<Invitation>> {
        let NewInvitation { id, code, handle, note, made_by, places, listed } = invitation;
        self.change(|| {
            if let Some(handle) = handle
                && let Some(problem) = self.handle_problem(handle, None, *listed)?
            {
                return Ok(Err(problem));
            }
            if self.places(*places)?.left < 1 {
                return Ok(Err(Refusal::NoPlacesLeft));
            }
            let ends = Text(Time(self.now.0 + INVITATION));
            let mut invite = self.db.prepare_cached("INSERT INTO invites (id, hash, handle, note, made_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")?;
            invite.execute(params![id, code, handle, note, made_by, Text(self.now), ends])?;
            Ok(self.invitation(id)?.ok_or(Refusal::NotFound))
        })
    }

    fn read_invitation(&self, row: &Row<'_>) -> rusqlite::Result<Invitation> {
        let (expires_at, used_at, withdrawn_at): (String, Option<String>, Option<String>) = (row.get(3)?, row.get(4)?, row.get(5)?);
        let (state, ended_at) = match (used_at, withdrawn_at) {
            (Some(at), _) => (InvitationState::Used, Some(at)),
            (None, Some(at)) => (InvitationState::Withdrawn, Some(at)),
            (None, None) if expires_at <= self.now.to_string() => (InvitationState::Expired, Some(expires_at.clone())),
            (None, None) => (InvitationState::Open, None),
        };
        let account: Option<String> = row.get(8)?;
        let account = account.map(|handle| Ok::<_, rusqlite::Error>(Named { handle, name: row.get(9)? })).transpose()?;
        Ok(Invitation { id: row.get(0)?, note: row.get(1)?, created_at: row.get(2)?, expires_at, state, ended_at, made_by: row.get(6)?, handle: row.get(7)?, account })
    }

    fn invitation(&self, id: &str) -> Result<Option<Invitation>> {
        Ok(self.db.prepare_cached(&format!("{INVITATIONS} WHERE i.id = ?"))?.query_one([id], |row| self.read_invitation(row)).optional()?)
    }

    /// The open invitations, the oldest first, and then those that ended, the newest first.
    pub fn invitations(&self) -> Result<Vec<Invitation>> {
        self.forget_invitations()?;
        let now = Text(self.now);
        let mut open = self.db.prepare(&format!("{INVITATIONS} WHERE {OPEN} ORDER BY i.created_at, i.id"))?;
        let mut ended = self.db.prepare(&format!("{INVITATIONS} WHERE NOT ({OPEN}) ORDER BY {ENDED_AT} DESC, i.id LIMIT {ENDED_SHOWN}"))?;
        let open = open.query_map([now], |row| self.read_invitation(row))?;
        let ended = ended.query_map([now], |row| self.read_invitation(row))?;
        Ok(open.chain(ended).collect::<rusqlite::Result<_>>()?)
    }

    /// Its link does nothing from then on, and its place is free.
    pub fn withdraw(&self, id: &str) -> Result<Outcome<Invitation>> {
        self.change(|| match self.invitation(id)? {
            None => Ok(Err(Refusal::NotFound)),
            Some(Invitation { state: InvitationState::Open, .. }) => {
                self.db.execute("UPDATE invites SET withdrawn_at = ? WHERE id = ?", params![Text(self.now), id])?;
                Ok(self.invitation(id)?.ok_or(Refusal::NotFound))
            }
            Some(_) => Ok(Err(Refusal::Ended)),
        })
    }

    /// The invitation of a code's hash, while it is open.
    pub fn open_invitation(&self, code: &str) -> Result<Option<OpenInvitation>> {
        let mut open = self.db.prepare_cached(&format!("SELECT i.id, i.handle FROM invites i WHERE i.hash = ? AND {OPEN}"))?;
        Ok(open.query_one(params![code, Text(self.now)], |row| Ok(OpenInvitation { id: row.get(0)?, handle: row.get(1)? })).optional()?)
    }

    fn next_end(&self) -> Result<Option<String>> {
        Ok(self.db.query_one(&format!("SELECT MIN(i.expires_at) FROM invites i WHERE {OPEN}"), [Text(self.now)], |row| row.get(0))?)
    }

    /// Whether an invitation ran out since then.
    pub fn any_ran_out(&self, since: Time) -> Result<bool> {
        let mut ran_out = self.db.prepare("SELECT 1 FROM invites WHERE used_at IS NULL AND withdrawn_at IS NULL AND expires_at > ? AND expires_at <= ?")?;
        Ok(ran_out.exists([Text(since), Text(self.now)])?)
    }

    pub(super) fn forget_invitations(&self) -> Result<()> {
        self.db.execute(&format!("DELETE FROM invites AS i WHERE {ENDED_AT} <= ?"), [Text(self.now.days_before(ENDED_DAYS))])?;
        Ok(())
    }

    /// Makes the account of an invitation, and uses that up. Without a workspace its board is on the hub.
    pub fn accept(&self, code: &str, person: &NewPerson, workspace: Option<&NewWorkspace>) -> Result<Outcome<Profile>> {
        self.change(|| {
            let Some(invitation) = self.open_invitation(code)? else { return Ok(Err(Refusal::InvalidInvite)) };
            if invitation.handle.is_some_and(|handle| handle != person.handle) {
                return Ok(Err(Refusal::HandleMismatch));
            }
            if let Some(problem) = self.handle_problem(&person.handle, Some(code), false)? {
                return Ok(Err(problem));
            }
            // The invitation held the place that is used now: there is none only where the server got smaller.
            if let Some(places) = workspace.and_then(|workspace| workspace.places)
                && self.places(places)?.used >= places
            {
                return Ok(Err(Refusal::NoPlacesLeft));
            }
            let made = self.make_person(person, if workspace.is_some() { WorkspaceMode::Provisioned } else { WorkspaceMode::Hub })?;
            if made.is_err() {
                return Ok(made);
            }
            self.db.execute("UPDATE invites SET used_at = ?, used_by = ? WHERE hash = ?", params![Text(self.now), person.id, code])?;
            if let Some(workspace) = workspace {
                if workspace.onboarding {
                    self.db.execute("INSERT INTO onboarding (user_id, state, created_at) VALUES (?, 'agent', ?)", params![person.id, Text(self.now)])?;
                }
                if let Some(job) = &workspace.job {
                    self.queue_create(&person.handle, job)?;
                }
            }
            Ok(made)
        })
    }

    /// Makes an account without an invitation, with its board on the hub, while the server takes so many.
    pub fn register(&self, person: &NewPerson, accounts: i64, persons: Option<i64>) -> Result<Outcome<Profile>> {
        self.change(|| {
            if let Some(problem) = self.handle_problem(&person.handle, None, false)? {
                return Ok(Err(problem));
            }
            let has: Count = self.count()?;
            if has.accounts >= accounts || persons.is_some_and(|persons| has.persons >= persons) {
                return Ok(Err(Refusal::AccountsFull));
            }
            self.make_person(person, WorkspaceMode::Hub)
        })
    }

    /// Makes a person's account together with what they sign in with, so that nobody is ever without a way in. It is
    /// a part of a change that made sure of the handle.
    fn make_person(&self, person: &NewPerson, workspace: WorkspaceMode) -> Result<Outcome<Profile>> {
        let NewPerson { id, handle, name, password, language, timezone, terms, address, identity } = person;
        if self.has_number(id)? {
            return Ok(Err(Refusal::IdTaken));
        }
        // Whoever has both is told first how they sign in.
        if let Some(identity) = identity
            && self.identity(&identity.issuer, &identity.subject)?.is_some()
        {
            return Ok(Err(Refusal::IdentityTaken));
        }
        if let Some(address) = address
            && self.person_at(&address.lookup)?.is_some()
        {
            return Ok(Err(Refusal::AddressTaken));
        }
        let now = Text(self.now);
        let builder_off = (!self.builder_for_new()?).then_some(now);
        self.db.execute(
            "INSERT INTO users (id, handle, name, password, created_at, language, timezone, workspace_mode, terms_hash, terms_accepted_at, builder_off_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![id, handle, name, password, now, language, timezone, workspace, terms, terms.as_ref().map(|_| now), builder_off],
        )?;
        if let Some(address) = address {
            self.put_address(id, address)?;
        }
        if let Some(identity) = identity {
            self.put_identity(id, identity)?;
        }
        Ok(self.account(id)?.ok_or(Refusal::NotFound))
    }

    /// Whether an account has this id, or had it and is still being deleted.
    pub(super) fn has_number(&self, id: &str) -> Result<bool> {
        Ok(self.db.prepare_cached("SELECT 1 FROM users WHERE id = ?1 UNION ALL SELECT 1 FROM account_deletions WHERE user_id = ?1")?.exists([id])?)
    }

    /// Whether one more sign-up without an invitation has to wait, and how long. The client and the address are hashes.
    pub fn held_back(&self, client: &str, address: &str, limits: Limits) -> Result<Option<HeldBack>> {
        self.db.execute("DELETE FROM open_signups WHERE at <= ?", [Text(self.now.days_before(1))])?;
        // How long until so much time has passed since the sign-up that a query finds.
        let wait = |sql: &str, values: &[&dyn ToSql], ms: i64| -> Result<Option<i64>> {
            let at: Option<Text> = self.db.prepare_cached(sql)?.query_one(values, |row| row.get(0)).optional()?;
            Ok(at.map(|at| at.0.0 + ms - self.now.0).filter(|wait| *wait > 0))
        };
        if let Some(retry_after_ms) = wait("SELECT at FROM open_signups WHERE address = ? ORDER BY at DESC LIMIT 1", &[&address], limits.again_after_ms)? {
            return Ok(Some(HeldBack { limit: Limit::Address, retry_after_ms }));
        }
        // There is room again when the first of the last so many is a day old.
        if let Some(retry_after_ms) = wait("SELECT at FROM open_signups WHERE client = ? ORDER BY at DESC LIMIT 1 OFFSET ? - 1", &[&client, &limits.per_client], DAY)? {
            return Ok(Some(HeldBack { limit: Limit::Client, retry_after_ms }));
        }
        let of_all = wait("SELECT at FROM open_signups ORDER BY at DESC LIMIT 1 OFFSET ? - 1", &[&limits.per_day], DAY)?;
        Ok(of_all.map(|retry_after_ms| HeldBack { limit: Limit::Day, retry_after_ms }))
    }

    /// Counts such a sign-up.
    pub fn sign_up(&self, client: &str, address: &str) -> Result<()> {
        self.db.execute("INSERT INTO open_signups (at, client, address) VALUES (?, ?, ?)", params![Text(self.now), client, address])?;
        Ok(())
    }
}

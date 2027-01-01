//! How somebody comes to have an account: by an invitation of an administrator's, which holds a place for them until
//! it runs out, or by themselves where the server is open.

use rusqlite::{OptionalExtension, Row, ToSql, params};
use schemars::JsonSchema;
use serde::Serialize;
use tilee_rules::email::EmailAddress;
use tilee_storage::{Count, Everyone, Named, Profile, Result, Text, Time, WorkspaceMode};

use super::handles::handle_problem;
use super::{Outcome, Refusal, ways_in};

const DAY: i64 = 24 * 60 * 60_000;
/// How long an invitation can be used.
const INVITATION: i64 = 7 * DAY;
/// How long an invitation that ended is kept for the administrators, and how many of these they see.
const ENDED_DAYS: i64 = 90;
const ENDED_SHOWN: i64 = 50;

#[derive(Debug)]
pub(crate) struct NewInvitation {
    pub id: String,
    /// The hash of its code.
    pub code: String,
    /// The only handle that it can be used for.
    pub handle: Option<String>,
    pub note: Option<String>,
    /// The administrator, or null for whoever runs the server.
    pub made_by: Option<String>,
    /// How many workspaces the server has room for, or null where whoever comes gets none.
    pub places: Option<i64>,
    /// The administrator says that the workspace of this name on a machine is the new account's own (handles.rs).
    pub listed: bool,
    /// It takes the place of the open one for the same handle, whose link was lost.
    pub anew: bool,
}

#[derive(Debug)]
pub(crate) struct NewPerson {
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

#[derive(Debug)]
pub(crate) struct NewAddress {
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
#[derive(Debug)]
pub(crate) struct NewIdentity {
    pub id: String,
    pub provider: String,
    pub issuer: String,
    pub subject: String,
}

/// A workspace that the server makes for a new account.
#[derive(Debug)]
pub(crate) struct NewWorkspace {
    /// How many the server has room for, or null where nobody counts them.
    pub places: Option<i64>,
    /// Whether the person is led through the first steps.
    pub onboarding: bool,
    /// The id of the job that makes it, where a provisioner does and whoever asks does not see to that.
    pub job: Option<String>,
}

/// How many may sign up without an invitation.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Limits {
    /// Of everybody.
    pub per_day: i64,
    /// Of one client in a day.
    pub per_client: i64,
    /// Between two for the same address.
    pub again_after_ms: i64,
}

#[derive(Debug)]
pub(crate) struct HeldBack {
    pub limit: Limit,
    pub retry_after_ms: i64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Limit {
    Day,
    Client,
    Address,
}

/// An invitation as its administrators see it.
#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Invitation {
    pub id: String,
    pub note: Option<String>,
    pub created_at: String,
    pub expires_at: String,
    pub state: InvitationState,
    pub ended_at: Option<String>,
    /// The handle of the administrator, while they have an account.
    pub made_by: Option<String>,
    /// The only handle that it can be used for.
    pub handle: Option<String>,
    /// The account that it made, while there is one.
    pub account: Option<Named>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) enum InvitationState {
    Open,
    Used,
    Withdrawn,
    Expired,
}

/// An invitation that somebody can use.
#[derive(Debug)]
pub(crate) struct OpenInvitation {
    pub id: String,
    /// The only handle that it can be used for.
    pub handle: Option<String>,
}

const OPEN: &str = "i.used_at IS NULL AND i.withdrawn_at IS NULL AND i.expires_at > ?";
const ENDED_AT: &str = "COALESCE(i.used_at, i.withdrawn_at, i.expires_at)";
const INVITATIONS: &str = "
SELECT i.id, i.note, i.created_at, i.expires_at, i.used_at, i.withdrawn_at, m.handle, i.handle, u.handle, u.name
FROM invites i LEFT JOIN users m ON m.id = i.made_by LEFT JOIN users u ON u.id = i.used_by AND i.used_at IS NOT NULL";

/// Makes an invitation, while the server has a place.
pub(crate) fn invite(everyone: &Everyone<'_>, invitation: &NewInvitation) -> Result<Outcome<Invitation>> {
    let NewInvitation { id, code, handle, note, made_by, places, listed, anew } = invitation;
    everyone.change(|| {
        let now = Text(everyone.now());
        let before: Option<String> = match handle {
            Some(handle) if *anew => {
                let mut before = everyone.db().prepare_cached(&format!("SELECT i.hash FROM invites i WHERE i.handle = ? AND {OPEN}"))?;
                before.query_one(params![handle, now], |row| row.get(0)).optional()?
            }
            _ => None,
        };
        if let Some(handle) = handle
            && let Some(problem) = handle_problem(everyone, handle, before.as_deref(), *listed)?
        {
            return Ok(Err(problem));
        }
        // The one before gives its place to this one.
        if before.is_none()
            && let Some(places) = places
            && everyone.places(*places)?.left < 1
        {
            return Ok(Err(Refusal::NoPlacesLeft));
        }
        if let Some(before) = before {
            everyone.db().execute("UPDATE invites SET withdrawn_at = ? WHERE hash = ?", params![now, before])?;
        }
        let ends = Text(Time(everyone.now().0 + INVITATION));
        let mut invite = everyone.db().prepare_cached("INSERT INTO invites (id, hash, handle, note, made_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")?;
        invite.execute(params![id, code, handle, note, made_by, Text(everyone.now()), ends])?;
        Ok(find_invitation(everyone, id)?.ok_or(Refusal::NotFound))
    })
}

fn read_invitation(everyone: &Everyone<'_>, row: &Row<'_>) -> rusqlite::Result<Invitation> {
    let (expires_at, used_at, withdrawn_at): (String, Option<String>, Option<String>) = (row.get(3)?, row.get(4)?, row.get(5)?);
    let (state, ended_at) = match (used_at, withdrawn_at) {
        (Some(at), _) => (InvitationState::Used, Some(at)),
        (None, Some(at)) => (InvitationState::Withdrawn, Some(at)),
        (None, None) if expires_at <= everyone.now().to_string() => (InvitationState::Expired, Some(expires_at.clone())),
        (None, None) => (InvitationState::Open, None),
    };
    let account: Option<String> = row.get(8)?;
    let account = account.map(|handle| Ok::<_, rusqlite::Error>(Named { handle, name: row.get(9)? })).transpose()?;
    Ok(Invitation { id: row.get(0)?, note: row.get(1)?, created_at: row.get(2)?, expires_at, state, ended_at, made_by: row.get(6)?, handle: row.get(7)?, account })
}

fn find_invitation(everyone: &Everyone<'_>, id: &str) -> Result<Option<Invitation>> {
    Ok(everyone.db().prepare_cached(&format!("{INVITATIONS} WHERE i.id = ?"))?.query_one([id], |row| read_invitation(everyone, row)).optional()?)
}

/// The open invitations, the oldest first, and then those that ended, the newest first.
pub(crate) fn invitations(everyone: &Everyone<'_>) -> Result<Vec<Invitation>> {
    forget_invitations(everyone)?;
    let now = Text(everyone.now());
    let mut open = everyone.db().prepare(&format!("{INVITATIONS} WHERE {OPEN} ORDER BY i.created_at, i.id"))?;
    let mut ended = everyone.db().prepare(&format!("{INVITATIONS} WHERE NOT ({OPEN}) ORDER BY {ENDED_AT} DESC, i.id LIMIT {ENDED_SHOWN}"))?;
    let open = open.query_map([now], |row| read_invitation(everyone, row))?;
    let ended = ended.query_map([now], |row| read_invitation(everyone, row))?;
    Ok(open.chain(ended).collect::<rusqlite::Result<_>>()?)
}

/// Its link does nothing from then on, and its place is free.
pub(crate) fn withdraw(everyone: &Everyone<'_>, id: &str) -> Result<Outcome<Invitation>> {
    everyone.change(|| match find_invitation(everyone, id)? {
        None => Ok(Err(Refusal::NotFound)),
        Some(Invitation { state: InvitationState::Open, .. }) => {
            everyone.db().execute("UPDATE invites SET withdrawn_at = ? WHERE id = ?", params![Text(everyone.now()), id])?;
            Ok(find_invitation(everyone, id)?.ok_or(Refusal::NotFound))
        }
        Some(_) => Ok(Err(Refusal::Ended)),
    })
}

/// The invitation of a code's hash, while it is open.
pub(crate) fn open_invitation(everyone: &Everyone<'_>, code: &str) -> Result<Option<OpenInvitation>> {
    let mut open = everyone.db().prepare_cached(&format!("SELECT i.id, i.handle FROM invites i WHERE i.hash = ? AND {OPEN}"))?;
    Ok(open.query_one(params![code, Text(everyone.now())], |row| Ok(OpenInvitation { id: row.get(0)?, handle: row.get(1)? })).optional()?)
}

/// Whether an invitation ran out since then.
pub(crate) fn any_ran_out(everyone: &Everyone<'_>, since: Time) -> Result<bool> {
    let mut ran_out = everyone.db().prepare("SELECT 1 FROM invites WHERE used_at IS NULL AND withdrawn_at IS NULL AND expires_at > ? AND expires_at <= ?")?;
    Ok(ran_out.exists([Text(since), Text(everyone.now())])?)
}

pub(super) fn forget_invitations(everyone: &Everyone<'_>) -> Result<()> {
    everyone.db().execute(&format!("DELETE FROM invites AS i WHERE {ENDED_AT} <= ?"), [Text(everyone.now().days_before(ENDED_DAYS))])?;
    Ok(())
}

/// Makes the account of an invitation, and uses that up. Without a workspace its board is on the hub.
pub(crate) fn accept(everyone: &Everyone<'_>, code: &str, person: &NewPerson, workspace: Option<&NewWorkspace>) -> Result<Outcome<Profile>> {
    everyone.change(|| {
        let Some(invitation) = open_invitation(everyone, code)? else { return Ok(Err(Refusal::InvalidInvite)) };
        if invitation.handle.is_some_and(|handle| handle != person.handle) {
            return Ok(Err(Refusal::HandleMismatch));
        }
        if let Some(problem) = handle_problem(everyone, &person.handle, Some(code), false)? {
            return Ok(Err(problem));
        }
        // The invitation held the place that is used now: there is none only where the server got smaller.
        if let Some(places) = workspace.and_then(|workspace| workspace.places)
            && everyone.places(places)?.used >= places
        {
            return Ok(Err(Refusal::NoPlacesLeft));
        }
        let made = make_person(everyone, person, if workspace.is_some() { WorkspaceMode::Provisioned } else { WorkspaceMode::Hub })?;
        if made.is_err() {
            return Ok(made);
        }
        everyone.db().execute("UPDATE invites SET used_at = ?, used_by = ? WHERE hash = ?", params![Text(everyone.now()), person.id, code])?;
        if let Some(workspace) = workspace {
            if workspace.onboarding {
                everyone.db().execute("INSERT INTO onboarding (user_id, state, created_at) VALUES (?, 'agent', ?)", params![person.id, Text(everyone.now())])?;
            }
            if let Some(job) = &workspace.job {
                everyone.queue_create(&person.handle, job)?;
            }
        }
        Ok(made)
    })
}

/// Makes an account without an invitation, with its board on the hub, while the server takes so many.
pub(crate) fn register(everyone: &Everyone<'_>, person: &NewPerson, accounts: i64, persons: Option<i64>) -> Result<Outcome<Profile>> {
    everyone.change(|| {
        if let Some(problem) = handle_problem(everyone, &person.handle, None, false)? {
            return Ok(Err(problem));
        }
        let has: Count = everyone.count()?;
        if has.accounts >= accounts || persons.is_some_and(|persons| has.persons >= persons) {
            return Ok(Err(Refusal::AccountsFull));
        }
        make_person(everyone, person, WorkspaceMode::Hub)
    })
}

/// Makes a person's account together with what they sign in with, so that nobody is ever without a way in. It is
/// a part of a change that made sure of the handle.
fn make_person(everyone: &Everyone<'_>, person: &NewPerson, workspace: WorkspaceMode) -> Result<Outcome<Profile>> {
    let NewPerson { id, handle, name, password, language, timezone, terms, address, identity } = person;
    if has_number(everyone, id)? {
        return Ok(Err(Refusal::IdTaken));
    }
    // Whoever has both is told first how they sign in.
    if let Some(identity) = identity
        && ways_in::find_identity(everyone, &identity.issuer, &identity.subject)?.is_some()
    {
        return Ok(Err(Refusal::IdentityTaken));
    }
    if let Some(address) = address
        && ways_in::person_at(everyone, &address.lookup)?.is_some()
    {
        return Ok(Err(Refusal::AddressTaken));
    }
    let now = Text(everyone.now());
    let builder_off = (!builder_for_new(everyone)?).then_some(now);
    everyone.db().execute(
        "INSERT INTO users (id, handle, name, password, created_at, language, timezone, workspace_mode, terms_hash, terms_accepted_at, builder_off_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        params![id, handle, name, password, now, language, timezone, workspace, terms, terms.as_ref().map(|_| now), builder_off],
    )?;
    if let Some(address) = address {
        ways_in::put_address(everyone, id, address)?;
    }
    if let Some(identity) = identity {
        ways_in::put_identity(everyone, id, identity)?;
    }
    Ok(everyone.account(id)?.ok_or(Refusal::NotFound))
}

/// Whether an account has this id, or had it and is still being deleted.
pub(super) fn has_number(everyone: &Everyone<'_>, id: &str) -> Result<bool> {
    Ok(everyone.db().prepare_cached("SELECT 1 FROM users WHERE id = ?1 UNION ALL SELECT 1 FROM account_deletions WHERE user_id = ?1")?.exists([id])?)
}

/// Whether one more sign-up without an invitation has to wait, and how long. The client and the address are hashes.
pub(crate) fn held_back(everyone: &Everyone<'_>, client: &str, address: &str, limits: Limits) -> Result<Option<HeldBack>> {
    everyone.db().execute("DELETE FROM open_signups WHERE at <= ?", [Text(everyone.now().days_before(1))])?;
    // How long until so much time has passed since the sign-up that a query finds.
    let wait = |sql: &str, values: &[&dyn ToSql], ms: i64| -> Result<Option<i64>> {
        let at: Option<Text> = everyone.db().prepare_cached(sql)?.query_one(values, |row| row.get(0)).optional()?;
        Ok(at.map(|at| at.0.0 + ms - everyone.now().0).filter(|wait| *wait > 0))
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
pub(crate) fn sign_up(everyone: &Everyone<'_>, client: &str, address: &str) -> Result<()> {
    everyone.db().execute("INSERT INTO open_signups (at, client, address) VALUES (?, ?, ?)", params![Text(everyone.now()), client, address])?;
    Ok(())
}

/// Whether a new person may use the builder.
pub(crate) fn builder_for_new(everyone: &Everyone<'_>) -> Result<bool> {
    Ok(everyone.db().prepare_cached("SELECT new_builder_off = 0 FROM hub_settings WHERE id = 1")?.query_one([], |row| row.get(0)).optional()?.unwrap_or(true))
}

pub(crate) fn set_builder_for_new(everyone: &Everyone<'_>, on: bool) -> Result<()> {
    everyone.db().execute("UPDATE hub_settings SET new_builder_off = ? WHERE id = 1", [!on])?;
    Ok(())
}

//! What a person signs in with: their password, the address a code or a link for a new password is sent to, and who
//! they are at the providers that sign them in. Codes and passwords come as their hashes.

use rusqlite::{OptionalExtension, Row, params};
use tilee_storage::{Address, Everyone, Moved, Result, Text, Time, WorkspaceMode};

use super::joining::{NewAddress, NewIdentity};
use super::{Outcome, Refusal, find_person};

/// How long a link for a new password can be used.
const RESET: i64 = 24 * 60 * 60_000;

/// Who a person is at a provider that signs them in.
#[derive(Debug)]
pub(crate) struct Identity {
    pub id: String,
    pub user_id: String,
    pub provider: String,
    pub issuer: String,
    pub created_at: String,
    pub last_used_at: Option<String>,
}

#[derive(Debug, PartialEq)]
pub(crate) struct WithoutPassword {
    pub person: String,
    /// The provider and its issuer.
    pub identities: Vec<(String, String)>,
}

/// What a new password ended besides the sessions.
#[derive(Debug)]
pub(crate) struct PasswordSet {
    /// The board came back to the hub, as the token of the person's own workspace ended.
    pub moved: Option<Moved>,
    pub passkeys_removed: usize,
    pub identities_removed: usize,
}

/// How many of each ended.
#[derive(Debug, PartialEq)]
pub(crate) struct SignedOut {
    pub sessions: usize,
    pub devices: usize,
    pub resets: usize,
    pub apps: usize,
    pub connectors: usize,
}

const IDENTITY: &str = "SELECT id, user_id, provider, issuer, created_at, last_used_at FROM account_identities";

impl Identity {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self { id: row.get(0)?, user_id: row.get(1)?, provider: row.get(2)?, issuer: row.get(3)?, created_at: row.get(4)?, last_used_at: row.get(5)? })
    }
}

/// The hash of a person's password; empty without one, and none for an account that is no person's.
pub(crate) fn password(everyone: &Everyone<'_>, person: &str) -> Result<Option<String>> {
    Ok(everyone.db().prepare_cached("SELECT password FROM users WHERE id = ? AND kind = 'person'")?.query_one([person], |row| row.get(0)).optional()?)
}

/// Gives a person a new password, which ends every other way into their account. `None` for an account that is no
/// person's.
pub(crate) fn set_password(everyone: &Everyone<'_>, person: &str, password: &str) -> Result<Option<PasswordSet>> {
    everyone.change(|| {
        if find_person(everyone, person)?.is_none() {
            return Ok(None);
        }
        everyone.db().execute("DELETE FROM password_resets WHERE user_id = ?", [person])?;
        replace_password(everyone, person, password).map(Some)
    })
}

/// Gives a person another password, who showed in this session that they are the person. This one goes on under the secret
/// with the hash `renewed`, as somebody else may have its cookie too. It ends their other sessions, the
/// notifications on every device but `device`, and every link for a new password. The other ways in stay, which they see
/// beside their password and can remove there: whoever fears for the account sets one with a code, which ends them all.
/// False for an account that is no person's.
pub(crate) fn change_password(everyone: &Everyone<'_>, person: &str, password: &str, session: &str, renewed: &str, device: Option<&str>) -> Result<bool> {
    everyone.change(|| {
        if find_person(everyone, person)?.is_none() {
            return Ok(false);
        }
        everyone.db().execute("DELETE FROM password_resets WHERE user_id = ?", [person])?;
        everyone.db().execute("UPDATE users SET password = ? WHERE id = ?", [password, person])?;
        everyone.end_other_sessions(person, session, device)?;
        everyone.renew_session(session, renewed)?;
        Ok(true)
    })
}

/// Gives a person a new password and ends every other way into the account, so that whoever knew the old one, or
/// got in with it, is out. A way in that is new to the hub is to end here too.
fn replace_password(everyone: &Everyone<'_>, person: &str, password: &str) -> Result<PasswordSet> {
    everyone.db().execute("UPDATE users SET password = ? WHERE id = ?", [password, person])?;
    everyone.end_sessions(person)?;
    let own_workspace = everyone.db().execute("DELETE FROM workspace_tokens WHERE user_id = ? AND own = 1", [person])? > 0
        && everyone.account(person)?.is_some_and(|account| account.workspace_mode == WorkspaceMode::Byo);
    let moved = if own_workspace { everyone.move_workspace(person, WorkspaceMode::Hub)? } else { None };
    // A connector keeps what its tiles allowed it, and gets a new token in its settings.
    everyone.db().execute("UPDATE connectors SET hash = NULL, first_used_at = NULL WHERE user_id = ?", [person])?;
    everyone.db().execute("DELETE FROM oauth_grants WHERE user_id = ?", [person])?;
    everyone.db().execute("DELETE FROM oauth_codes WHERE user_id = ?", [person])?;
    let passkeys_removed = everyone.db().execute("DELETE FROM passkeys WHERE user_id = ?", [person])?;
    let identities_removed = everyone.db().execute("DELETE FROM account_identities WHERE user_id = ?", [person])?;
    Ok(PasswordSet { moved, passkeys_removed, identities_removed })
}

/// Lets a person set a new password with the link of this code, and with no earlier one. False for an account that is no
/// person's.
pub(crate) fn start_reset(everyone: &Everyone<'_>, person: &str, code: &str) -> Result<bool> {
    everyone.change(|| {
        if find_person(everyone, person)?.is_none() {
            return Ok(false);
        }
        everyone.db().execute("DELETE FROM password_resets WHERE user_id = ?", [person])?;
        let ends = Text(Time(everyone.now().0 + RESET));
        everyone.db().execute("INSERT INTO password_resets (hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)", params![code, person, Text(everyone.now()), ends])?;
        Ok(true)
    })
}

/// The person whom a link for a new password is for, while it can be used.
pub(crate) fn reset(everyone: &Everyone<'_>, code: &str) -> Result<Option<String>> {
    let mut reset = everyone.db().prepare_cached("SELECT user_id FROM password_resets WHERE hash = ? AND used_at IS NULL AND expires_at > ?")?;
    Ok(reset.query_one(params![code, Text(everyone.now())], |row| row.get(0)).optional()?)
}

/// The same as [`set_password`] with such a link, which it uses up.
pub(crate) fn finish_reset(everyone: &Everyone<'_>, code: &str, password: &str) -> Result<Option<PasswordSet>> {
    everyone.change(|| {
        let Some(person) = reset(everyone, code)? else { return Ok(None) };
        everyone.db().execute("UPDATE password_resets SET used_at = ? WHERE hash = ?", params![Text(everyone.now()), code])?;
        replace_password(everyone, &person, password).map(Some)
    })
}

/// Deletes the links that were used or cannot be used any longer.
pub(super) fn forget_resets(everyone: &Everyone<'_>) -> Result<()> {
    everyone.db().execute("DELETE FROM password_resets WHERE expires_at <= ? OR used_at IS NOT NULL", [Text(everyone.now())])?;
    Ok(())
}

/// Whether anybody here has an e-mail address.
pub(crate) fn any_address(everyone: &Everyone<'_>) -> Result<bool> {
    Ok(everyone.db().prepare_cached("SELECT 1 FROM account_addresses")?.exists([])?)
}

/// The person whose address this is.
pub(crate) fn person_at(everyone: &Everyone<'_>, address: &str) -> Result<Option<String>> {
    Ok(everyone.db().prepare_cached("SELECT user_id FROM account_addresses WHERE address = ?")?.query_one([address], |row| row.get(0)).optional()?)
}

/// Has a person have this address, and says which one they had. Only a person has one, as mails about a page account go
/// to its managers.
pub(crate) fn set_address(everyone: &Everyone<'_>, person: &str, address: &NewAddress) -> Result<Outcome<Option<Address>>> {
    everyone.change(|| {
        if find_person(everyone, person)?.is_none() {
            return Ok(Err(Refusal::NotAPerson));
        }
        if person_at(everyone, &address.lookup)?.is_some_and(|other| other != person) {
            return Ok(Err(Refusal::AddressTaken));
        }
        let before = everyone.address(person)?;
        put_address(everyone, person, address)?;
        Ok(Ok(before))
    })
}

/// False where they have none.
pub(crate) fn remove_address(everyone: &Everyone<'_>, account: &str) -> Result<bool> {
    Ok(everyone.db().execute("DELETE FROM account_addresses WHERE user_id = ?", [account])? > 0)
}

pub(super) fn put_address(everyone: &Everyone<'_>, person: &str, address: &NewAddress) -> Result<()> {
    let put = "INSERT OR REPLACE INTO account_addresses (user_id, address, display, verified_at) VALUES (?, ?, ?, ?)";
    everyone.db().execute(put, params![person, address.lookup, address.display, Text(everyone.now())])?;
    Ok(())
}

/// Who a person is at each provider that signs them in, the first that they added first.
pub(crate) fn identities(everyone: &Everyone<'_>, person: &str) -> Result<Vec<Identity>> {
    let mut identities = everyone.db().prepare_cached(&format!("{IDENTITY} WHERE user_id = ? ORDER BY created_at, id"))?;
    let identities = identities.query_map([person], Identity::read)?;
    Ok(identities.collect::<rusqlite::Result<_>>()?)
}

/// Whoever is this at an issuer.
pub(crate) fn find_identity(everyone: &Everyone<'_>, issuer: &str, subject: &str) -> Result<Option<Identity>> {
    Ok(everyone.db().prepare_cached(&format!("{IDENTITY} WHERE issuer = ? AND subject = ?"))?.query_one([issuer, subject], Identity::read).optional()?)
}

/// Has a person sign in with it too. They have one of each provider, and nobody else has the same. False where they had
/// this very one already.
pub(crate) fn add_identity(everyone: &Everyone<'_>, person: &str, identity: &NewIdentity) -> Result<Outcome<bool>> {
    everyone.change(|| {
        if let Some(has) = find_identity(everyone, &identity.issuer, &identity.subject)? {
            let is_own = has.user_id == person && has.provider == identity.provider;
            return Ok(if is_own { Ok(false) } else { Err(Refusal::IdentityTaken) });
        }
        if identities(everyone, person)?.iter().any(|has| has.provider == identity.provider) {
            return Ok(Err(Refusal::ProviderTaken));
        }
        put_identity(everyone, person, identity)?;
        Ok(Ok(true))
    })
}

pub(super) fn put_identity(everyone: &Everyone<'_>, person: &str, identity: &NewIdentity) -> Result<()> {
    let NewIdentity { id, provider, issuer, subject } = identity;
    let put = "INSERT INTO account_identities (id, user_id, provider, issuer, subject, created_at) VALUES (?, ?, ?, ?, ?, ?)";
    everyone.db().execute(put, params![id, person, provider, issuer, subject, Text(everyone.now())])?;
    Ok(())
}

/// Notes that somebody signed in with it.
pub(crate) fn used_identity(everyone: &Everyone<'_>, id: &str) -> Result<()> {
    everyone.db().execute("UPDATE account_identities SET last_used_at = ? WHERE id = ?", params![Text(everyone.now()), id])?;
    Ok(())
}

/// False where they have no such one.
pub(crate) fn remove_identity(everyone: &Everyone<'_>, person: &str, id: &str) -> Result<bool> {
    Ok(everyone.db().execute("DELETE FROM account_identities WHERE id = ? AND user_id = ?", [id, person])? > 0)
}

/// Of each person without a password, who they are at which provider.
pub(crate) fn without_password(everyone: &Everyone<'_>) -> Result<Vec<WithoutPassword>> {
    let mut people = everyone
        .db()
        .prepare("SELECT u.id, i.provider, i.issuer FROM users u LEFT JOIN account_identities i ON i.user_id = u.id WHERE u.kind = 'person' AND u.password = '' ORDER BY u.id")?;
    let mut people = people.query([])?;
    let mut found: Vec<WithoutPassword> = Vec::new();
    while let Some(row) = people.next()? {
        let person: String = row.get(0)?;
        if found.last().is_none_or(|last| last.person != person) {
            found.push(WithoutPassword { person, identities: Vec::new() });
        }
        if let (Some(provider), Some(last)) = (row.get::<_, Option<String>>(1)?, found.last_mut()) {
            last.identities.push((provider, row.get(2)?));
        }
    }
    Ok(found)
}

/// For a server whose data was brought back from an older backup, and with it what was ended since: everything
/// that a new password ends for one person, except what they need to come back in and the tokens of the
/// workspaces, whose runners go on. What people share stays too.
pub(crate) fn sign_out_everyone(everyone: &Everyone<'_>) -> Result<SignedOut> {
    everyone.change(|| {
        let sessions = everyone.db().execute("DELETE FROM sessions", [])?;
        let devices = everyone.db().execute("DELETE FROM devices", [])?;
        everyone.db().execute("DELETE FROM channel_links WHERE channel = 'device'", [])?;
        everyone.db().execute("DELETE FROM device_waits", [])?;
        let resets = everyone.db().execute("DELETE FROM password_resets", [])?;
        let apps = everyone.db().execute("DELETE FROM oauth_grants", [])?;
        everyone.db().execute("DELETE FROM oauth_codes", [])?;
        let connectors = everyone.db().execute("UPDATE connectors SET hash = NULL, first_used_at = NULL WHERE hash IS NOT NULL", [])?;
        Ok(SignedOut { sessions, devices, resets, apps, connectors })
    })
}

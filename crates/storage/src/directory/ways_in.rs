//! What a person signs in with: their password, the address a code or a link for a new password is sent to, and who
//! they are at the providers that sign them in. Codes and passwords come as their hashes.

use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use tilee_clock::Time;

use super::Everyone;
use super::joining::{NewAddress, NewIdentity};
use super::people::{Profile, WorkspaceMode};
use super::refusal::{Outcome, Refusal};
use super::workspaces::Moved;
use crate::error::Result;
use crate::time::Text;

/// How long a link for a new password can be used.
const RESET: i64 = 24 * 60 * 60_000;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Question {
    /// The hash of a person's password; empty without one.
    Password {
        person: String,
    },
    SetPassword {
        person: String,
        password: String,
    },
    /// A link for a new password, in the place of an earlier one. False for an account that is no person's.
    StartReset {
        person: String,
        code: String,
    },
    /// The person whom such a link is for, while it can be used.
    Reset {
        code: String,
    },
    FinishReset {
        code: String,
        password: String,
    },

    Address {
        account: String,
    },
    /// The person whose address this is.
    PersonAt {
        address: String,
    },
    /// Whether anybody has an address.
    AnyAddress,
    /// Has a person have this address, and answers with the one they had.
    SetAddress {
        person: String,
        address: NewAddress,
    },
    RemoveAddress {
        account: String,
    },

    Identities {
        person: String,
    },
    /// Whoever is this at an issuer.
    Identity {
        issuer: String,
        subject: String,
    },
    AddIdentity {
        person: String,
        identity: NewIdentity,
    },
    /// Notes that somebody signed in with it.
    UsedIdentity {
        id: String,
    },
    RemoveIdentity {
        person: String,
        id: String,
    },
    /// Of each person without a password, who they are at which provider.
    WithoutPassword,

    /// Ends every session, app and link for a new password on the server.
    SignOutEveryone,
}

/// The address that a person proved is theirs.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Address {
    /// As it is compared.
    pub lookup: String,
    /// As it was typed, which mails go to.
    pub display: String,
    verified_at: String,
}

/// Who a person is at a provider that signs them in.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub id: String,
    pub user_id: String,
    pub provider: String,
    pub issuer: String,
    subject: String,
    pub created_at: String,
    pub last_used_at: Option<String>,
}

/// An identity that an account has, and whether it did not have it before.
#[derive(Debug, Serialize)]
pub struct Added {
    identity: Option<Identity>,
    pub added: bool,
}

#[derive(Debug, Serialize)]
pub struct WithoutPassword {
    person: String,
    /// The provider and its issuer.
    pub identities: Vec<(String, String)>,
}

/// What a new password ended besides the sessions.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PasswordSet {
    user: Option<Profile>,
    /// The board came back to the hub, as the token of the person's own workspace ended.
    #[serde(rename = "move")]
    pub moved: Option<Moved>,
    pub passkeys_removed: usize,
    pub identities_removed: usize,
}

/// How many of each ended.
#[derive(Debug, Serialize)]
pub struct SignedOut {
    pub sessions: usize,
    pub devices: usize,
    pub resets: usize,
    pub apps: usize,
    pub connectors: usize,
}

const IDENTITY: &str = "SELECT id, user_id, provider, issuer, subject, created_at, last_used_at FROM account_identities";

impl Identity {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self { id: row.get(0)?, user_id: row.get(1)?, provider: row.get(2)?, issuer: row.get(3)?, subject: row.get(4)?, created_at: row.get(5)?, last_used_at: row.get(6)? })
    }
}

impl Everyone<'_> {
    pub(super) fn answer_ways_in(&self, question: Question) -> Result<String> {
        use Question::*;
        let json = match question {
            Password { person } => serde_json::to_string(&self.password(&person)?),
            SetPassword { person, password } => serde_json::to_string(&self.set_password(&person, &password)?),
            StartReset { person, code } => serde_json::to_string(&self.start_reset(&person, &code)?),
            Reset { code } => serde_json::to_string(&self.reset(&code)?),
            FinishReset { code, password } => serde_json::to_string(&self.finish_reset(&code, &password)?),
            Address { account } => serde_json::to_string(&self.address(&account)?),
            PersonAt { address } => serde_json::to_string(&self.person_at(&address)?),
            AnyAddress => serde_json::to_string(&self.any_address()?),
            SetAddress { person, address } => serde_json::to_string(&self.set_address(&person, &address)?),
            RemoveAddress { account } => serde_json::to_string(&self.remove_address(&account)?),
            Identities { person } => serde_json::to_string(&self.identities(&person)?),
            Identity { issuer, subject } => serde_json::to_string(&self.identity(&issuer, &subject)?),
            AddIdentity { person, identity } => serde_json::to_string(&self.add_identity(&person, &identity)?),
            UsedIdentity { id } => serde_json::to_string(&self.used_identity(&id)?),
            RemoveIdentity { person, id } => serde_json::to_string(&self.remove_identity(&person, &id)?),
            WithoutPassword => serde_json::to_string(&self.without_password()?),
            SignOutEveryone => serde_json::to_string(&self.sign_out_everyone()?),
        };
        Ok(json?)
    }

    /// The hash of a person's password; empty without one, and none for an account that is no person's.
    pub fn password(&self, person: &str) -> Result<Option<String>> {
        Ok(self.db.prepare_cached("SELECT password FROM users WHERE id = ? AND kind = 'person'")?.query_one([person], |row| row.get(0)).optional()?)
    }

    /// Gives a person a new password, which ends every other way into their account. `None` for an account that is no
    /// person's.
    pub fn set_password(&self, person: &str, password: &str) -> Result<Option<PasswordSet>> {
        self.change(|| {
            if self.person(person)?.is_none() {
                return Ok(None);
            }
            self.db.execute("DELETE FROM password_resets WHERE user_id = ?", [person])?;
            self.replace_password(person, password).map(Some)
        })
    }

    /// Gives a person a new password and ends every other way into the account, so that whoever knew the old one, or
    /// got in with it, is out. A way in that is new to the hub is to end here too.
    fn replace_password(&self, person: &str, password: &str) -> Result<PasswordSet> {
        self.db.execute("UPDATE users SET password = ? WHERE id = ?", [password, person])?;
        self.end_sessions(person)?;
        let own_workspace = self.db.execute("DELETE FROM workspace_tokens WHERE user_id = ? AND own = 1", [person])? > 0
            && self.account(person)?.is_some_and(|account| account.workspace_mode == WorkspaceMode::Byo);
        let moved = if own_workspace { self.move_workspace(person, WorkspaceMode::Hub)? } else { None };
        // A connector keeps what its tiles allowed it, and gets a new token in its settings.
        self.db.execute("UPDATE connectors SET hash = NULL, first_used_at = NULL WHERE user_id = ?", [person])?;
        self.db.execute("DELETE FROM oauth_grants WHERE user_id = ?", [person])?;
        self.db.execute("DELETE FROM oauth_codes WHERE user_id = ?", [person])?;
        let passkeys_removed = self.db.execute("DELETE FROM passkeys WHERE user_id = ?", [person])?;
        let identities_removed = self.db.execute("DELETE FROM account_identities WHERE user_id = ?", [person])?;
        Ok(PasswordSet { user: self.account(person)?, moved, passkeys_removed, identities_removed })
    }

    /// Ends every session of an account, to lock out whoever has one, and with them the notifications on the devices
    /// that a session allowed: a browser that somebody allowed with a stolen session gets nothing more. Suspending
    /// an account leaves the devices as they are, as nothing is sent to them meanwhile.
    pub(super) fn end_sessions(&self, account: &str) -> Result<()> {
        self.db.execute("DELETE FROM sessions WHERE user_id = ?", [account])?;
        self.db.execute("DELETE FROM devices WHERE user_id = ?", [account])?;
        self.db.execute("DELETE FROM channel_links WHERE user_id = ? AND channel = 'device'", [account])?;
        self.db.execute("DELETE FROM device_waits WHERE user_id = ?", [account])?;
        Ok(())
    }

    /// Lets a person set a new password with the link of this code, and with no earlier one. False for an account that is no
    /// person's.
    pub fn start_reset(&self, person: &str, code: &str) -> Result<bool> {
        self.change(|| {
            if self.person(person)?.is_none() {
                return Ok(false);
            }
            self.db.execute("DELETE FROM password_resets WHERE user_id = ?", [person])?;
            let ends = Text(Time(self.now.0 + RESET));
            self.db.execute("INSERT INTO password_resets (hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)", params![code, person, Text(self.now), ends])?;
            Ok(true)
        })
    }

    /// The person whom a link for a new password is for, while it can be used.
    pub fn reset(&self, code: &str) -> Result<Option<String>> {
        let mut reset = self.db.prepare_cached("SELECT user_id FROM password_resets WHERE hash = ? AND used_at IS NULL AND expires_at > ?")?;
        Ok(reset.query_one(params![code, Text(self.now)], |row| row.get(0)).optional()?)
    }

    /// The same as [`Self::set_password`] with such a link, which it uses up.
    pub fn finish_reset(&self, code: &str, password: &str) -> Result<Option<PasswordSet>> {
        self.change(|| {
            let Some(person) = self.reset(code)? else { return Ok(None) };
            self.db.execute("UPDATE password_resets SET used_at = ? WHERE hash = ?", params![Text(self.now), code])?;
            self.replace_password(&person, password).map(Some)
        })
    }

    /// Deletes the links that were used or cannot be used any longer.
    pub(super) fn forget_resets(&self) -> Result<()> {
        self.db.execute("DELETE FROM password_resets WHERE expires_at <= ? OR used_at IS NOT NULL", [Text(self.now)])?;
        Ok(())
    }

    /// Whether anybody here has an e-mail address.
    pub fn any_address(&self) -> Result<bool> {
        Ok(self.db.prepare_cached("SELECT 1 FROM account_addresses")?.exists([])?)
    }

    pub fn address(&self, account: &str) -> Result<Option<Address>> {
        let mut address = self.db.prepare_cached("SELECT address, display, verified_at FROM account_addresses WHERE user_id = ?")?;
        Ok(address.query_one([account], |row| Ok(Address { lookup: row.get(0)?, display: row.get(1)?, verified_at: row.get(2)? })).optional()?)
    }

    /// The person whose address this is.
    pub fn person_at(&self, address: &str) -> Result<Option<String>> {
        Ok(self.db.prepare_cached("SELECT user_id FROM account_addresses WHERE address = ?")?.query_one([address], |row| row.get(0)).optional()?)
    }

    /// Has a person have this address, and says which one they had. Only a person has one, as mails about a page account go
    /// to its managers.
    pub fn set_address(&self, person: &str, address: &NewAddress) -> Result<Outcome<Option<Address>>> {
        self.change(|| {
            if self.person(person)?.is_none() {
                return Ok(Err(Refusal::NotAPerson));
            }
            if self.person_at(&address.lookup)?.is_some_and(|other| other != person) {
                return Ok(Err(Refusal::AddressTaken));
            }
            let before = self.address(person)?;
            self.put_address(person, address)?;
            Ok(Ok(before))
        })
    }

    /// False where they have none.
    pub fn remove_address(&self, account: &str) -> Result<bool> {
        Ok(self.db.execute("DELETE FROM account_addresses WHERE user_id = ?", [account])? > 0)
    }

    pub(super) fn put_address(&self, person: &str, address: &NewAddress) -> Result<()> {
        let put = "INSERT OR REPLACE INTO account_addresses (user_id, address, display, verified_at) VALUES (?, ?, ?, ?)";
        self.db.execute(put, params![person, address.lookup, address.display, Text(self.now)])?;
        Ok(())
    }

    /// Who a person is at each provider that signs them in, the first that they added first.
    pub fn identities(&self, person: &str) -> Result<Vec<Identity>> {
        let mut identities = self.db.prepare_cached(&format!("{IDENTITY} WHERE user_id = ? ORDER BY created_at, id"))?;
        let identities = identities.query_map([person], Identity::read)?;
        Ok(identities.collect::<rusqlite::Result<_>>()?)
    }

    /// Whoever is this at an issuer.
    pub fn identity(&self, issuer: &str, subject: &str) -> Result<Option<Identity>> {
        Ok(self.db.prepare_cached(&format!("{IDENTITY} WHERE issuer = ? AND subject = ?"))?.query_one([issuer, subject], Identity::read).optional()?)
    }

    /// Has a person sign in with it too. They have one of each provider, and nobody else has the same.
    pub fn add_identity(&self, person: &str, identity: &NewIdentity) -> Result<Outcome<Added>> {
        self.change(|| {
            if let Some(has) = self.identity(&identity.issuer, &identity.subject)? {
                let is_own = has.user_id == person && has.provider == identity.provider;
                return Ok(if is_own { Ok(Added { identity: Some(has), added: false }) } else { Err(Refusal::IdentityTaken) });
            }
            if self.identities(person)?.iter().any(|has| has.provider == identity.provider) {
                return Ok(Err(Refusal::ProviderTaken));
            }
            self.put_identity(person, identity)?;
            Ok(Ok(Added { identity: self.identity(&identity.issuer, &identity.subject)?, added: true }))
        })
    }

    pub(super) fn put_identity(&self, person: &str, identity: &NewIdentity) -> Result<()> {
        let NewIdentity { id, provider, issuer, subject } = identity;
        let put = "INSERT INTO account_identities (id, user_id, provider, issuer, subject, created_at) VALUES (?, ?, ?, ?, ?, ?)";
        self.db.execute(put, params![id, person, provider, issuer, subject, Text(self.now)])?;
        Ok(())
    }

    /// Notes that somebody signed in with it.
    pub fn used_identity(&self, id: &str) -> Result<()> {
        self.db.execute("UPDATE account_identities SET last_used_at = ? WHERE id = ?", params![Text(self.now), id])?;
        Ok(())
    }

    /// False where they have no such one.
    pub fn remove_identity(&self, person: &str, id: &str) -> Result<bool> {
        Ok(self.db.execute("DELETE FROM account_identities WHERE id = ? AND user_id = ?", [id, person])? > 0)
    }

    /// Of each person without a password, who they are at which provider.
    pub fn without_password(&self) -> Result<Vec<WithoutPassword>> {
        let mut people = self.db.prepare(
            "SELECT u.id, i.provider, i.issuer FROM users u LEFT JOIN account_identities i ON i.user_id = u.id WHERE u.kind = 'person' AND u.password = '' ORDER BY u.id",
        )?;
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
    pub fn sign_out_everyone(&self) -> Result<SignedOut> {
        self.change(|| {
            let sessions = self.db.execute("DELETE FROM sessions", [])?;
            let devices = self.db.execute("DELETE FROM devices", [])?;
            self.db.execute("DELETE FROM channel_links WHERE channel = 'device'", [])?;
            self.db.execute("DELETE FROM device_waits", [])?;
            let resets = self.db.execute("DELETE FROM password_resets", [])?;
            let apps = self.db.execute("DELETE FROM oauth_grants", [])?;
            self.db.execute("DELETE FROM oauth_codes", [])?;
            let connectors = self.db.execute("UPDATE connectors SET hash = NULL, first_used_at = NULL WHERE hash IS NOT NULL", [])?;
            Ok(SignedOut { sessions, devices, resets, apps, connectors })
        })
    }
}

//! The passkeys in `hub.sqlite`.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use tilee_kit::secrets::random;
use tilee_storage::{Everyone, Result, Text, Time};

use super::ceremony::NewPasskey;
use super::cose::Algorithm;

/// How many a person may have.
pub(super) const MOST: usize = 10;

/// How a device can be reached. A browser that is asked about the passkey again gets to know it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Transport {
    Ble,
    Cable,
    Hybrid,
    Internal,
    Nfc,
    SmartCard,
    Usb,
    #[serde(other)]
    Unknown,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Passkey {
    pub id: String,
    pub person: String,
    /// As the device gave it.
    pub key: Vec<u8>,
    /// The number of its algorithm.
    pub algorithm: i64,
    /// The host it was made for.
    pub host: String,
    pub name: String,
    pub synced: bool,
    pub created_at: Time,
    pub last_used_at: Option<Time>,
}

impl Passkey {
    pub(crate) fn algorithm_name(&self) -> String {
        Algorithm::of(self.algorithm).map_or_else(|| format!("COSE {}", self.algorithm), |algorithm| algorithm.name().to_owned())
    }
}

/// Whether a passkey may have this id: `pk_` and 16 characters.
pub(super) fn is_id(text: &str) -> bool {
    text.strip_prefix("pk_").is_some_and(|id| id.len() == 16 && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_')))
}

const COLUMNS: &str = "id, user_id, public_key, algorithm, rp_id, name, backed_up, created_at, last_used_at";

fn read(row: &Row<'_>) -> rusqlite::Result<Passkey> {
    Ok(Passkey {
        id: row.get(0)?,
        person: row.get(1)?,
        key: row.get(2)?,
        algorithm: row.get(3)?,
        host: row.get(4)?,
        name: row.get(5)?,
        synced: row.get(6)?,
        created_at: row.get::<_, Text>(7)?.0,
        last_used_at: row.get::<_, Option<Text>>(8)?.map(|at| at.0),
    })
}

/// A person's, the oldest first.
pub(super) fn of(everyone: &Everyone<'_>, person: &str) -> Result<Vec<Passkey>> {
    let mut all = everyone.db().prepare_cached(&format!("SELECT {COLUMNS} FROM passkeys WHERE user_id = ? ORDER BY created_at, id"))?;
    let all = all.query_map([person], read)?;
    Ok(all.collect::<rusqlite::Result<_>>()?)
}

/// The one with this credential, by the name that the device has for it.
pub(super) fn of_credential(everyone: &Everyone<'_>, credential: &str) -> Result<Option<Passkey>> {
    let mut one = everyone.db().prepare_cached(&format!("SELECT {COLUMNS} FROM passkeys WHERE credential_id = ?"))?;
    Ok(one.query_one([credential], read).optional()?)
}

/// What a browser is to know of the ones that the person has for this host, so that no device makes a second one.
pub(super) fn credentials(everyone: &Everyone<'_>, person: &str, host: &str) -> Result<Vec<(String, Vec<Transport>)>> {
    let mut all = everyone.db().prepare_cached("SELECT credential_id, transports FROM passkeys WHERE user_id = ? AND rp_id = ? ORDER BY created_at, id")?;
    let all = all.query_map([person, host], |row| Ok((row.get(0)?, serde_json::from_str(&row.get::<_, String>(1)?).unwrap_or_default())))?;
    Ok(all.collect::<rusqlite::Result<_>>()?)
}

/// `None` if somebody has a passkey of this credential already.
pub(super) fn add(everyone: &Everyone<'_>, person: &str, name: String, made: NewPasskey, (origin, host): (&str, &str)) -> Result<Option<Passkey>> {
    let passkey = Passkey {
        id: format!("pk_{}", random::<12>()),
        person: person.to_owned(),
        key: made.key,
        algorithm: made.algorithm.number(),
        host: host.to_owned(),
        name,
        synced: made.synced,
        created_at: everyone.now(),
        last_used_at: None,
    };
    let mut add = everyone.db().prepare_cached(&format!(
        "INSERT INTO passkeys ({COLUMNS}, credential_id, counter, origin, transports, device_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
         ON CONFLICT (credential_id) DO NOTHING"
    ))?;
    let added = add.execute(params![
        passkey.id,
        passkey.person,
        passkey.key,
        passkey.algorithm,
        passkey.host,
        passkey.name,
        passkey.synced,
        Text(passkey.created_at),
        URL_SAFE_NO_PAD.encode(made.credential),
        made.counter,
        origin,
        serde_json::to_string(&made.transports)?,
        if made.may_be_synced { "multiDevice" } else { "singleDevice" },
    ])?;
    Ok((added > 0).then_some(passkey))
}

pub(super) fn rename(everyone: &Everyone<'_>, person: &str, id: &str, name: &str) -> Result<Option<Passkey>> {
    let mut rename = everyone.db().prepare_cached(&format!("UPDATE passkeys SET name = ? WHERE id = ? AND user_id = ? RETURNING {COLUMNS}"))?;
    Ok(rename.query_one([name, id, person], read).optional()?)
}

pub(super) fn remove(everyone: &Everyone<'_>, person: &str, id: &str) -> Result<bool> {
    Ok(everyone.db().execute("DELETE FROM passkeys WHERE id = ? AND user_id = ?", [id, person])? > 0)
}

/// How many there were.
pub(super) fn remove_all(everyone: &Everyone<'_>, person: &str) -> Result<usize> {
    Ok(everyone.db().execute("DELETE FROM passkeys WHERE user_id = ?", [person])?)
}

/// Of each account that has any its handle, how many they are, and when one was last used.
pub(super) fn of_each(everyone: &Everyone<'_>) -> Result<Vec<(String, u32, Option<String>)>> {
    let mut each = everyone.db().prepare("SELECT u.handle, COUNT(*), MAX(p.last_used_at) FROM passkeys p JOIN users u ON u.id = p.user_id GROUP BY u.id ORDER BY u.id")?;
    let each = each.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
    Ok(each.collect::<rusqlite::Result<_>>()?)
}

/// The counter that the device sent last. `None` for a passkey that is gone.
pub(super) fn counter(everyone: &Everyone<'_>, id: &str) -> Result<Option<u32>> {
    Ok(everyone.db().prepare_cached("SELECT counter FROM passkeys WHERE id = ?")?.query_one([id], |row| row.get(0)).optional()?)
}

pub(super) fn used(everyone: &Everyone<'_>, id: &str, counter: u32, synced: bool) -> Result<()> {
    let mut used = everyone.db().prepare_cached("UPDATE passkeys SET counter = ?, backed_up = ?, last_used_at = ? WHERE id = ?")?;
    used.execute(params![counter, synced, Text(everyone.now()), id])?;
    Ok(())
}

/// What a person's devices know the account by: a random text, as its handle is public.
pub(super) fn user_handle(everyone: &Everyone<'_>, person: &str) -> Result<Option<String>> {
    let mut handle = everyone.db().prepare_cached("SELECT user_handle FROM passkey_users WHERE user_id = ?")?;
    Ok(handle.query_one([person], |row| row.get(0)).optional()?)
}

/// The same, which is made for the first passkey.
pub(super) fn user_handle_for_new(everyone: &Everyone<'_>, person: &str) -> Result<String> {
    if let Some(handle) = user_handle(everyone, person)? {
        return Ok(handle);
    }
    let handle = random::<32>();
    everyone.db().execute("INSERT INTO passkey_users (user_id, user_handle) VALUES (?, ?)", [person, &handle])?;
    Ok(handle)
}

/// Notes the host of this server, and gives the one that was noted last.
pub(super) fn note_host(everyone: &Everyone<'_>, host: &str) -> Result<Option<String>> {
    let last = everyone.db().prepare("SELECT value FROM passkey_server WHERE key = 'rp_id'")?.query_one([], |row| row.get(0)).optional()?;
    everyone.db().execute("INSERT INTO passkey_server (key, value) VALUES ('rp_id', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [host])?;
    Ok(last)
}

/// How many passkeys there are for each other host, and of how many accounts.
pub(super) fn of_other_hosts(everyone: &Everyone<'_>, host: &str) -> Result<Vec<(String, u32, u32)>> {
    let mut others = everyone.db().prepare("SELECT rp_id, COUNT(*), COUNT(DISTINCT user_id) FROM passkeys WHERE rp_id <> ? GROUP BY rp_id ORDER BY rp_id")?;
    let others = others.query_map([host], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
    Ok(others.collect::<rusqlite::Result<_>>()?)
}

/// How many accounts have passkeys for other hosts.
pub(super) fn accounts_of_other_hosts(everyone: &Everyone<'_>, host: &str) -> Result<u32> {
    Ok(everyone.db().query_one("SELECT COUNT(DISTINCT user_id) FROM passkeys WHERE rp_id <> ?", [host], |row| row.get(0))?)
}

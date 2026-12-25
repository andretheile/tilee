//! The connectors and their tokens in `hub.sqlite`.

use rusqlite::{OptionalExtension, Row, params};
use tilee_kit::secrets::{hash, random, random_secret};
use tilee_rules::names::ConnectorName;
use tilee_storage::{Everyone, Result, Text, Time};

use crate::secrets::Held;

/// What every token of a connector begins with.
pub(crate) const TOKEN: &str = "bc_";
/// How many an account may have.
pub(super) const MOST: usize = 1;

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Connector {
    pub id: String,
    pub name: String,
    pub created_at: Time,
    /// A new password ends the token. The connector stays, and the person makes a new one for it.
    pub has_token: bool,
    pub first_used_at: Option<Time>,
    pub last_seen_at: Option<Time>,
}

const COLUMNS: &str = "id, name, created_at, hash IS NOT NULL, first_used_at, last_seen_at";

fn read(row: &Row<'_>) -> rusqlite::Result<Connector> {
    let time = |at| Ok::<_, rusqlite::Error>(row.get::<_, Option<Text>>(at)?.map(|at| at.0));
    Ok(Connector { id: row.get(0)?, name: row.get(1)?, created_at: row.get::<_, Text>(2)?.0, has_token: row.get(3)?, first_used_at: time(4)?, last_seen_at: time(5)? })
}

pub(super) fn all(everyone: &Everyone<'_>, account: &str) -> Result<Vec<Connector>> {
    let mut all = everyone.db().prepare_cached(&format!("SELECT {COLUMNS} FROM connectors WHERE user_id = ? ORDER BY name"))?;
    let all = all.query_map([account], read)?;
    Ok(all.collect::<rusqlite::Result<_>>()?)
}

pub(super) fn get(everyone: &Everyone<'_>, account: &str, id: &str) -> Result<Option<Connector>> {
    let mut one = everyone.db().prepare_cached(&format!("SELECT {COLUMNS} FROM connectors WHERE user_id = ? AND id = ?"))?;
    Ok(one.query_one([account, id], read).optional()?)
}

pub(super) enum Made {
    /// The connector, and its token, which nobody can be shown again.
    New(Connector, String),
    /// The account has as many as it may have.
    Enough,
    /// It has one of this name.
    Taken,
}

pub(super) fn make(everyone: &Everyone<'_>, account: &str, name: &ConnectorName) -> Result<Made> {
    let there = all(everyone, account)?;
    if there.len() >= MOST {
        return Ok(Made::Enough);
    }
    if there.iter().any(|connector| connector.name == **name) {
        return Ok(Made::Taken);
    }
    let token = new_token();
    let connector = Connector { id: format!("cn_{}", random::<9>()), name: name.to_string(), created_at: everyone.now(), has_token: true, first_used_at: None, last_seen_at: None };
    let mut add = everyone.db().prepare_cached("INSERT INTO connectors (id, user_id, name, hash, created_at) VALUES (?, ?, ?, ?, ?)")?;
    add.execute(params![connector.id, account, connector.name, hash(&token), Text(connector.created_at)])?;
    Ok(Made::New(connector, token))
}

/// A new token in the place of the one it had, which holds no longer; `None` where there is no such connector. What the
/// connector said of its secrets goes too: the next one to come may be another box.
pub(super) fn renew(everyone: &Everyone<'_>, account: &str, id: &str) -> Result<Option<String>> {
    let token = new_token();
    let mut renew = everyone.db().prepare_cached("UPDATE connectors SET hash = ?, first_used_at = NULL WHERE id = ? AND user_id = ?")?;
    if renew.execute([&hash(&token), id, account])? == 0 {
        return Ok(None);
    }
    everyone.db().prepare_cached("DELETE FROM connector_secret_reports WHERE connector_id = ?")?.execute([id])?;
    Ok(Some(token))
}

fn new_token() -> String {
    format!("{TOKEN}{}", random_secret())
}

/// Its yeses and what it said of its secrets go with it.
pub(super) fn remove(everyone: &Everyone<'_>, account: &str, id: &str) -> Result<bool> {
    Ok(everyone.db().prepare_cached("DELETE FROM connectors WHERE id = ? AND user_id = ?")?.execute([id, account])? > 0)
}

/// Whose token it is.
pub(super) struct Bearer {
    pub account: String,
    pub id: String,
    pub name: String,
    /// It was never used before.
    pub is_new: bool,
}

/// `None` too while the account is not served.
pub(super) fn bearer(everyone: &Everyone<'_>, token: &str) -> Result<Option<Bearer>> {
    let mut found =
        everyone.db().prepare_cached("SELECT c.user_id, c.id, c.name, c.first_used_at IS NULL FROM connectors c JOIN standing u ON u.id = c.user_id WHERE c.hash = ?")?;
    Ok(found.query_one([token], |row| Ok(Bearer { account: row.get(0)?, id: row.get(1)?, name: row.get(2)?, is_new: row.get(3)? })).optional()?)
}

/// Notes the first use of a token. True for the one request that did.
pub(super) fn note_first_use(everyone: &Everyone<'_>, token: &str) -> Result<bool> {
    let mut note = everyone.db().prepare_cached("UPDATE connectors SET first_used_at = ? WHERE hash = ? AND first_used_at IS NULL")?;
    Ok(note.execute(params![Text(everyone.now()), token])? > 0)
}

/// It is there now, or was until now.
pub(super) fn saw(everyone: &Everyone<'_>, id: &str) -> Result<()> {
    everyone.db().prepare_cached("UPDATE connectors SET last_seen_at = ? WHERE id = ?")?.execute(params![Text(everyone.now()), id])?;
    Ok(())
}

/// Keeps which secrets a connector says it has. Whether they are others than before.
pub(super) fn keep_held(everyone: &Everyone<'_>, id: &str, held: &[Held]) -> Result<bool> {
    let changed = self::held(everyone, id)? != held;
    let mut keep = everyone.db().prepare_cached(
        "INSERT INTO connector_secret_reports (connector_id, names, reported_at) VALUES (?, ?, ?)
         ON CONFLICT (connector_id) DO UPDATE SET names = excluded.names, reported_at = excluded.reported_at",
    )?;
    keep.execute(params![id, serde_json::to_string(held)?, Text(everyone.now())])?;
    Ok(changed)
}

/// The secrets that a connector said it has, by their names; none before it said so.
pub(super) fn held(everyone: &Everyone<'_>, id: &str) -> Result<Vec<Held>> {
    let mut held = everyone.db().prepare_cached("SELECT names FROM connector_secret_reports WHERE connector_id = ?")?;
    let held: Option<String> = held.query_one([id], |row| row.get(0)).optional()?;
    // A damaged row says nothing: the connector says it again whenever it connects.
    Ok(held.and_then(|held| serde_json::from_str(&held).ok()).unwrap_or_default())
}

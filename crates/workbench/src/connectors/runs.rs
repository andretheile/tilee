//! What a connector is to run: the files that the workspace sent last of a tile, and the person's yes to exactly those.

use std::collections::{BTreeMap, HashSet};

use rusqlite::{OptionalExtension, params};
use tilee_storage::{Everyone, Result, Text, Time};

use super::home::HomeAddress;

/// A tile's files as they came last. Their digest names them.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Files {
    /// The connector they are for, by its name: it need not be there.
    pub connector: String,
    pub digest: String,
    pub commit: Option<String>,
}

/// Those of each of the account's tiles.
pub(super) fn files(everyone: &Everyone<'_>, account: &str) -> Result<BTreeMap<String, Files>> {
    let mut files = everyone.db().prepare_cached("SELECT widget, connector, digest, commit_sha FROM tile_runs WHERE user_id = ?")?;
    let files = files.query_map([account], |row| Ok((row.get(0)?, Files { connector: row.get(1)?, digest: row.get(2)?, commit: row.get(3)? })))?;
    Ok(files.collect::<rusqlite::Result<_>>()?)
}

/// Whether they are others than before, or for another connector.
pub(super) fn keep_files(everyone: &Everyone<'_>, account: &str, tile: &str, new: &Files, bytes: u32) -> Result<bool> {
    let before = files(everyone, account)?.remove(tile);
    let mut keep = everyone.db().prepare_cached(
        "INSERT INTO tile_runs (user_id, widget, connector, digest, commit_sha, bytes, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, widget) DO UPDATE SET connector = excluded.connector, digest = excluded.digest, commit_sha = excluded.commit_sha, bytes = excluded.bytes,
           uploaded_at = excluded.uploaded_at",
    )?;
    keep.execute(params![account, tile, new.connector, new.digest, new.commit, bytes, Text(everyone.now())])?;
    Ok(before.is_none_or(|before| (before.connector, before.digest) != (new.connector.clone(), new.digest.clone())))
}

/// The tile runs at no connector any more. Answers the name of the one it ran at.
pub(super) fn drop_files(everyone: &Everyone<'_>, account: &str, tile: &str) -> Result<Option<String>> {
    let mut gone = everyone.db().prepare_cached("DELETE FROM tile_runs WHERE user_id = ? AND widget = ? RETURNING connector")?;
    Ok(gone.query_one([account, tile], |row| row.get(0)).optional()?)
}

/// The digests of all files that are still named, by a tile or by a yes.
pub(super) fn named(everyone: &Everyone<'_>, account: &str) -> Result<HashSet<String>> {
    let mut named = everyone.db().prepare_cached(
        "SELECT digest FROM tile_runs WHERE user_id = ?1
         UNION SELECT y.digest FROM tile_run_approvals y JOIN connectors c ON c.id = y.connector_id WHERE c.user_id = ?1",
    )?;
    let named = named.query_map([account], |row| row.get(0))?;
    Ok(named.collect::<rusqlite::Result<_>>()?)
}

/// The person let a connector run a tile's files, and said where each place that the tile names is. Only the latest yes
/// of a tile counts, so files that go back to an earlier state ask again.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Yes {
    pub digest: String,
    pub reaches: BTreeMap<String, HomeAddress>,
    pub at: Time,
}

/// Those to a connector, by tile.
pub(super) fn yeses(everyone: &Everyone<'_>, connector: &str) -> Result<BTreeMap<String, Yes>> {
    let mut yeses = everyone.db().prepare_cached("SELECT widget, digest, reaches, approved_at FROM tile_run_approvals WHERE connector_id = ?")?;
    let yeses = yeses.query_map([connector], |row| {
        // A damaged row has no addresses, and so its script reaches nothing.
        let reaches = serde_json::from_str(row.get_ref(2)?.as_str()?).unwrap_or_default();
        Ok((row.get(0)?, Yes { digest: row.get(1)?, reaches, at: row.get::<_, Text>(3)?.0 }))
    })?;
    Ok(yeses.collect::<rusqlite::Result<_>>()?)
}

pub(super) fn say_yes(everyone: &Everyone<'_>, connector: &str, tile: &str, digest: &str, reaches: &BTreeMap<String, HomeAddress>, person: &str) -> Result<()> {
    let mut say = everyone.db().prepare_cached(
        "INSERT INTO tile_run_approvals (connector_id, widget, digest, reaches, approved_at, approved_by) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (connector_id, widget) DO UPDATE SET digest = excluded.digest, reaches = excluded.reaches, approved_at = excluded.approved_at,
           approved_by = excluded.approved_by",
    )?;
    say.execute(params![connector, tile, digest, serde_json::to_string(reaches)?, Text(everyone.now()), person])?;
    Ok(())
}

pub(super) fn take_back(everyone: &Everyone<'_>, connector: &str, tile: &str) -> Result<bool> {
    Ok(everyone.db().prepare_cached("DELETE FROM tile_run_approvals WHERE connector_id = ? AND widget = ?")?.execute([connector, tile])? > 0)
}

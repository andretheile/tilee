//! What is kept of an account's workspace: when it was last heard from, and whose computer it runs on.

use rusqlite::OptionalExtension as _;
use serde::Serialize;
use tilee_kit::{Answer, Everyone, Refusal, Time};
use tilee_storage::WorkspaceMode;

/// How a workspace stands, as pages are told it (`workspace` in many answers, and the event of that name).
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub online: bool,
    /// When it was last heard from, which is now while it is connected; `None` when it never was.
    pub last_seen: Option<Time>,
    /// It runs on its person's own computer, and not on the server.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub own_machine: bool,
}

impl Status {
    pub(crate) fn of(everyone: &Everyone<'_>, account: &str, online: bool) -> Answer<Self> {
        let last_seen = if online { Some(everyone.now()) } else { last_seen(everyone, account)? };
        Ok(Self { online, last_seen, own_machine: mode(everyone, account)? == Some(WorkspaceMode::Byo) })
    }
}

/// The workspace was heard from just now. Whether that is the first time ever. An account that is gone meanwhile has
/// nothing kept.
pub(crate) fn seen(everyone: &Everyone<'_>, account: &str) -> Answer<bool> {
    let is_first = last_seen(everyone, account)?.is_none();
    let mut keep = everyone.db().prepare_cached(
        "INSERT INTO workspace_state (user_id, last_seen_at) SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM users WHERE id = ?1)
         ON CONFLICT (user_id) DO UPDATE SET last_seen_at = excluded.last_seen_at",
    )?;
    keep.execute([account, &everyone.now().to_string()])?;
    Ok(is_first)
}

fn last_seen(everyone: &Everyone<'_>, account: &str) -> Answer<Option<Time>> {
    time(everyone, "SELECT last_seen_at FROM workspace_state WHERE user_id = ?", account)
}

/// Since when it counts that the workspace itself says that it runs with separate users; `None` when it does not count at all.
pub(crate) fn believed_since(everyone: &Everyone<'_>, account: &str) -> Answer<Option<Time>> {
    if everyone.db().prepare_cached("SELECT 1 FROM separate_users WHERE user_id = ?")?.exists([account])? {
        return Ok(Some(Time(0)));
    }
    if mode(everyone, account)? != Some(WorkspaceMode::Byo) {
        return Ok(None);
    }
    time(everyone, "SELECT created_at FROM workspace_tokens WHERE user_id = ?", account)
}

fn mode(everyone: &Everyone<'_>, account: &str) -> Answer<Option<WorkspaceMode>> {
    Ok(everyone.db().prepare_cached("SELECT workspace_mode FROM users WHERE id = ?")?.query_one([account], |row| row.get(0)).optional()?)
}

fn time(everyone: &Everyone<'_>, sql: &str, account: &str) -> Answer<Option<Time>> {
    let found: Option<Option<String>> = everyone.db().prepare_cached(sql)?.query_one([account], |row| row.get(0)).optional()?;
    found.flatten().map(|at| at.parse()).transpose().map_err(Refusal::broken)
}

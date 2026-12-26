//! What is kept of an account's workspace: when it was last heard from, and whose computer it runs on.

use std::sync::Arc;

use rusqlite::OptionalExtension as _;
use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::{Answer, Everyone, Kit, Refusal, Time};
use tilee_storage::WorkspaceMode;

use crate::{SetupChanged, Sleeping};

/// How a workspace stands, as pages are told it (`workspace` in many answers, and the event of that name).
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "WorkspaceStatus")]
pub struct Status {
    pub online: bool,
    /// When it was last heard from, which is now while it is connected; `None` when it never was.
    pub last_seen: Option<Time>,
    /// It runs on its person's own computer, and not on the server.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[schemars(extend("const" = true))]
    pub own_machine: bool,
    /// How it sleeps, on a server that has machines for workspaces.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sleep: Option<Sleeping>,
}

impl Status {
    pub(crate) fn of(everyone: &Everyone<'_>, account: &str, online: bool, sleep: Option<Sleeping>) -> Answer<Self> {
        let last_seen = if online { Some(everyone.now()) } else { last_seen(everyone, account)? };
        Ok(Self { online, last_seen, own_machine: mode(everyone, account)? == Some(WorkspaceMode::Byo), sleep })
    }
}

/// The workspace was heard from just now. After the first time ever it is one that is there. An account that is gone
/// meanwhile has nothing kept.
pub(crate) fn seen(kit: &Arc<Kit>, everyone: &Everyone<'_>, account: &str) -> Answer<()> {
    let is_first = last_seen(everyone, account)?.is_none();
    let mut keep = everyone.db().prepare_cached(
        "INSERT INTO workspace_state (user_id, last_seen_at) SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM users WHERE id = ?1)
         ON CONFLICT (user_id) DO UPDATE SET last_seen_at = excluded.last_seen_at",
    )?;
    keep.execute([account, &everyone.now().to_string()])?;
    if is_first {
        let (kit, account) = (Arc::clone(kit), account.into());
        everyone.after(move || kit.tell(&SetupChanged { account }));
    }
    Ok(())
}

pub(crate) fn last_seen(everyone: &Everyone<'_>, account: &str) -> Answer<Option<Time>> {
    time(everyone, "SELECT last_seen_at FROM workspace_state WHERE user_id = ?", account)
}

fn mode(everyone: &Everyone<'_>, account: &str) -> Answer<Option<WorkspaceMode>> {
    Ok(everyone.db().prepare_cached("SELECT workspace_mode FROM users WHERE id = ?")?.query_one([account], |row| row.get(0)).optional()?)
}

fn time(everyone: &Everyone<'_>, sql: &str, account: &str) -> Answer<Option<Time>> {
    let found: Option<Option<String>> = everyone.db().prepare_cached(sql)?.query_one([account], |row| row.get(0)).optional()?;
    found.flatten().map(|at| at.parse()).transpose().map_err(Refusal::broken)
}

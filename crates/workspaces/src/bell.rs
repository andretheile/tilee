//! What there is to say of workspaces in the list behind the bell.
//!
//! None of it waits for an answer. A workspace that sleeps is no trouble, and neither is one that somebody never connected.

use std::sync::Arc;

use serde_json::json;
use tilee_channels::{Asker, Notice};
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Everyone, Kit, Refusal};
use tilee_storage::WorkspaceMode;

use crate::jobs::Job;
use crate::{RemovalsChanged, SetupState, SleepState, Sleeping, Status, Workspaces};

const CHANGED: &str = "notices";
/// So many of each kind are listed at most.
const MOST: usize = 50;

/// Has the pages of those who run the server ask for their list again when it says something else.
pub(crate) fn tells(kit: &Arc<Kit>) {
    let live = kit.live.clone();
    kit.on(move |RemovalsChanged: &RemovalsChanged| live.tell(&Topic::Operators, &Event::changed(CHANGED)));
}

/// It went on with making the workspace of an account, which may have failed or be tried again.
pub(crate) fn made(kit: &Kit, account: &Arc<str>) {
    for page in [Topic::Account(Arc::clone(account)), Topic::Operators] {
        kit.live.tell(&page, &Event::changed(CHANGED));
    }
}

/// Shows the pages of an account how its workspace stands now.
pub(crate) fn show(kit: &Kit, account: &Arc<str>, status: &Status) {
    let page = Topic::Account(Arc::clone(account));
    kit.live.tell(&page, &Event::new("workspace", status));
    kit.live.tell(&page, &Event::changed(CHANGED));
}

impl Workspaces {
    /// What is wrong with the workspace of an account: it could not be made, did not wake, or is away. Besides, for those
    /// who run the server, whose could not be made and whose they have to remove by hand.
    pub async fn notices(self, asker: Asker) -> Answer<Vec<Notice>> {
        if asker.only_waiting {
            return Ok(Vec::new());
        }
        let kit = Arc::clone(&self.kit);
        kit.look_at_all(move |everyone| {
            let mut notices = self.troubles(everyone, &asker.account)?;
            if asker.is_admin {
                notices.extend(self.not_made(everyone)?);
                notices.extend(to_remove(everyone)?);
            }
            Ok(notices)
        })
        .await
    }

    fn troubles(&self, everyone: &Everyone<'_>, account: &str) -> Answer<Vec<Notice>> {
        let Some(account) = everyone.account(account)?.filter(|account| account.workspace_mode != WorkspaceMode::Hub) else { return Ok(Vec::new()) };
        let (setup, status) = (self.setup(everyone, &account)?, self.status(everyone, &account.id)?);
        let mut troubles = Vec::new();
        if setup.state == SetupState::Failed {
            let since = setup.since.map(|since| since.to_string()).unwrap_or_default();
            troubles.push(Notice::problem(format!("workspace-failed:{since}"), &json!({ "kind": "workspace-failed" })));
        }
        if let Some(Sleeping { since, failed: Some(reason), .. }) = status.sleep {
            troubles.push(Notice::problem(format!("wake-failed:{since}"), &json!({ "kind": "wake-failed", "reason": reason })).at(since));
        }
        let is_awake = status.sleep.is_none_or(|sleep| sleep.state == SleepState::Awake);
        if let Some(seen) = status.last_seen.filter(|_| is_awake && !status.online) {
            let facts = json!({ "kind": "workspace-offline", "lastSeen": seen, "mode": account.workspace_mode });
            troubles.push(Notice::problem(format!("workspace-offline:{seen}"), &facts).at(seen));
        }
        Ok(troubles)
    }

    /// The accounts whose workspaces the machines could not make. Without machines nobody tried.
    fn not_made(&self, everyone: &Everyone<'_>) -> Answer<Vec<Notice>> {
        let failed = if self.machines.is_some() { Job::that_failed(everyone, MOST)? } else { Vec::new() };
        let notice =
            |Job { handle, since, .. }| Notice::for_admins(format!("admin-workspace-failed:{handle}"), &json!({ "kind": "admin-workspace-failed", "handle": handle })).at(since);
        Ok(failed.into_iter().map(notice).collect())
    }
}

fn to_remove(everyone: &Everyone<'_>) -> Answer<Vec<Notice>> {
    let removals = everyone.removals()?.into_iter().take(MOST);
    let notices = removals.map(|removal| {
        let facts = json!({ "kind": "admin-removal", "handle": removal.handle, "deletedAt": removal.deleted_at });
        Ok(Notice::for_admins(format!("admin-removal:{}", removal.handle), &facts).at(removal.since.parse().map_err(Refusal::broken)?))
    });
    notices.collect()
}

//! What becomes of a workspace that the server made when its account is deleted. Its machine removes it; where that does
//! not, whoever runs the server is asked to do it by hand. The person was told in how many days their files are gone, so it
//! is never forgotten: it waits in the administrators' list, longer than anything else is known of the account.

use std::sync::Arc;
use std::time::Duration;

use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::{Answer, Everyone, Kit, Refusal, Time};
use tilee_rules::mails::Report;
use tilee_storage::{self as storage, Profile, WorkspaceMode};

use crate::jobs::{Job, Removing, State};
use crate::{Workspaces, holds, machines, stand};

/// In how many days the files are gone when somebody removes them by hand, as the person is told.
const BY_HAND: i64 = 7;
const DAY: i64 = 24 * 60 * 60 * 1000;

/// In the place of a job's id: nothing is to be removed, or no machine is there to do it.
const NOTHING: &str = "none";
const NO_MACHINE: &str = "no_provisioner";

/// News: [`Workspaces::removals`] says something else now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RemovalsChanged;

/// The workspace of a deleted account that waits for somebody to remove it by hand.
#[derive(Debug, Serialize, JsonSchema)]
#[schemars(rename = "WorkspaceRemoval")]
pub struct Removal {
    #[serde(flatten)]
    is: storage::Removal,
    /// What does it, on the server.
    command: String,
}

/// How long is waited for a machine.
#[derive(Clone, Copy)]
pub(crate) struct Waits {
    /// Until it has removed a workspace.
    removed: Duration,
    /// Until it has said when the files of that go.
    days: Duration,
}

impl Waits {
    pub fn of(kit: &Kit) -> Self {
        let wait = |name, minutes: u64| kit.tuning.wait(name, Duration::from_secs(minutes * 60));
        Self { removed: wait("deletion-remove", 60), days: wait("deletion-inventory", 10) }
    }
}

impl Workspaces {
    /// The account is deleted, and whoever holds its workspace holds it no more.
    pub(crate) fn forget(&self, account: &Arc<str>) {
        let (kit, account) = (Arc::clone(&self.kit), Arc::clone(account));
        self.kit.work.begin(async move {
            let (data, of) = (kit.settings.data_dir.clone(), Arc::clone(&account));
            if let Err(error) = kit.change_all(move |everyone| holds::release(everyone, &data, &of, None)).await {
                kit.log.warn("hold.not-forgotten", &[("account", &format_args!("@{account}")), ("error", &error)]);
            }
        });
    }

    /// Ends the token of an account that is being deleted, and begins to remove its workspace if the server made one. The
    /// answer is what [`Self::left`] is asked with; `None` while something else is still done to the workspace, which ends
    /// by itself. Asked again, it changes nothing more.
    pub fn leave(&self, everyone: &Everyone<'_>, account: &Profile) -> Answer<Option<String>> {
        self.tokens.end_any(everyone, &account.id)?;
        if account.workspace_mode != WorkspaceMode::Provisioned {
            // It may have had one of the server's before.
            Job::forget(everyone, &account.handle)?;
            return Ok(Some(NOTHING.to_owned()));
        }
        let was_there = stand::last_seen(everyone, &account.id)?.is_some();
        if let Some(machines) = &self.machines {
            return Ok(match machines.jobs.remove(everyone, &account.handle, was_there)? {
                Removing::Nothing => Some(NOTHING.to_owned()),
                Removing::With(job) => Some(job),
                Removing::Later => None,
            });
        }
        let is_there = was_there || Job::that_began(everyone, &account.handle)?.is_some();
        Job::forget(everyone, &account.handle)?;
        Ok(Some(if is_there { NO_MACHINE } else { NOTHING }.to_owned()))
    }

    /// In how many days nothing is left of the workspace of a deleted account, or 0 if there was none; `None` while that is
    /// not known. `job` is what [`Self::leave`] answered, and `since` is when the deletion began.
    ///
    /// Whatever no machine removed is by then in the administrators' list.
    pub fn left(&self, everyone: &Everyone<'_>, handle: &str, job: &str, since: Time) -> Answer<Option<i64>> {
        if job == NOTHING {
            return Ok(Some(0));
        }
        if job == NO_MACHINE {
            return self.waits_for_somebody(everyone, handle, since, NO_MACHINE);
        }
        // Without its job this was answered before.
        let Some(job) = Job::with_id(everyone, job)? else { return Ok(Some(BY_HAND)) };
        let days = match job.state {
            State::Done => self.days_after(everyone, &job)?,
            State::Failed => self.waits_for_somebody(everyone, handle, since, job.code.as_deref().unwrap_or("failed"))?,
            // Its machine may still do it, and is not told otherwise.
            _ if everyone.now() >= job.created_at + self.leaving.removed => return self.waits_for_somebody(everyone, handle, since, NO_MACHINE),
            _ => None,
        };
        if days.is_some() {
            Job::forget(everyone, handle)?;
        }
        Ok(days)
    }

    /// How long the machine that removed a workspace keeps its files. It says that in what it lists next; if that does not
    /// come, by what it said of the job.
    fn days_after(&self, everyone: &Everyone<'_>, job: &Job) -> Answer<Option<i64>> {
        let listed = self.machines.as_ref().and_then(|machines| machines.jobs.files_go(everyone, &job.handle, job.since));
        if listed.is_none() && everyone.now() < job.since + self.leaving.days {
            return Ok(None);
        }
        let said = || job.message.as_ref()?.split_once("deleted on ")?.1.split_inclusive('Z').next()?.parse().ok();
        let Some(Time(goes)) = listed.or_else(said) else {
            self.kit.log.info("account.remove-days", &[("account", &format_args!("@{}", job.handle)), ("why", &"its machine did not say when the files go")]);
            return Ok(Some(BY_HAND));
        };
        Ok(Some((goes - job.since.0 + DAY - 1).div_euclid(DAY).max(1)))
    }

    fn waits_for_somebody(&self, everyone: &Everyone<'_>, handle: &str, since: Time, reason: &str) -> Answer<Option<i64>> {
        let until = since.days_before(-BY_HAND).to_string();
        if everyone.add_removal(handle, &since.to_string(), &until, reason)? {
            let (day, command) = (&until[..10], command(handle));
            self.kit.log.info("account.workspace-waits", &[("account", &format_args!("@{handle}")), ("reason", &reason), ("until", &day), ("command", &command)]);
            self.post.report(everyone, &Report::WorkspaceToRemove { handle, reason, until: day, command: &command })?;
            tell(&self.kit, everyone);
        }
        Ok(Some(BY_HAND))
    }

    /// The workspaces of deleted accounts that wait for somebody to remove them by hand, for whoever runs the server.
    /// [`RemovalsChanged`] tells when this is something else.
    pub fn removals(everyone: &Everyone<'_>) -> Answer<Vec<Removal>> {
        Ok(everyone.removals()?.into_iter().map(|is| Removal { command: command(&is.handle), is }).collect())
    }

    /// Somebody who runs the server, the account `by`, says that they removed the workspace that `handle` had: 404
    /// `unknown_removal` if it waits for nobody, and 409 `workspace_still_listed` while a machine says that it has it.
    pub fn removed_by_hand(&self, everyone: &Everyone<'_>, handle: &str, by: &str) -> Answer<()> {
        if !everyone.removals()?.iter().any(|removal| removal.handle == handle) {
            return Err(Refusal::missing("unknown_removal", "no workspace of this handle waits to be removed"));
        }
        if let Some(listed) = everyone.listed_workspace(handle)? {
            let machine = &listed.machine;
            // One that is away may be back in a moment, and what it said is not forgotten before.
            let has_line = self.machines.as_ref().is_some_and(|machines| machines.jobs.is_connected(everyone, machine));
            let is_connected = has_line || machines::is_recent(everyone, listed.reported_at.as_deref());
            let why = format!("the provisioner of \"{machine}\" still reports this workspace on its machine; it is removed when its report no longer names it");
            let refusal = Refusal::conflict("workspace_still_listed", why).beside("machine", machine).beside("reportedAt", &listed.reported_at);
            return Err(refusal.beside("connected", is_connected).beside("command", (!is_connected).then(|| format!("forget-inventory {machine}"))));
        }
        everyone.end_removal(handle)?;
        // What a machine was still asked for is done.
        Job::forget(everyone, handle)?;
        self.kit.log.info("account.workspace-removed", &[("account", &format_args!("@{handle}")), ("by", &format_args!("@{by}"))]);
        tell(&self.kit, everyone);
        Ok(())
    }
}

/// A machine removed a workspace. If that waited for somebody to do it by hand meanwhile, it does not any more.
pub(crate) fn removed_after_all(kit: &Arc<Kit>, everyone: &Everyone<'_>, job: &Job) -> Answer<()> {
    if everyone.end_removal(&job.handle)? {
        Job::forget(everyone, &job.handle)?;
        kit.log.info("account.workspace-removed", &[("account", &format_args!("@{}", job.handle)), ("by", &"its machine, after all")]);
        tell(kit, everyone);
    }
    Ok(())
}

/// A machine could not remove a workspace. If that waits for somebody to do it by hand already, nobody asks for the job.
pub(crate) fn not_removed_either(kit: &Kit, everyone: &Everyone<'_>, job: &Job) -> Answer<()> {
    if everyone.removals()?.iter().any(|removal| removal.handle == job.handle) {
        Job::forget(everyone, &job.handle)?;
        kit.log.info("account.remove-failed", &[("account", &format_args!("@{}", job.handle)), ("code", &job.code.as_deref().unwrap_or("failed"))]);
    }
    Ok(())
}

fn tell(kit: &Arc<Kit>, everyone: &Everyone<'_>) {
    let kit = Arc::clone(kit);
    everyone.after(move || kit.tell(&RemovalsChanged));
}

/// What removes the workspace of a deleted account on the server, for which nobody needs a copy of it.
fn command(handle: &str) -> String {
    format!("scripts/remove-workspace {handle} --delete-volumes --no-dump")
}

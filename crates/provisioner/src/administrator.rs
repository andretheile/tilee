//! What the administrator's commands do, and what `status` says.

use std::iter;
use std::sync::Arc;

use anyhow::Result;
use tilee_clock::Time;
use tilee_rules::addresses::Handle;
use tilee_rules::provisioning::{Code, JobId, Kind};

use crate::commands::{Command, Said};
use crate::desk::{Desk, Failed, Open, Phase};
use crate::machine::{Census, WORKSPACE, container_of, volumes_of};
use crate::provisioner::Provisioner;
use crate::removal::TakenBack;
use crate::settings::Settings;
use crate::state::{Adoption, Note, State, TAKEN_KEPT, Took, Went, Why};
use crate::work::gib;

/// The jobs, starts and stops that `status` shows.
const SHOWN: usize = 10;

impl Provisioner {
    pub(crate) async fn obey(self: &Arc<Self>, command: Command) -> Said {
        let named = serde_json::to_value(&command).unwrap_or_default();
        let word = |name: &str| named[name].as_str().unwrap_or_default().to_owned();
        self.log.info("command", &[("command", &word("command")), ("arg", &word("arg"))]);
        match command {
            Command::Status => {
                let census = self.machine.census(false).await;
                Ok(self.desk(|desk| status(desk, &census, self.hub.connected_since(), &self.settings, self.clock.now())))
            }
            Command::Pause => Ok(if self.desk(Desk::pause) {
                "Paused: no job is given a place from now on, and every job that waits is held, also one that waits for the hub to write it again. A job whose acceptance is on its way to the hub has its place already and runs if the hub takes it, as do the jobs that run. board-provisioner resume goes on.".into()
            } else {
                "Paused already.".into()
            }),
            Command::Resume => Ok(match self.desk(Desk::resume) {
                Some(held) => format!("Resumed; {held} job(s) held by the pause go on, within the day's limits."),
                None => "Not paused.".into(),
            }),
            Command::Release(job) => self.desk(|desk| release(desk, &job, &self.settings)),
            Command::Cancel(job) => self.desk(|desk| cancel(desk, &job)),
            Command::Keep(handle) => match self.take_back(&handle, "the administrator keeps them (board-provisioner keep)").await {
                Some(back) => Ok(format!("Kept the volumes of {handle}: they are no longer deleted.{}", back.said(&handle))),
                None => Err(format!("No deletion of volumes of {handle} is pending.")),
            },
            Command::Adopt(handle) => self.adopt(handle).await,
            Command::ReleaseOwnership(handle) => self.release_ownership(&handle).await,
            Command::AllowSleep(handle) => self.allow_sleep(&handle).await,
            Command::ForbidSleep(handle) => Ok(self.forbid_sleep(&handle).await),
        }
    }

    async fn adopt(self: &Arc<Self>, handle: Handle) -> Said {
        let container = self.machine.container(&handle).await.map_err(no_docker)?;
        let Some(container) = container else {
            return Err(format!("There is no container {}: only an existing workspace can be adopted.", container_of(&handle)));
        };
        self.desk(|desk| {
            if container.made_here {
                let was_released = desk.state().released.contains(&handle);
                if !was_released {
                    return Ok(format!("{handle}'s workspace was made by this provisioner and is managed already."));
                }
                desk.change().released.retain(|released| *released != handle);
                return Ok(format!("{handle}'s workspace, made by this provisioner, is managed again."));
            }
            let id = container.id.short();
            if desk.state().adopted(&handle) == Some(&container.id) {
                return Ok(format!("{handle}'s workspace is adopted already (its container {id})."));
            }
            let said = format!(
                "Adopted {handle}'s workspace, its container {id}: a remove job may now remove that container and the network {} and, after the grace period, the volumes that carry {WORKSPACE}={handle}. A create job never replaces it. The adoption ends once that container is gone or replaced (adopt again after scripts/add-workspace --recreate); board-provisioner release-ownership {handle} ends it now.",
                container.name
            );
            // One of an earlier container under the name is over with this.
            let adopted = &mut desk.change().adopted;
            adopted.retain(|adoption| adoption.handle != handle);
            adopted.push(Adoption { handle, container: container.id.clone() });
            Ok(said)
        })
    }

    async fn release_ownership(self: &Arc<Self>, handle: &Handle) -> Said {
        let back = self.take_back(handle, "the administrator released the workspace from the provisioner").await;
        let volumes = back.as_ref().map_or_else(String::new, |back| format!(" Its pending deletion of volumes is cancelled.{}", back.said(handle)));
        let container = self.machine.container(handle).await;
        self.desk(|desk| {
            if desk.state().adopted(handle).is_some() {
                desk.change().adopted.retain(|adoption| adoption.handle != *handle);
                return Ok(format!("{handle}'s workspace is no longer adopted: a remove job is refused for it.{volumes}"));
            }
            if container.map_err(no_docker)?.is_some_and(|container| desk.state().manages(handle, container.made_here)) {
                desk.change().released.push(handle.clone());
                return Ok(format!("{handle}'s workspace, made by this provisioner, now counts as made by hand: a remove job is refused for it and a create job never replaces it. board-provisioner adopt {handle} undoes this.{volumes}"));
            }
            if back.is_some() { Ok(format!("{handle}'s workspace was not managed.{volumes}")) } else { Err(format!("{handle}'s workspace is not managed by this provisioner.")) }
        })
    }

    async fn allow_sleep(self: &Arc<Self>, handle: &Handle) -> Said {
        let Some(container) = self.machine.container(handle).await.map_err(no_docker)? else {
            return Err(format!("There is no container {}: only an existing workspace can be allowed to sleep.", container_of(handle)));
        };
        self.desk(|desk| {
            desk.change().sleep.forbidden.retain(|forbidden| forbidden != handle);
            if !desk.state().may_sleep(handle, container.made_here) {
                desk.change().sleep.allowed.push(handle.clone());
            }
            desk.inventory_changed();
        });
        let off = if self.settings.sleeps { "" } else { " Sleeping is off on this provisioner (PROVISION_SLEEP), so nothing is started or stopped until it is on." };
        Ok(format!(
            "{handle}'s workspace may sleep: the hub may have this provisioner stop it while nobody needs it and start it again.{off} board-provisioner forbid-sleep {handle} undoes this."
        ))
    }

    async fn forbid_sleep(self: &Arc<Self>, handle: &Handle) -> String {
        self.desk(|desk| {
            let sleep = &mut desk.change().sleep;
            sleep.allowed.retain(|allowed| allowed != handle);
            if !sleep.forbidden.contains(handle) {
                sleep.forbidden.push(handle.clone());
            }
            desk.inventory_changed();
        });
        let stopped = self.machine.container(handle).await.ok().flatten().filter(|container| !container.running);
        let stopped = stopped.map_or_else(String::new, |container| {
            format!(" Its container is stopped now; start it by hand (docker start {}) or with board-provisioner allow-sleep {handle} and a wake from the hub.", container.name)
        });
        format!("{handle}'s workspace may not sleep: this provisioner neither stops nor starts it.{stopped}")
    }
}

fn no_docker(error: anyhow::Error) -> String {
    format!("Docker could not be asked: {error:#}")
}

fn release(desk: &mut Desk, id: &JobId, settings: &Settings) -> Said {
    let Some(open) = desk.job(id) else { return Err(format!("No job {id} waits or is held here.")) };
    let (kind, handle) = (open.job.kind, open.job.handle.clone());
    let waits = match open.phase {
        Phase::Held { .. } => None,
        Phase::Running { .. } => Some("runs"),
        Phase::Waiting => Some("waits for a free place"),
        Phase::Accepting | Phase::AwaitsCopy { .. } => Some("waits for the hub"),
    };
    if let Some(waits) = waits {
        return Err(format!("{id} is not held (it {waits})."));
    }
    if let Some(off) = settings.switched_off(kind) {
        return Err(format!("{off} It cannot be released while that is so."));
    }
    desk.release(id);
    let awaits_token = desk.job(id).is_some_and(|open| matches!(open.phase, Phase::AwaitsCopy { .. }));
    let token = if awaits_token { " It starts once the hub has written it again with a token, at the next connection." } else { "" };
    Ok(format!("Released {kind} {handle} ({id}); it runs once the hub has accepted it and a slot is free.{token}"))
}

fn cancel(desk: &mut Desk, id: &JobId) -> Said {
    let Some(open) = desk.job(id) else {
        let is_cut_off = desk.cut_off().any(|(job, _)| job.id == *id);
        return Err(if is_cut_off {
            format!("{id} cannot be cancelled: its run was cut off by a restart, and its end goes to the hub once what it took has been looked at.")
        } else {
            format!("No job {id} waits or is held here.")
        });
    };
    if matches!(open.phase, Phase::Running { .. }) {
        return Err(format!("{id} runs now and cannot be cancelled; it ends by itself."));
    }
    let said = format!("Cancelled {} {} ({id}); the hub is told it failed.", open.job.kind, open.job.handle);
    desk.end(id, Err(Failed::new(Code::Busy, "Cancelled on the server by the administrator (board-provisioner cancel).")));
    Ok(said)
}

impl TakenBack {
    /// What had gone of a workspace's volumes, and what is left for the administrator to do.
    fn said(&self, handle: &Handle) -> String {
        let mut said = String::new();
        if !self.gone.is_empty() {
            said += &format!(" {} had been deleted already.", self.gone.join(", "));
        }
        if self.is_unfinished {
            said += " Docker had not finished deleting a volume at that moment; whether it went, status shows (its record).";
        }
        if self.is_unsure {
            said += " Whether a volume marked for deletion had gone could not be looked at: Docker did not answer.";
        }
        let left: Vec<String> = volumes_of(handle).into_iter().filter(|volume| !self.gone.contains(volume)).collect();
        if !left.is_empty() {
            said += &format!(" Remove the others by hand when they are not needed: docker volume rm {}", left.join(" "));
        }
        said
    }
}

fn status(desk: &Desk, census: &Result<Census>, connected: Option<Time>, settings: &Settings, now: Time) -> String {
    let state = desk.state();
    let mut lines = vec![];
    if settings.is_test_build {
        lines.push(format!(
            "THIS PROVISIONER WAS BUILT FOR TESTS (BOARD_TEST_BUILD): never run it on a server. Its bounds on stops here: no stop within {} seconds of a start, at most {} stops an hour.",
            settings.young_seconds, settings.stops_per_hour
        ));
    }
    let connection = connected.map_or_else(|| "not connected to the hub".into(), |since| format!("connected to the hub since {since}"));
    lines.push(format!("Machine {}: {connection}{}.", settings.machine, if state.paused { "; PAUSED (board-provisioner resume)" } else { "" }));
    if let Some(error) = desk.is_not_written() {
        lines.push(format!("It cannot write its state ({error}): it gives no job a place and deletes no volume until it can. Free space for the volume board-provisioner-state."));
    }
    if !settings.removes {
        lines.push("Removals are off (PROVISION_REMOVE): no workspace is removed and no volume deleted.".into());
    }
    lines.push(if settings.sleeps {
        format!(
            "Sleeping is on (PROVISION_SLEEP): start and stop jobs for the workspaces it made and those allowed to sleep; at most {} stops of a workspace an hour, none of a container that started less than {} ago.",
            settings.stops_per_hour,
            settings.young()
        )
    } else {
        "Sleeping is off (PROVISION_SLEEP): no workspace is started or stopped.".into()
    });

    lines.push(if desk.jobs().next().is_some() { "Jobs:".into() } else { "Jobs: none.".into() });
    lines.extend(desk.jobs().map(|open| line_of(open, desk)));
    lines.push(format!(
        "In the last 24 hours: {} of {} creates, {} of {} removals counted toward the day's limits (a job counts from when it got its place, or from its arrival while it waits).",
        state.counted(Kind::Create, now),
        settings.creates_per_day,
        state.counted(Kind::Remove, now),
        settings.removes_per_day
    ));

    match census {
        Err(error) => lines.push(format!("Workspaces: Docker could not be asked ({error:#}).")),
        Ok(census) => {
            let bytes = census.workspaces.iter().map(|(_, container)| container.counts(settings)).sum();
            lines.push(format!("Workspaces: {} of {}; memory limits {} of {}.", census.workspaces.len(), settings.max_workspaces, gib(bytes), settings.memory_budget));
            for (handle, container) in &census.workspaces {
                let whose = if state.manages(handle, container.made_here) {
                    "managed"
                } else if state.adopted(handle) == Some(&container.id) {
                    "made by hand, adopted"
                } else {
                    "made by hand"
                };
                let sleeps = match state.stops(handle, now) {
                    _ if !state.may_sleep(handle, container.made_here) => String::new(),
                    0 => ", may sleep".into(),
                    stops => format!(", may sleep ({stops} of {} stops in the last hour)", settings.stops_per_hour),
                };
                lines.push(format!("  {handle:<20} {:<8} {whose}{sleeps}", if container.running { "running" } else { "stopped" }));
            }
        }
    }
    for deletion in &state.deletions {
        let when = if settings.removes {
            format!("are deleted on {}", deletion.delete_at)
        } else {
            format!("wait to be deleted (due {}), not while removals are off (PROVISION_REMOVE)", deletion.delete_at)
        };
        let handle = &deletion.handle;
        lines.push(format!("Volumes of {handle} {when}: {} (board-provisioner keep {handle} keeps them).", deletion.names()));
    }
    lines.extend(said_of_workspaces(state, ["Released from this provisioner", "Allowed to sleep (made by hand)"]));
    lines.extend(last_sleeps(state));
    let mut recent: Vec<String> = state
        .recent
        .iter()
        .rev()
        .filter_map(|recent| Some((recent.ended_at?, recent)))
        .take(SHOWN)
        .map(|(at, recent)| {
            format!("  {at} {} {} {}: {}", recent.job.id, recent.job.kind, recent.job.handle, recent.code.map_or_else(|| "ok".into(), |code| format!("failed, {code}")))
        })
        .collect();
    if !recent.is_empty() {
        recent.push("Last jobs:".into());
        lines.extend(recent.into_iter().rev());
    }
    lines.extend(taken(state));
    lines.join("\n")
}

/// What a job waits for, or how far it is.
fn line_of(open: &Open, desk: &Desk) -> String {
    let job = format!("{} {} {}", open.job.id, open.job.kind, open.job.handle);
    let is_create = open.job.kind == Kind::Create;
    match open.phase {
        Phase::Running { since, step } => format!("  running  {job}, step {}, since {since}", step.map_or_else(|| "accepted".into(), |step| step.to_string())),
        Phase::Held { why, until } => {
            let why = match (why, until) {
                (Why::Pause, _) => "by the pause".into(),
                (Why::Window, Some(until)) => format!("until {until} (the day's limit)"),
                (Why::Window, None) => "until released (the day's limit)".into(),
            };
            let token = if is_create && open.token.is_none() { ", waiting for its token from the hub" } else { "" };
            format!("  held     {job}, {why}{token}")
        }
        Phase::Accepting => format!("  waiting  {job}, for the hub to take its acceptance (it has a place)"),
        Phase::AwaitsCopy { .. } => {
            let with = match (is_create, &open.token) {
                (true, None) => "with its token (from before a restart)",
                (true, Some(_)) => "with a newer token",
                (false, _) => "(the hub said it has a newer copy)",
            };
            let then = if desk.state().paused { "; then held by the pause" } else { "" };
            format!("  waiting  {job}, for the hub to write it again {with}; the day's limit is looked at again when it comes{then}")
        }
        Phase::Waiting if desk.is_not_written().is_some() => format!("  waiting  {job}, for its state to be written again"),
        Phase::Waiting => {
            let before = desk.jobs().find(|other| is_create && other.job.kind == Kind::Create && other.has_place());
            let after = before.map_or_else(String::new, |other| format!(", after the create {} (one create at a time)", other.job.id));
            format!("  waiting  {job}, for a free place{after}{}", if open.released { " (released)" } else { "" })
        }
    }
}

/// `status` when no provisioner answers: what it wrote down last.
pub(crate) fn stored_status(state: &State, now: Time) -> String {
    let first = format!("The provisioner does not answer; this is its stored state.{}", if state.paused { " It was paused." } else { "" });
    let held = state.held.iter().map(|held| format!("  held     {} {} {} since {}", held.job.id, held.job.kind, held.job.handle, held.since));
    let volumes = state.deletions.iter().map(|deletion| {
        let due = if deletion.delete_at <= now { " (due)" } else { "" };
        format!("  volumes of {} deleted on {}{due}: {}", deletion.handle, deletion.delete_at, deletion.names())
    });
    let said = said_of_workspaces(state, ["Released", "Allowed to sleep"]);
    iter::once(first).chain(held).chain(volumes).chain(said).chain(last_sleeps(state)).chain(taken(state)).collect::<Vec<_>>().join("\n")
}

/// What the administrator said of single workspaces.
fn said_of_workspaces(state: &State, [released, allowed]: [&str; 2]) -> impl Iterator<Item = String> {
    let list = |what: &str, handles: &[Handle]| (!handles.is_empty()).then(|| format!("{what}: {}.", handles.iter().map(|handle| &**handle).collect::<Vec<_>>().join(", ")));
    let adopted: Vec<String> = state.adopted.iter().map(|adoption| format!("{} (container {})", adoption.handle, adoption.container.short())).collect();
    let adopted = (!adopted.is_empty()).then(|| format!("Adopted: {}.", adopted.join(", ")));
    [adopted, list(released, &state.released), list(allowed, &state.sleep.allowed), list("Forbidden to sleep", &state.sleep.forbidden)].into_iter().flatten()
}

fn last_sleeps(state: &State) -> impl Iterator<Item = String> {
    let record = &state.sleep.record;
    let head = (!record.is_empty()).then(|| format!("Last starts and stops (of the {} kept):", record.len()));
    let last = record.iter().skip(record.len().saturating_sub(SHOWN)).map(|slept| {
        let how = match (slept.ok, slept.note) {
            (true, Some(Note::Went(Went::Already))) => format!("ok, it was {} already", if slept.kind == Kind::Start { "running" } else { "stopped" }),
            (true, Some(Note::Went(Went::Unclean))) => "ok, killed after its stop time".into(),
            (true, _) => "ok".into(),
            (false, Some(Note::Failed(code))) => format!("failed, {code}"),
            (false, _) => "failed, unknown".into(),
        };
        format!("  {} {} {} {}: {how}", slept.at, slept.job, slept.kind, slept.handle)
    });
    head.into_iter().chain(last)
}

fn taken(state: &State) -> impl Iterator<Item = String> {
    let taken = &state.taken;
    let head = (!taken.is_empty()).then(|| format!("Taken away (the last {} of at most {TAKEN_KEPT} removals and deletions):", taken.len()));
    let lines = taken.iter().map(|taken| {
        let (handle, job, names) = (&taken.handle, &taken.job, taken.names.join(", "));
        match taken.kind {
            Took::Removal => format!("  {} removed {handle} by {job}: {}", taken.at, if names.is_empty() { "nothing was there" } else { &names }),
            Took::Deletion => format!("  {} deleted the volumes of {handle} (removed by {job}): {names}", taken.at),
        }
    });
    head.into_iter().chain(lines)
}

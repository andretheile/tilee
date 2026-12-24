//! What a job does: making a workspace, and stopping and starting one that sleeps. How one is removed is in
//! `removal.rs`.
//!
//! The hub is asked for its wish and never trusted with more: whatever a job wants is held against what is on the
//! machine now, what the administrator set and said, and what is written down here.

use std::sync::Arc;
use std::time::Duration;

use tilee_clock::Time;
use tilee_rules::addresses::Handle;
use tilee_rules::provisioning::{Code, Job, Kind, Step, WorkspaceToken};

use crate::desk::{Done, Failed, Outcome};
use crate::machine::{Census, Container, Found, PROVISIONED, ScriptFailed, container_of};
use crate::provisioner::Provisioner;
use crate::settings::Settings;
use crate::state::{State, Went};

impl Provisioner {
    pub async fn work(self: &Arc<Self>, job: &Job, token: Option<WorkspaceToken>) -> Outcome {
        if let Some(off) = self.settings.switched_off(job.kind) {
            return Err(Failed::new(Code::InvalidJob, off));
        }
        match (job.kind, token) {
            (Kind::Create, Some(token)) => self.make(job, &token).await,
            (Kind::Create, None) => Err(Failed::new(Code::Busy, "The job has no token yet.")),
            (Kind::Remove, _) => self.remove(job).await,
            (Kind::Start | Kind::Stop, _) => {
                let container = self.sleeper(&job.handle).await?;
                let outcome = if job.kind == Kind::Start { self.start(job, &container).await } else { self.stop(job, &container).await };
                match outcome {
                    Ok(done) => Ok(Done { image: done.image.or(Some(container.image)), ..done }),
                    Err(failed) => Err(Failed { image: Some(container.image), ..failed }),
                }
            }
        }
    }

    async fn make(self: &Arc<Self>, job: &Job, token: &WorkspaceToken) -> Outcome {
        let (settings, handle) = (&*self.settings, &job.handle);
        let (found, census) = (self.machine.look(handle).await?, self.machine.census(false).await?);
        self.desk(|desk| may_be_made(handle, &found, &census, desk.state(), settings))?;
        if !self.machine.has_image().await? {
            let image = &settings.image;
            let message =
                format!("The image {image} is not on this machine; the provisioner never pulls one. Build it with docker build -f docker/workspace.Dockerfile -t {image} .");
            return Err(Failed::new(Code::ImageMissing, message));
        }
        hub_runs(&census, settings)?;

        let made = self.machine.make(handle, token, |step| self.desk(|desk| desk.step(&job.id, step))).await;
        let name = container_of(handle);
        let Err(ScriptFailed { met_anothers, step, how, said }) = made else {
            let container = self.machine.container(handle).await.ok().flatten();
            let message = format!("Made the workspace: {name} started, with its network and four volumes.");
            return Ok(Done { message, image: container.map(|container| container.image), went: None });
        };
        if met_anothers {
            let message = format!("scripts/add-workspace found an object without the label {PROVISIONED}={} and left everything alone: {said}", settings.machine);
            return Err(Failed::new(Code::ExistsUnmanaged, message));
        }
        let code = match step {
            Some(Step::Start) => Code::StartFailed,
            Some(Step::Prepare) => Code::PrepareFailed,
            _ => Code::DockerError,
        };
        let at = step.map_or_else(String::new, |step| format!(" at the step {step}"));
        Err(Failed::new(code, format!("scripts/add-workspace {how}{at}: {said}")))
    }

    /// The container of a workspace that this provisioner may stop and start.
    async fn sleeper(self: &Arc<Self>, handle: &Handle) -> Result<Container, Failed> {
        let container = self.machine.container(handle).await?.filter(|container| container.workspace_of.is_some());
        let Some(container) = container else {
            return Err(Failed::new(Code::NotManaged, format!("There is no workspace container {}.", container_of(handle))));
        };
        let (may_sleep, is_forbidden) = self.desk(|desk| (desk.state().may_sleep(handle, container.made_here), desk.state().sleep.forbidden.contains(handle)));
        if may_sleep {
            return Ok(container);
        }
        let why = if is_forbidden {
            "the administrator forbade it to sleep (board-provisioner forbid-sleep)".to_owned()
        } else {
            format!("it carries no label {PROVISIONED}={} and the administrator has not said it may sleep (board-provisioner allow-sleep)", self.settings.machine)
        };
        Err(Failed::new(Code::NotManaged, format!("{} is not started or stopped by this provisioner: {why}.", container.name)))
    }

    /// Starts the container as it is. The hub waits by itself until the workspace answers.
    async fn start(self: &Arc<Self>, job: &Job, container: &Container) -> Outcome {
        let (settings, name) = (&*self.settings, &container.name);
        if container.running {
            return Ok(Done { message: format!("{name} runs already."), image: None, went: Some(Went::Already) });
        }
        // Those that sleep count for nothing and are not asked about.
        let census = self.machine.census(true).await?;
        let (running, bytes) = census.counted(settings, Some(&job.handle));
        fits(running, bytes, container.counts(settings), settings)?;
        hub_runs(&census, settings)?;
        if let Err(error) = self.machine.start(container).await {
            return Err(Failed::new(Code::StartFailed, format!("docker start of {name} failed: {error:#}")));
        }
        let after = self.machine.container(&job.handle).await.ok().flatten();
        if !after.is_some_and(|after| after.id == container.id && after.running) {
            return Err(Failed::new(Code::StartFailed, format!("{name} is not running after docker start.")));
        }
        self.log.info("workspace.started", &[("handle", &job.handle), ("job", &job.id)]);
        Ok(Done { message: format!("Started {name}."), image: None, went: None })
    }

    /// Stops the container, with the time that its database needs to end well. Everything of it stays.
    ///
    /// Not right after it started, and only so many times in an hour: a hub that is not its owner's any more could cut
    /// off every run otherwise.
    async fn stop(self: &Arc<Self>, job: &Job, container: &Container) -> Outcome {
        let (settings, name) = (&*self.settings, &container.name);
        if !container.running {
            return Ok(Done { message: format!("{name} is stopped already."), image: None, went: Some(Went::Already) });
        }
        let now = self.clock.now();
        let young = Duration::from_secs(settings.young_seconds as u64);
        if container.started.is_none_or(|started: Time| started > now - young) {
            return Err(Failed::new(Code::Busy, format!("Refused: {name} started less than {} ago.", settings.young())));
        }
        self.desk(|desk| {
            let stops = desk.state().stops(&job.handle, now);
            if stops >= settings.stops_per_hour {
                return Err(Failed::new(Code::Busy, format!("Refused: {name} was stopped {stops} times in the last hour already.")));
            }
            // Before Docker is asked, so that a kill during the stop does not forget it.
            desk.change().count_stop(&job.handle, now);
            desk.save()
        })?;
        let clean = self.machine.stop(container).await.map_err(|error| Failed::new(Code::DockerError, format!("docker stop of {name} failed: {error:#}")))?;
        self.log.info("workspace.stopped", &[("handle", &job.handle), ("job", &job.id), ("clean", &clean)]);
        let message = if clean {
            format!("Stopped {name}; its database shut down cleanly.")
        } else {
            format!("Stopped {name}, which did not end within {} seconds and was killed; its database recovers at its next start.", container.stop_seconds)
        };
        Ok(Done { message, image: None, went: (!clean).then_some(Went::Unclean) })
    }
}

/// Whether a workspace can be made here, or made again on what is there of it.
fn may_be_made(handle: &Handle, found: &Found, census: &Census, state: &State, settings: &Settings) -> Result<(), Failed> {
    let manages = |made_here| state.manages(handle, made_here);
    let container = found.container.iter().filter(|container| !manages(container.made_here)).map(|container| format!("the container {}", container.name));
    let network = found.network.iter().filter(|network| !manages(network.made_here)).map(|network| format!("the network {}", network.name));
    let volumes = found.volumes.iter().filter(|volume| !manages(volume.made_here)).map(|volume| format!("the volume {}", volume.name));
    let in_the_way = found.in_the_way.iter().map(|name| format!("the container {name}"));
    let anothers: Vec<String> = container.chain(network).chain(volumes).chain(in_the_way).collect();
    if !anothers.is_empty() {
        let adopted = if state.adopted(handle).is_some() { " It was adopted, which lets a remove job remove it; a create job never makes it again." } else { "" };
        let message =
            format!("{} exists without the label {PROVISIONED}={}: made by hand or by another provisioner, so it is left alone.{adopted}", anothers.join(", "), settings.machine);
        return Err(Failed::new(Code::ExistsUnmanaged, message));
    }
    // A workspace is removed because its account is deleted. If a create took its volumes back, a hub could start a
    // workspace on what a person who is gone has left. The administrator can say that they are the same person's.
    if let Some(deletion) = state.deletion(handle) {
        let message = format!(
            "The volumes of a removed workspace of {handle} wait to be deleted on {}, and a create never takes them back. When they are this account's, keep them (board-provisioner keep {handle}) and queue the create again; otherwise wait until they are gone.",
            deletion.delete_at
        );
        return Err(Failed::new(Code::ExistsUnmanaged, message));
    }
    // Its own container, made here before, is not counted twice. No other is made meanwhile, so this is all there is.
    let others = census.workspaces.iter().filter(|(other, _)| other != handle);
    let by_hand = others.clone().filter(|(other, container)| !state.manages(other, container.made_here)).count();
    let others = others.count();
    if others >= settings.max_workspaces {
        let message = format!("The machine holds {others} workspace containers ({by_hand} made by hand), and PROVISION_MAX_WORKSPACES is {}.", settings.max_workspaces);
        return Err(Failed::new(Code::Full, message));
    }
    let (running, bytes) = census.counted(settings, Some(handle));
    fits(running, bytes, settings.memory.bytes, settings)
}

/// Whether one more fits into the memory budget beside those that count already.
fn fits(running: usize, bytes: u64, one_more: u64, settings: &Settings) -> Result<(), Failed> {
    if bytes + one_more <= settings.memory_budget.bytes {
        return Ok(());
    }
    let (running, one_more, budget) = (format!("{running} workspace containers that run ({})", gib(bytes)), gib(one_more), &settings.memory_budget);
    Err(Failed::new(Code::MemoryBudget, format!("The memory limits of the {running} and this one ({one_more}) exceed PROVISION_MEMORY_BUDGET ({budget}).")))
}

fn hub_runs(census: &Census, settings: &Settings) -> Result<(), Failed> {
    match census.hub_runs {
        true => Ok(()),
        false => Err(Failed::new(Code::HubMissing, format!("The hub's container {} is not running.", settings.hub_container))),
    }
}

pub(crate) fn gib(bytes: u64) -> String {
    const GIB: u64 = 1 << 30;
    if bytes.is_multiple_of(GIB) { format!("{} GiB", bytes / GIB) } else { format!("{:.1} GiB", bytes as f64 / GIB as f64) }
}

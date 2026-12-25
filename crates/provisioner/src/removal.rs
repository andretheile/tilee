//! How a workspace is removed, and what is left of it later.
//!
//! A removal takes the container and the network. The volumes, which hold everything that a person made, are put down
//! for deletion and go when their days are over, unless the administrator keeps them. What is about to be taken is
//! written down before, by Docker's own ids: after a kill it can be seen what went, whatever has its name by then.

use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use tilee_rules::addresses::Handle;
use tilee_rules::provisioning::{Code, Job};
use tokio::time::timeout;

use crate::desk::{Desk, Done, Failed, Outcome};
use crate::machine::{By, Container, DockerId, FoundVolume, PROVISIONED, Still, container_of};
use crate::provisioner::Provisioner;
use crate::state::{Deletion, HOUR, Named, Removing, Took, Volume};

/// How long somebody who takes a deletion back waits for the volume that Docker is deleting at that moment. The command
/// that asks for it waits 15 seconds.
const FOR_THE_LAST_VOLUME: Duration = Duration::from_secs(10);

/// What became of the volumes of a deletion that was taken back.
#[derive(Default)]
pub(crate) struct TakenBack {
    /// Those that had gone before.
    pub gone: Vec<String>,
    /// Docker had not finished with one.
    pub is_unfinished: bool,
    /// Docker could not say what became of one.
    pub is_unsure: bool,
}

impl Provisioner {
    pub async fn remove(self: &Arc<Self>, job: &Job) -> Outcome {
        let (handle, name) = (&job.handle, container_of(&job.handle));
        let found = self.machine.look(handle).await?;
        let adopted = self.desk(|desk| {
            let adopted = self.still_adopted(desk, handle, found.container.as_ref());
            let may_go = |made_here| desk.state().manages(handle, made_here) || adopted.is_some();
            let container = found.container.iter().filter(|container| !may_go(container.made_here)).map(|container| format!("the container {}", container.name));
            let network = found.network.iter().filter(|network| !may_go(network.made_here)).map(|network| format!("the network {}", network.name));
            let anothers: Vec<String> = container.chain(network).collect();
            if anothers.is_empty() {
                return Ok(adopted);
            }
            let message =
                format!("{} carries no label {PROVISIONED}={} and was not adopted: a workspace made by hand is never removed.", anothers.join(" and "), self.settings.machine);
            Err(Failed::new(Code::NotManaged, message))
        })?;

        let image = found.container.as_ref().map(|container| container.image.clone());
        let removing = Removing {
            at: self.clock.now(),
            container: found.container.map(|Container { name, id, .. }| Named { name, id }),
            network: found.network.map(|network| Named { name: network.name, id: network.id }),
        };
        let what = if removing.container.is_some() || removing.network.is_some() {
            self.take(job, removing, adopted.as_ref()).await?;
            format!("Removed the container and the network of {name}.")
        } else {
            self.desk(|desk| desk.change().took(Took::Removal, handle, &job.id, vec![], self.clock.now()));
            format!("No container or network of {name} was there to remove.")
        };
        // Only a removal that ended well puts volumes down.
        let volumes = self.desk(|desk| {
            if adopted.is_some() {
                self.end_adoption(desk, handle, "its workspace was removed");
            }
            self.put_down(desk, job, &found.volumes, adopted.is_some())
        });
        Ok(Done { message: format!("{what} {volumes}"), image, went: None })
    }

    /// Has the script take the container and the network, and writes down what went, however the script ended.
    async fn take(self: &Arc<Self>, job: &Job, removing: Removing, adopted: Option<&DockerId>) -> Result<(), Failed> {
        self.desk(|desk| desk.removes(&job.id, removing.clone()))?;
        let removed = self.machine.remove(&job.handle, adopted.map_or(By::Label, By::Container)).await;
        let went = self.machine.what_went(&removing).await;
        if let Err(error) = &went {
            self.log.warn("workspace.not-looked-at", &[("reason", &format!("after a removal, Docker could not be asked what went: {error:#}"))]);
        }
        let said = match &went {
            Err(_) => " Whether it removed anything could not be looked at: Docker did not answer.".to_owned(),
            Ok(gone) if gone.is_empty() => " It removed nothing.".to_owned(),
            Ok(gone) => format!(" Before that it removed {}.", gone.join(" and ")),
        };
        // The script says that it took all of it.
        let gone = went.unwrap_or_else(|_| if removed.is_ok() { removing.names() } else { vec![] });
        self.desk(|desk| desk.has_taken(job, gone, self.clock.now()));
        removed.map_err(|failed| {
            if !failed.met_anothers {
                return Failed::new(Code::DockerError, format!("scripts/remove-workspace {}: {}{said}", failed.how, failed.said));
            }
            let what = if adopted.is_some() {
                "another container under the adopted one's name".into()
            } else {
                format!("an object without the label {PROVISIONED}={}", self.settings.machine)
            };
            Failed::new(Code::NotManaged, format!("scripts/remove-workspace found {what} and left everything alone: {}{said}", failed.said))
        })
    }

    /// Puts the volumes of a removed workspace down for deletion, those that have a label by which they may go, and says
    /// what becomes of them.
    fn put_down(&self, desk: &mut Desk, job: &Job, volumes: &[FoundVolume], is_adopted: bool) -> String {
        let handle = &job.handle;
        let (go, stay): (Vec<_>, Vec<_>) = volumes.iter().partition(|volume| desk.state().manages(handle, volume.made_here) || (is_adopted && volume.of_workspace));
        let stay = match stay.iter().map(|volume| &*volume.name).collect::<Vec<_>>().join(", ") {
            none if none.is_empty() => none,
            names => format!(" Left alone, without the label: {names}."),
        };
        if go.is_empty() {
            return format!("No volumes to delete.{stay}");
        }
        let mut go: Vec<Volume> = go.into_iter().map(|volume| self.machine.put_down(volume, handle)).collect();
        // A second removal does not put the day off.
        if let Some(deletion) = desk.change().deletions.iter_mut().find(|deletion| deletion.handle == *handle) {
            go.retain(|volume| deletion.volumes.iter().all(|known| known.name != volume.name));
            deletion.volumes.append(&mut go);
            return format!("The volumes are deleted on {}.{stay}", deletion.delete_at);
        }
        let now = self.clock.now();
        let deletion = Deletion { handle: handle.clone(), volumes: go, removed_at: now, delete_at: now + self.settings.grace(), job: job.id.clone() };
        let names: Vec<&str> = deletion.volumes.iter().map(|volume| &*volume.name).collect();
        self.log.info("volumes.pending", &[("handle", handle), ("volumes", &names.join(",")), ("deleteAt", &deletion.delete_at)]);
        let said = format!("Kept {}; they are deleted on {} (board-provisioner keep {handle} keeps them).{stay}", names.join(", "), deletion.delete_at);
        desk.change().deletions.push(deletion);
        said
    }

    /// Finds out what the removals took that a kill cut off, so that the hub hears how they ended. A container that is
    /// gone counts as taken by the removal: that somebody took it by hand meanwhile, nobody can know.
    pub(crate) async fn look_after_what_was_cut_off(self: &Arc<Self>) -> Result<()> {
        let cut_off: Vec<_> = self.desk(|desk| desk.cut_off().map(|(job, removing)| (job.clone(), removing.clone())).collect());
        for (job, removing) in cut_off {
            let gone = self.machine.what_went(&removing).await?;
            self.desk(|desk| desk.had_taken(&job, removing.at, gone));
        }
        Ok(())
    }

    /// Ends the adoptions of containers that are gone or replaced: a workspace that is made later under the same handle
    /// is not adopted by them.
    pub(crate) async fn look_after_adoptions(self: &Arc<Self>) -> Result<()> {
        let adopted: Vec<_> = self.desk(|desk| desk.state().adopted.clone());
        for adoption in adopted {
            let container = self.machine.container(&adoption.handle).await?;
            self.desk(|desk| {
                // Unless the administrator adopted another one while Docker was asked.
                if desk.state().adopted.contains(&adoption) {
                    self.still_adopted(desk, &adoption.handle, container.as_ref());
                }
            });
        }
        Ok(())
    }

    /// The container that the administrator adopted, if this workspace still has that one. If not, the adoption ends.
    fn still_adopted(&self, desk: &mut Desk, handle: &Handle, container: Option<&Container>) -> Option<DockerId> {
        let adopted = desk.state().adopted(handle)?.clone();
        match container {
            Some(container) if container.id == adopted => return Some(adopted),
            Some(_) => self.end_adoption(desk, handle, "its container was replaced by another container"),
            None => self.end_adoption(desk, handle, "its container is gone"),
        }
        None
    }

    fn end_adoption(&self, desk: &mut Desk, handle: &Handle, reason: &str) {
        desk.change().adopted.retain(|adoption| adoption.handle != *handle);
        self.log.info("workspace.adoption-ended", &[("handle", handle), ("reason", &reason)]);
    }

    /// Deletes the volumes whose days are over.
    pub(crate) async fn delete_volumes(self: &Arc<Self>) {
        // They wait while removals are off, and go once they are on again.
        if !self.settings.removes {
            return;
        }
        let now = self.clock.now();
        let due: Vec<_> = self.desk(|desk| desk.state().deletions.iter().filter(|deletion| deletion.delete_at <= now).map(|deletion| deletion.handle.clone()).collect());
        for handle in due {
            let Some(deletion) = self.desk(|desk| desk.begin_deletion(&handle)) else { continue };
            let deleted = self.delete(&deletion).await;
            if let Err(error) = &deleted {
                self.log.warn("volumes.delete-failed", &[("handle", &handle), ("error", &format!("{error:#}"))]);
            }
            let again_at = (!deleted.unwrap_or(false)).then(|| self.clock.now() + HOUR);
            self.desk(|desk| desk.end_deletion(&deletion, again_at));
        }
    }

    /// False when Docker did not delete one of them, for which there may be a reason that passes.
    async fn delete(self: &Arc<Self>, deletion: &Deletion) -> Result<bool> {
        let handle = &deletion.handle;
        if self.machine.container(handle).await?.is_some() {
            self.desk(|desk| self.keep_volumes(desk, handle, "a workspace of this handle exists again"));
            return Ok(true);
        }
        let mut all = true;
        for (volume, still) in deletion.volumes.iter().zip(self.machine.still(&deletion.volumes).await?) {
            if still != Still::There {
                self.is_not_there(deletion, volume, still);
                continue;
            }
            // Not when somebody took the deletion back meanwhile, nor when that it goes cannot be written down.
            if !self.desk(|desk| desk.is_about_to_delete(deletion, volume)) {
                break;
            }
            let deleted = self.machine.delete_volume(volume).await;
            match &deleted {
                Ok(()) => self.log.info("volumes.deleted", &[("handle", handle), ("volume", &volume.name)]),
                Err(error) => self.log.warn("volumes.delete-failed", &[("handle", handle), ("volume", &volume.name), ("error", &format!("{error:#}"))]),
            }
            self.desk(|desk| match deleted {
                Ok(()) => desk.change().is_done_with(deletion, volume, Some(self.clock.now())),
                Err(_) => _ = desk.change().mark(deletion, volume, None),
            });
            all &= deleted.is_ok();
        }
        Ok(all)
    }

    /// A volume that was put down is gone, or is not that one any more.
    fn is_not_there(self: &Arc<Self>, deletion: &Deletion, volume: &Volume, still: Still) {
        // Its mark says that Docker was deleting it when the provisioner was killed.
        let deleted = volume.deleting_since.filter(|_| still != Still::Unlabelled);
        let (event, reason) = match still {
            _ if deleted.is_some() => ("volumes.deleted", "before the provisioner was stopped; recorded now"),
            Still::Another => ("volumes.kept", "a volume of this name was made again after the workspace was removed"),
            Still::Unlabelled => ("volumes.kept", "it no longer carries the label by which it may be deleted"),
            Still::Gone | Still::There => ("volumes.gone", "somebody else deleted it"),
        };
        self.log.info(event, &[("handle", &deletion.handle), ("volume", &volume.name), ("reason", &reason)]);
        self.desk(|desk| desk.change().is_done_with(deletion, volume, deleted));
    }

    /// Strikes a deletion, and gives what it was.
    fn keep_volumes(&self, desk: &mut Desk, handle: &Handle, reason: &str) -> Option<Deletion> {
        let deletions = &mut desk.change().deletions;
        let at = deletions.iter().position(|deletion| deletion.handle == *handle)?;
        let deletion = deletions.remove(at);
        self.log.info("volumes.kept", &[("handle", handle), ("reason", &reason)]);
        Some(deletion)
    }

    /// Takes a deletion back, also one that is under way, which ends before its next volume. None when there was none.
    pub async fn take_back(self: &Arc<Self>, handle: &Handle, reason: &str) -> Option<TakenBack> {
        let (deletion, mut deleting) = self.desk(|desk| Some((self.keep_volumes(desk, handle, reason)?, desk.deleting())))?;
        let is_unfinished = timeout(FOR_THE_LAST_VOLUME, deleting.wait_for(|now| now.as_ref() != Some(handle))).await.is_err();
        let mut back = TakenBack { is_unfinished, ..TakenBack::default() };

        let recorded = |desk: &mut Desk| desk.state().deleted_by(&deletion.job);
        let gone = self.desk(recorded);
        // One that a kill left marked may have gone without anybody writing it down.
        let marked: Vec<Volume> = deletion.volumes.iter().filter(|volume| volume.deleting_since.is_some() && !gone.contains(&volume.name)).cloned().collect();
        if !marked.is_empty() {
            match self.machine.still(&marked).await {
                Err(error) => {
                    back.is_unsure = true;
                    self.log.warn("volumes.not-looked-at", &[("handle", handle), ("reason", &format!("{error:#}"))]);
                }
                Ok(still) => self.desk(|desk| {
                    for (volume, _) in marked.iter().zip(still).filter(|(_, still)| matches!(still, Still::Gone | Still::Another)) {
                        desk.change().is_done_with(&deletion, volume, volume.deleting_since);
                    }
                }),
            }
        }
        back.gone = self.desk(recorded);
        Some(back)
    }
}

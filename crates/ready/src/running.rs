//! Stopping the server and starting it again. Docker leaves what somebody stopped as it is, after a restart of the machine too.

use std::fs::{read_to_string, remove_file, write};

use tilee_setup::Runs;

use crate::keeper::Keeper;
use crate::program::{Failed, Program};
use crate::server::{NIGHTS, VOLUME};
use crate::talk::{Done, words};
use crate::way::url;

/// Which workspaces ran when it was stopped.
pub const STOPPED: &str = ".stopped";

impl Keeper {
    pub async fn stops(&mut self) -> Done {
        self.alone()?;
        self.talk.step(&words!("Stopping it", "Halte es an"), self.rests()).await?;
        self.talk.tell(&words!(
            "Tilee is stopped, and nobody gets in. It stays so until you start it again.",
            "Tilee ist angehalten, und niemand kommt herein. Das bleibt so, bis du es wieder startest."
        ));
        Ok(())
    }

    pub async fn starts(&mut self) -> Done {
        self.alone()?;
        self.talk.step(&words!("Starting it", "Starte es"), self.rises()).await?;
        let url = url(&self.server.settings());
        self.talk.tell(&words!("Tilee runs: {url}", "Tilee läuft: {url}"));
        Ok(())
    }

    pub async fn restarts(&mut self) -> Done {
        self.alone()?;
        self.talk.step(&words!("Stopping it for a moment", "Halte es kurz an"), self.rests()).await?;
        self.starts().await
    }

    pub async fn is_stopped(&self) -> bool {
        self.server.runs_now().await == Runs::Stopped
    }

    pub async fn rests(&self) -> Result<(), Failed> {
        let (log, containers) = (&self.talk.log, self.server.containers().await?);
        // The provisioner first, which would wake a workspace again. And there is no backup of a server that stands still.
        for name in [&*self.server.provisioner, NIGHTS] {
            if containers.iter().any(|one| one.name == name && one.runs()) {
                log.runs(Program::docker(&["stop", name])).await?;
            }
        }
        let machine = self.server.settings().get("PROVISION_MACHINE");
        let awake: Vec<&str> = containers.iter().filter(|one| one.is_workspace() && one.runs() && one.whose(&machine).is_some()).map(|one| &*one.name).collect();
        // Stopped twice, it still knows which ran.
        if !awake.is_empty() {
            write(self.server.folder.join(STOPPED), awake.join("\n")).map_err(|error| Failed::to(format!("{STOPPED} ({error})")))?;
            log.runs(Program::docker(&[&["stop"], &*awake].concat())).await?;
        }
        log.runs(self.server.compose(&["stop"])).await
    }

    pub async fn rises(&self) -> Result<(), Failed> {
        let (log, stopped) = (&self.talk.log, self.server.folder.join(STOPPED));
        log.runs(self.server.script("up", &["--no-build"])).await?;
        // One that slept is woken when somebody comes.
        if let Ok(names) = read_to_string(&stopped) {
            _ = log.runs(Program::docker(&[&["start"], &*names.lines().collect::<Vec<_>>()].concat())).await;
            _ = remove_file(stopped);
        }
        self.starts_nights().await
    }

    /// Starts the container that makes a copy of a backup every night, if they have a place. It has no network: what is sent goes
    /// by a container of rclone's.
    pub async fn starts_nights(&self) -> Result<(), Failed> {
        self.ends_nights().await;
        if !self.has_copies() {
            return Ok(());
        }
        let folder = self.server.folder.display();
        let (socket, volume, own) = (format!("{}:/var/run/docker.sock", self.server.socket), format!("{VOLUME}:/tilee"), format!("{folder}:{folder}"));
        let how = ["run", "--detach", "--init", "--restart", "unless-stopped", "--pull", "never", "--name", NIGHTS, "--label", "board.role=copies", "--network", "none"];
        let keeps = ["--log-opt", "max-size=1m", "--log-opt", "max-file=2", "--volume", &socket, "--volume", &volume, "--volume", &own];
        let runs = ["--entrypoint", &format!("{folder}/scripts/copies"), &self.server.image, "nightly"];
        self.talk.log.runs(Program::docker(&[&how[..], &keeps, &runs].concat())).await
    }
    pub async fn ends_nights(&self) {
        _ = Program::docker(&["rm", "--force", NIGHTS]).ends().await;
    }
}

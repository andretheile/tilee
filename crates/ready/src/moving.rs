//! Into another Docker, for the program with the window on a Windows (`own_linux.rs` in crates/installer): out of Docker Desktop
//! into the small Linux that it made, or from that Linux into a new one. That program copies the images, and the volumes where
//! they don't stay; here it is made ready, and started where it went.

use std::collections::BTreeSet;
use std::fs::{create_dir_all, read_to_string, remove_file, write};
use std::time::Duration;

use tilee_setup::{Question, Way};

use crate::keeper::Keeper;
use crate::machine::{DRIVES, DRIVES_OF_DESKTOP};
use crate::program::{Failed, Program};
use crate::reach::says_whether;
use crate::remove::OWN_VOLUMES;
use crate::running::STOPPED;
use crate::server::VOLUME;
use crate::talk::{Done, Ended, stop, words};
use crate::way::{url, way};

/// What each workspace was made with, a line each: its container is made anew where it goes.
const WORKSPACES: &str = ".workspaces";
/// What did not work before, a line each.
const FAULTS: &str = ".faults";
const MADE_WITH: &str = concat!(
    "{{index .Config.Labels \"board.workspace\"}}|{{.HostConfig.Memory}}|{{.HostConfig.NanoCpus}}|{{with .HostConfig.PidsLimit}}{{.}}{{else}}-1{{end}}",
    "|{{range .Config.Env}}{{$its := split . \"=\"}}{{if eq (index $its 0) \"BOARD_ALLOWANCE\"}}{{index $its 1}}{{end}}{{end}}",
    "|{{with index .Config.Labels \"board.provisioned\"}}{{.}}{{end}}"
);

impl Keeper {
    /// Where it was: it stands still while its volumes are copied, and goes on here if they do not get there.
    pub async fn moves(&mut self) -> Done {
        self.alone()?;
        let stays = words!("Your Tilee didn't move. It still runs where it was.", "Dein Tilee ist nicht umgezogen. Es läuft weiter, wo es war.");
        if !self.has_brought_images().await? {
            self.talk.tell(&stays);
            return Err(Ended::Quietly);
        }
        self.notes_how_it_is().await?;
        self.talk.step(&words!("Stopping Tilee for a moment", "Halte Tilee kurz an"), self.rests()).await?;
        let (there, of_workspaces) = self.server.names_of("volume").await?;
        let own = OWN_VOLUMES.iter().copied().filter(|name| there.iter().any(|one| one == name));
        let volumes: Vec<&str> = own.chain(of_workspaces.iter().map(String::as_str)).chain([VOLUME]).collect();
        let is_there = self.has_done(Question::Carry { volumes: volumes.join(" ") }).await;
        self.forgets_how_it_was();
        if is_there.is_ok_and(|answer| answer == "y") {
            return Ok(());
        }
        self.talk.step(&words!("Starting Tilee where it was", "Starte Tilee, wo es war"), self.rises()).await?;
        self.talk.tell(&stays);
        Err(Ended::Quietly)
    }

    /// A new Linux with its Docker is made, which has the volumes next. Everybody goes on working meanwhile.
    pub async fn renews(&mut self) -> Done {
        self.alone()?;
        self.backs_up_before("before-renewal").await?;
        if !self.has_brought_images().await? {
            return Err(Ended::Quietly);
        }
        self.notes_how_it_is().await
    }

    /// Whether the other Docker has the images that are needed there, so that nothing is fetched while nobody gets in.
    async fn has_brought_images(&mut self) -> Done<bool> {
        let of_this = format!("label=com.docker.compose.project.working_dir={}", self.server.folder.display());
        let used = Program::docker(&["container", "ls", "--all", "--no-trunc", "--filter", &of_this, "--format", "{{.Image}}"]).says().await?;
        let own = ["board-hub:latest", "board-provisioner:latest", "board-workspace:latest"];
        // One that has no name any more was replaced by a newer one, and is not started again.
        let names: BTreeSet<&str> = used.lines().filter(|name| name.contains(':') && !name.starts_with("sha256:")).chain(own).collect();
        let mut images = vec![];
        for name in names {
            if Program::docker(&["image", "inspect", name]).ends().await.is_ok() {
                images.push(name);
            }
        }
        Ok(self.has_done(Question::Bring { images: images.join(" ") }).await.ok().as_deref() == Some("y"))
    }

    /// For where it goes: how each workspace was made, and what did not work here either.
    async fn notes_how_it_is(&self) -> Done {
        write(self.server.folder.join(WORKSPACES), self.workspaces_as_made().await?)?;
        Ok(write(self.server.folder.join(FAULTS), self.server.faults().await.unwrap_or_default().join("\n"))?)
    }
    fn forgets_how_it_was(&self) {
        for file in [WORKSPACES, FAULTS] {
            _ = remove_file(self.server.folder.join(file));
        }
    }

    async fn workspaces_as_made(&self) -> Done<String> {
        let machine = self.server.settings().get("PROVISION_MACHINE");
        let containers = self.server.containers().await?;
        let names: Vec<&str> = containers.iter().filter(|one| one.is_workspace() && one.whose(&machine).is_some()).map(|one| &*one.name).collect();
        if names.is_empty() {
            return Ok(String::new());
        }
        Ok(Program::docker(&[&["container", "inspect", "-f", MADE_WITH], &*names].concat()).says().await?)
    }

    /// Where it goes, with its volumes.
    pub async fn arrives(&mut self) -> Done {
        self.alone()?;
        let (folder, settings) = (self.server.folder.clone(), self.server.settings());
        let copies = folder.join("copies/settings");
        if let Ok(before) = read_to_string(&copies) {
            write(copies, before.replace(&format!("FOLDER={DRIVES_OF_DESKTOP}/"), &format!("FOLDER={DRIVES}/")))?;
        }
        // As `takes_way` has it, and maybe of a release from before that file.
        if way(&settings) == Way::Home && !url(&settings).starts_with("http://localhost:") {
            create_dir_all(folder.join("compose"))?;
            std::fs::copy(self.server.release.join("compose/ipv6.yaml"), folder.join(self.server.compose_file("ipv6")))?;
            self.server.set([("COMPOSE_FILE", self.server.compose_files(&["ipv6"]))])?;
        }
        _ = remove_file(folder.join(STOPPED));
        if !self.opens_ports().await {
            return Err(Ended::Quietly);
        }
        self.talk.step(&words!("Starting Tilee", "Starte Tilee"), self.rises()).await?;
        if self.server.has_boards() {
            self.talk.step(&words!("Starting the workspaces", "Starte die Arbeitsbereiche"), self.makes_workspaces()).await?;
        }
        let before: Vec<String> = read_to_string(folder.join(FAULTS)).unwrap_or_default().lines().map(str::to_owned).collect();
        self.forgets_how_it_was();
        self.talk.step(&words!("Checking that everything works", "Prüfe, ob alles funktioniert"), self.has_no_new_fault(&before)).await?;
        // What is wrong with the way in now was so before.
        says_whether(&self.server, &self.talk, Duration::from_secs(300)).await;
        Ok(())
    }

    async fn makes_workspaces(&self) -> Result<(), Failed> {
        let log = &self.talk.log;
        // As in `scripts/update-workspaces`, the provisioner makes none of its own beside that.
        _ = log.runs(Program::docker(&["pause", &self.server.provisioner])).await;
        let made = self.makes_each_workspace().await;
        _ = log.runs(Program::docker(&["unpause", &self.server.provisioner])).await;
        made
    }
    async fn makes_each_workspace(&self) -> Result<(), Failed> {
        let subnets = Some(self.server.settings().get("PROVISION_SUBNETS")).filter(|subnets| !subnets.is_empty());
        for line in read_to_string(self.server.folder.join(WORKSPACES)).unwrap_or_default().lines() {
            let parts: Vec<&str> = line.split('|').collect();
            let [handle, memory, nano, pids, allowance, machine] = *parts else { continue };
            let managed = if machine.is_empty() { &[][..] } else { &["--managed", machine] };
            let adds = self.server.script("add-workspace", &[&[handle, "--no-wait"], managed].concat());
            let adds = adds
                .with("BOARD_WS_MEMORY", memory)
                .with("BOARD_WS_CPUS", (nano.parse::<f64>().unwrap_or_default() / 1e9).to_string())
                .with("BOARD_WS_PIDS", pids)
                .with("BOARD_WS_ALLOWANCE", if allowance.is_empty() { "8g" } else { allowance })
                .with("BOARD_WS_SUBNETS", subnets.as_deref().unwrap_or("10.84.0.0/16"));
            self.talk.log.runs(adds).await?;
        }
        Ok(())
    }

    /// Where it was, once nobody needs that any more.
    pub async fn has_left(&mut self) -> Done {
        self.alone()?;
        // Stopped, its device at Tailscale is not signed out: the one that moved has the same.
        let deletes = async {
            self.rests().await?;
            self.deletes_all().await
        };
        if self.talk.step(&words!("Deleting it", "Lösche es"), deletes).await.is_err() {
            return stop(words!("Some of it is still there. Try again.", "Ein Teil ist noch da. Versuche es noch einmal."));
        }
        Ok(self.deletes_own_volume().await?)
    }
}

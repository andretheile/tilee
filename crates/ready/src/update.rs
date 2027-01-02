//! The newest release, after a backup. Its own program does that, while the folder still holds the files of the one before.

use std::fs::{File, remove_file, rename};
use std::path::Path;
use std::time::Duration;

use crate::backup::is_gone;
use crate::keeper::Keeper;
use crate::program::{Failed, Program};
use crate::reach::says_whether;
use crate::server::Server;
use crate::talk::{Done, Ended, Talk, Told, stop, words};

/// The program of the release that is taken.
const NEWEST: &str = "board-server:latest";

impl Keeper {
    pub async fn updates(&mut self) -> Done {
        self.alone()?;
        let (old, new) = self.server.versions()?;
        let (folder, begun) = (self.server.folder.clone(), self.server.folder.join(".updating"));
        // An update that was broken off is done again.
        if old == new && !begun.exists() && self.server.repository.is_some() {
            self.talk.tell(&words!("This is the newest version already: {new}.", "Das ist schon die neueste Version: {new}."));
            return Ok(());
        }
        // An old release is signed too, so a registry that offers one again would pass the check.
        if old > new && self.server.repository.is_some() {
            self.talk.tell(&words!(
                "This server has version {old}. The downloaded one is older: {new}. Nothing was changed.",
                "Dieser Server hat Version {old}. Geholt wurde eine ältere: {new}. Es wurde nichts geändert."
            ));
            return Ok(());
        }
        self.talk.tell(&words!(
            "Updating from version {old} to {new}. Everybody can keep working. The page reloads by itself.",
            "Aktualisiere von Version {old} auf {new}. Alle können weiterarbeiten. Die Seite lädt sich von selbst neu."
        ));
        self.talk.gap();
        // Only the backup before the last update is kept, in a folder of its own.
        let (backup, before) = (folder.join("before-update.new"), folder.join("before-update"));
        is_gone(&backup)?;
        let backs_up = self.talk.log.runs(self.server.script("backup", &[&backup.to_string_lossy()]));
        self.talk.step(&words!("Backing up first", "Sichere zuerst"), backs_up).await?;
        is_gone(&before)?;
        rename(backup, before)?;
        // The backup held the server still for some seconds, in which it answered nobody, Docker's question for its health neither.
        self.server.is_healthy_within(Duration::from_secs(60)).await;
        self.talk.step(&words!("Downloading {new} and checking its signature", "Hole {new} und prüfe die Signatur"), self.fetches_images(&self.server.release)).await?;
        File::create(&begun)?;
        self.places_files().await?;
        let up = self.talk.log.runs(self.server.script("up", &["--no-build"]));
        self.talk.step(&words!("Restarting the server", "Starte den Server neu"), up).await?;
        self.starts_nights().await?;
        remove_file(begun)?;
        if self.server.has_boards() {
            self.updates_workspaces().await?;
        }
        if !says_whether(&self.server, &self.talk, Duration::from_secs(120)).await {
            return Err(Ended::Quietly);
        }
        self.makes_own_account_if_missing().await
    }

    async fn updates_workspaces(&self) -> Done {
        let updates = self.talk.log.runs(self.server.script("update-workspaces", &[]));
        match self.talk.step(&words!("Updating the workspaces", "Aktualisiere die Arbeitsbereiche"), updates).await {
            // Some were in use, and stay as they are until the next time.
            Err(Told(Failed { code: Some(4), .. })) => {
                let later = if self.talk.is_program {
                    words!("The next update includes them.", "Die nächste Aktualisierung holt das nach.")
                } else {
                    words!("Update them later with: shell scripts/update-workspaces", "Aktualisiere sie später mit: shell scripts/update-workspaces")
                };
                self.talk.tell(
                    &words!("Some workspaces were in use, so they weren't updated. {later}", "Einige Arbeitsbereiche wurden gerade benutzt und nicht aktualisiert. {later}"; later),
                );
                Ok(())
            }
            ended => Ok(ended?),
        }
    }

    /// The release's files into the server's folder. `.env` and what the operator wrote beside it are not among them.
    pub async fn places_files(&self) -> Done {
        let files = self.server.release.join(".");
        Ok(self.talk.log.runs(Program::new("cp", &["-R", &files.to_string_lossy(), &self.server.folder.to_string_lossy()])).await?)
    }

    /// The images that the server needs, by the files of this release: signed ones, unless this machine's own were asked for.
    pub async fn fetches_images(&self, release: &Path) -> Result<(), Failed> {
        let parts = if self.server.has_boards() { &["hub", "provisioner", "workspace"][..] } else { &["hub"] };
        let gets = if self.server.repository.is_some() {
            self.server.script_in(release, "official-build", &[&["get"], parts].concat())
        } else {
            let own: Vec<String> = parts.iter().map(|part| format!("board-{part}:latest")).collect();
            Program::docker(&[&["image", "inspect"], &*own.iter().map(String::as_str).collect::<Vec<_>>()].concat())
        };
        self.talk.log.runs(gets).await
    }
}

impl Server {
    /// What the image of a part is called where the releases are published.
    pub fn official_name(&self, part: &str) -> String {
        let repository = self.repository.as_deref().unwrap_or(OFFICIAL);
        let owner = repository.split('/').next().unwrap_or_default().to_lowercase();
        format!("ghcr.io/{owner}/tilee-{part}")
    }

    /// Fetches this program of the newest release, and gives back what that is called here once its signature is good.
    pub async fn fetches_newest(&self, talk: &Talk) -> Done<String> {
        let image = format!("{}:latest", self.official_name("server"));
        talk.say(&words!("Looking for the newest version", "Suche nach der neuesten Version"));
        if Program::docker(&["pull", "--quiet", &image]).ends().await.is_err() {
            return stop(words!(
                "The newest version can't be downloaded right now. Nothing was changed.",
                "Die neueste Version lässt sich gerade nicht holen. Es wurde nichts geändert."
            ));
        }
        let version = Program::docker(&["image", "inspect", "-f", "{{with .Config.Labels}}{{index . \"org.opencontainers.image.version\"}}{{end}}", &image]).says().await?;
        let checked = self.script_in(&self.release, "official-build", &["get", "--version", &version, "server"]).says_or_why().await;
        talk.shows(checked.as_ref().unwrap_or_else(|said| said));
        if checked.is_err() {
            return stop(words!(
                "The newest version wasn't installed (see above). Nothing was changed.",
                "Die neueste Version wurde nicht installiert (siehe oben). Es wurde nichts geändert."
            ));
        }
        Ok(NEWEST.to_owned())
    }
}

/// Whose releases are taken, unless somebody said another.
pub const OFFICIAL: &str = "andretheile/tilee";

//! The newest release, after a backup. Its own program does that, while the folder still holds the files of the one before.
//!
//! When the new version does not start, the one before takes its place again. Until then the server has three things twice: the
//! release's files with `.env` ([`KEPT`]), the images (`board-<part>:previous`), and the data that the new version takes
//! forward and the one before then refuses (`scripts/server-data`). The workspaces are not touched before the new version runs.

use std::fs::{File, create_dir, read_dir, remove_file, rename};
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tilee_setup::Runs;

use crate::backup::is_gone;
use crate::keeper::{Back, Keeper};
use crate::program::{Failed, Program};
use crate::reach::says_whether;
use crate::server::{Server, version_of};
use crate::talk::{Done, Ended, Talk, Told, stop, words};
use crate::way::part;

/// The program of the release that is taken.
const NEWEST: &str = "board-server:latest";

/// An update that has begun and not ended.
const BEGUN: &str = ".updating";
/// The files of the version before it.
const KEPT: &str = ".version-before";
/// The way back to that version has begun and not ended.
const GOING_BACK: &str = ".going-back";

impl Keeper {
    pub async fn updates(&mut self) -> Done {
        self.alone()?;
        let (old, new) = self.server.versions()?;
        let (folder, begun) = (self.server.folder.clone(), self.server.folder.join(BEGUN));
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
        let is_well = self.server.is_healthy_within(Duration::from_secs(60)).await;
        let old_faults = self.server.faults().await.unwrap_or_default();
        // What an update left half done that was broken off is nothing to go back to, unless it runs.
        if is_well || !begun.exists() {
            self.keeps_version().await?;
            self.back = Some(Back::Images);
        }
        self.talk.step(&words!("Downloading {new} and checking its signature", "Hole {new} und prüfe die Signatur"), self.fetches_images(&self.server.release)).await?;
        let has_way_back = self.back.is_some();
        self.back = has_way_back.then_some(Back::Version);
        let mut switched = self.talk.step(&words!("Restarting the server", "Starte den Server neu"), self.switches(has_way_back)).await;
        if switched.is_ok() {
            switched = self.talk.step(&words!("Checking that everything works", "Prüfe, ob alles funktioniert"), self.has_no_new_fault(&old_faults)).await;
        }
        if let Err(told) = switched {
            self.talk.tell(&words!(
                "The update to version {new} failed. Please report what is shown above: https://github.com/andretheile/tilee/issues",
                "Die Aktualisierung auf Version {new} ist fehlgeschlagen. Bitte melde, was oben steht: https://github.com/andretheile/tilee/issues"
            ));
            return Err(told.into());
        }
        self.back = None;
        self.forgets_version().await;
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

    /// Keeps what the version that is there starts from. Its data follows once it has stopped.
    async fn keeps_version(&self) -> Done {
        let (log, folder) = (&self.talk.log, &self.server.folder);
        // A copy of the data that is still there is of an update that was broken off, perhaps long ago.
        log.runs(self.server.script_in(&self.server.release, "server-data", &["forget"])).await?;
        let unfinished = folder.join(format!("{KEPT}.new"));
        is_gone(&unfinished)?;
        create_dir(&unfinished)?;
        let replaced = read_dir(&self.server.release)?.map(|entry| Ok(folder.join(entry?.file_name()))).collect::<io::Result<Vec<_>>>()?;
        let files = replaced.into_iter().chain(self.moved_files()?).chain([self.server.env_file()]).filter(|file| file.exists());
        let words: Vec<String> = ["-a".into()].into_iter().chain(files).chain([unfinished.clone()]).map(|word| word.to_string_lossy().into_owned()).collect();
        log.runs(Program::new("cp", &words.iter().map(String::as_str).collect::<Vec<_>>())).await?;
        is_gone(&folder.join(KEPT))?;
        rename(unfinished, folder.join(KEPT))?;
        for part in self.server.parts() {
            // What runs is what one goes back to, whatever has that name by now. One image or the other may be missing.
            let runs = async |container: &str| Program::docker(&["container", "inspect", "-f", "{{.Image}}", container]).says().await.ok();
            let image = match *part {
                "hub" => runs(&self.server.hub).await,
                "provisioner" => runs(&self.server.provisioner).await,
                _ => None,
            };
            let image = image.unwrap_or_else(|| format!("board-{part}:latest"));
            _ = log.runs(Program::docker(&["tag", &image, &format!("board-{part}:previous")])).await;
        }
        Ok(())
    }

    /// Takes the server from the version that is there to the new one.
    async fn switches(&self, has_way_back: bool) -> Done {
        let log = &self.talk.log;
        if has_way_back {
            log.runs(self.server.script_in(&self.server.release, "server-data", &["keep"])).await?;
        }
        File::create(self.server.folder.join(BEGUN))?;
        self.places_files().await?;
        let up = log.runs(self.server.script("up", &["--no-build"])).await;
        if up.is_err() && self.server.runs_now().await != Runs::Yes {
            // Why, before the container goes.
            _ = log.runs(Program::docker(&["logs", "--tail", "8", &self.server.hub])).await;
        }
        Ok(up?)
    }

    /// The new version tries itself: it reads everybody's data, and loads the page and the board of an administrator. What did
    /// not work in the version before either is no reason to go back to it.
    async fn has_no_new_fault(&self, before: &[String]) -> Done {
        let whose = |fault: &str| fault.split_once(": ").map_or_else(|| fault.to_owned(), |(of, _)| of.to_owned());
        let old: Vec<String> = before.iter().map(|fault| whose(fault)).collect();
        let found = match self.server.faults().await {
            // An older version was asked for, which cannot say.
            Err(Failed { code: Some(2), .. }) => return Ok(()),
            found => found?,
        };
        let new: Vec<String> = found.into_iter().filter(|fault| !old.contains(&whose(fault))).collect();
        new.iter().for_each(|fault| self.talk.log.says(fault));
        if new.is_empty() { Ok(()) } else { Err(Ended::Quietly) }
    }

    /// Whether the way back was broken off.
    pub fn is_going_back(&self) -> bool {
        self.server.folder.join(GOING_BACK).exists()
    }

    /// Has the version from before the update run again, with everything as it was then.
    pub async fn goes_back(&self) -> Done {
        let old = version_of(&self.server.folder.join(KEPT)).map(|version| version.to_string()).unwrap_or_default();
        self.talk.gap();
        if let Err(told) = self.talk.step(&words!("Going back to version {old}", "Gehe zurück zu Version {old}"), self.switches_back()).await {
            self.talk.tell(&words!(
                "Version {old} doesn't start either, so nobody can open Tilee now. Restart this computer, then start Tilee again. Your data is also in the backup from before the update.",
                "Auch Version {old} startet nicht, also kann gerade niemand Tilee öffnen. Starte diesen Rechner neu und dann Tilee. Deine Daten sind auch in der Sicherung von vor der Aktualisierung."
            ));
            return Err(told.into());
        }
        self.talk.tell(&words!("Version {old} runs again. Everything is as it was before the update.", "Version {old} läuft wieder. Alles ist wie vor der Aktualisierung."));
        Ok(())
    }

    async fn switches_back(&self) -> Done {
        let (log, folder) = (&self.talk.log, &self.server.folder);
        File::create(folder.join(GOING_BACK))?;
        log.runs(Program::new("cp", &["-R", &folder.join(KEPT).join(".").to_string_lossy(), &folder.to_string_lossy()])).await?;
        self.names_images_back().await;
        _ = log.runs(self.server.compose(&["down", "--remove-orphans"])).await;
        log.runs(self.server.script_in(&self.server.release, "server-data", &["back"])).await?;
        _ = remove_file(folder.join(BEGUN));
        remove_file(folder.join(GOING_BACK))?;
        log.runs(self.server.script("up", &["--no-build"])).await?;
        self.forgets_version().await;
        Ok(())
    }

    /// The images that the version before starts from are the ones that the scripts start.
    pub async fn names_images_back(&self) {
        for part in self.server.parts() {
            _ = self.talk.log.runs(Program::docker(&["tag", &format!("board-{part}:previous"), &format!("board-{part}:latest")])).await;
        }
    }

    /// There is no way back to the version before any more, and no need of it.
    pub async fn forgets_version(&self) {
        let log = &self.talk.log;
        _ = log.runs(self.server.script_in(&self.server.release, "server-data", &["forget"])).await;
        for part in self.server.parts() {
            _ = log.runs(Program::docker(&["image", "rm", &format!("board-{part}:previous")])).await;
        }
        _ = is_gone(&self.server.folder.join(KEPT));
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
        let (files, folder) = (self.server.release.join("."), &self.server.folder);
        self.talk.log.runs(Program::new("cp", &["-R", &files.to_string_lossy(), &folder.to_string_lossy()])).await?;
        let named = self.server.settings().get("COMPOSE_FILE");
        let now = |file: &str| part(file).map(|part| format!("compose/{part}.yaml")).filter(|now| folder.join(now).exists());
        let names = named.split(':').map(|file| now(file).unwrap_or_else(|| file.to_owned())).collect::<Vec<_>>().join(":");
        if names != named {
            self.server.set([("COMPOSE_FILE", names)])?;
        }
        for file in self.moved_files()?.into_iter().filter(|file| file.exists()) {
            remove_file(file)?;
        }
        Ok(())
    }

    /// Where the optional compose files of this release were until 0.7.1: beside compose.yaml, `compose.proxy.yaml` for
    /// `compose/proxy.yaml`.
    fn moved_files(&self) -> io::Result<Vec<PathBuf>> {
        read_dir(self.server.release.join("compose"))?.map(|entry| Ok(self.server.folder.join(format!("compose.{}", entry?.file_name().to_string_lossy())))).collect()
    }

    /// The images that the server needs, by the files of this release: signed ones, unless this machine's own were asked for.
    pub async fn fetches_images(&self, release: &Path) -> Result<(), Failed> {
        let parts = self.server.parts();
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
    /// The parts of Tilee that run here, each from an image of its own.
    fn parts(&self) -> &'static [&'static str] {
        if self.has_boards() { &["hub", "provisioner", "workspace"] } else { &["hub"] }
    }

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

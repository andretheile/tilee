//! Backups, and encrypted copies of them in another place. `scripts/backup` and `scripts/copies` do the work.

use std::fs::{read_dir, read_to_string, remove_dir_all, remove_file, rename};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use tilee_setup::{Copies, GIVEN, Question};

use crate::keeper::{Back, Keeper};
use crate::program::Failed;
use crate::running::STOPPED;
use crate::talk::{Done, Ended, Told, Words, stop, words};
use crate::way::clean_name;

impl Keeper {
    pub async fn backs_up(&mut self, into: Option<&str>) -> Done {
        self.alone()?;
        let into = into.filter(|into| !into.is_empty());
        // A program takes the backup out of here, into a folder of the person's that Docker may not see.
        let taken = (self.talk.is_program && into.is_none()).then_some("backup-to-take");
        let to = into.map_or_else(|| self.server.folder.join(taken.unwrap_or("backups")), Into::into);
        if taken.is_some() {
            is_gone(&to)?;
        }
        let backs_up = self.talk.log.runs(self.server.script("backup", &[&to.to_string_lossy(), "--files"]));
        self.talk.step(&words!("Backing up", "Sichere"), backs_up).await?;
        let to = match taken {
            Some(folder) => self.gives_away(folder).await?,
            None => to.display().to_string(),
        };
        self.talk.tell(&if taken.is_some() || into.is_some() {
            words!(
                "The backup is in {to}. It holds everybody's data, so let nobody else read it.",
                "Die Sicherung liegt in {to}. Darin sind die Daten von allen, also lass sie sonst niemanden lesen."
            )
        } else {
            words!(
                "The backup is in {to}, on the same disk as Tilee. If that disk breaks, the backup is lost too. To be safe, name a folder on another disk, such as backup /mnt/usb/tilee.",
                "Die Sicherung liegt in {to}, auf derselben Platte wie Tilee. Geht die Platte kaputt, ist auch die Sicherung weg. Sicherer ist ein Ordner auf einer anderen Platte, etwa backup /mnt/usb/tilee."
            )
        });
        Ok(())
    }

    /// A backup before something large, of which only the last one is kept, in a folder of its own.
    pub async fn backs_up_before(&self, what: &str) -> Done {
        let (new, kept) = (self.server.folder.join(format!("{what}.new")), self.server.folder.join(what));
        is_gone(&new)?;
        let backs_up = self.talk.log.runs(self.server.script("backup", &[&new.to_string_lossy()]));
        self.talk.step(&words!("Backing up first", "Sichere zuerst"), backs_up).await?;
        is_gone(&kept)?;
        Ok(rename(new, kept)?)
    }

    /// Brings a backup back: that of this folder of the machine, which for a program is a file of the person's, or one that the
    /// person chooses of those that are here and of the copies in another place. What is there now is backed up first, so this
    /// can be undone in the same way.
    pub async fn brings_back(&mut self, from: Option<&str>) -> Done {
        self.alone()?;
        if !self.server.folder.join("scripts/restore").exists() {
            return stop(words!("Your server needs an update first.", "Dein Server braucht dafür zuerst eine Aktualisierung."));
        }
        let chosen = match from.filter(|from| !from.is_empty()) {
            Some(file) if self.talk.is_program => Kept::Given(file.to_owned()),
            Some(folder) => Kept::Here(folder.into()),
            None => match self.chooses_a_backup().await? {
                Some(chosen) => chosen,
                None => return Ok(()),
            },
        };
        let asks = words!(
            "This replaces all accounts, boards, chats and files with those of the backup. Nobody can open Tilee meanwhile, and everybody signs in again. Go on?",
            "Das ersetzt alle Konten, Boards, Chats und Dateien durch die der Sicherung. Solange kann niemand Tilee öffnen, und danach melden sich alle neu an. Weiter?"
        );
        if !self.talk.is_it(&asks, false).await? {
            return Ok(());
        }
        let given = self.server.folder.join(GIVEN);
        let to = match chosen {
            Kept::Here(folder) => folder,
            Kept::At(name) => {
                self.fetches_copy(&name, &given).await?;
                given.clone()
            }
            Kept::Given(file) => {
                if self.has_done(Question::Give { file }).await? != "y" {
                    is_gone(&given)?;
                    return Err(Ended::Quietly);
                }
                given.clone()
            }
        };
        self.talk.gap();
        // One that is made at night would hold the server still meanwhile.
        self.back = Some(Back::Nights);
        self.ends_nights().await;
        let (now, before) = (self.server.folder.join("before-restore.new"), self.server.folder.join("before-restore"));
        is_gone(&now)?;
        let backs_up = self.talk.log.runs(self.server.script("backup", &[&now.to_string_lossy(), "--files"]));
        let is_backed_up = self.talk.step(&words!("Backing up what is there now", "Sichere, was jetzt da ist"), backs_up).await.is_ok();
        let goes_on = words!("It can't be backed up. Bring the other backup back all the same?", "Es lässt sich nicht sichern. Die andere Sicherung trotzdem zurückholen?");
        if !is_backed_up && !self.talk.is_it(&goes_on, false).await? {
            is_gone(&now)?;
            is_gone(&given)?;
            return Ok(());
        }
        let people = self.server.people().await.unwrap_or_default();
        let restores = self.server.script("restore", &[&to.to_string_lossy(), "--yes"]).with("BOARD_REMOVED_DIR", self.server.folder.join(".databases-before"));
        let mut is_whole = true;
        let does = async {
            match self.talk.log.runs(restores).await {
                // Some workspaces are not as in the backup.
                Err(Failed { code: Some(4), .. }) => is_whole = false,
                ended => ended?,
            }
            Ok(())
        };
        let restored = self.talk.step(&words!("Bringing the backup back", "Hole die Sicherung zurück"), does).await;
        // What a database held is in the backup from just before, too.
        is_gone(&self.server.folder.join(".databases-before"))?;
        is_gone(&given)?;
        if let Err(Told(Failed { code, .. })) = restored {
            if code == Some(1) {
                is_gone(&now)?;
                return stop(words!(
                    "The backup couldn't be brought back. Everything is as it was before.",
                    "Die Sicherung ließ sich nicht zurückholen. Alles ist, wie es vorher war."
                ));
            }
            return stop(words!(
                "The backup couldn't be brought back completely. Bring it back again to finish.",
                "Die Sicherung ließ sich nicht ganz zurückholen. Hole sie noch einmal zurück, um es abzuschließen."
            ));
        }
        if is_backed_up {
            is_gone(&before)?;
            rename(now, before)?;
        }
        _ = remove_file(self.server.folder.join(STOPPED));
        self.back = None;
        self.starts_nights().await?;
        self.talk.tell(&if is_whole {
            words!("Everything is as it was in the backup.", "Alles ist wieder wie in der Sicherung.")
        } else {
            words!(
                "The backup is back, but not for everybody. Look at the end of server.log for whom.",
                "Die Sicherung ist zurück, aber nicht für alle. Für wen nicht, steht am Ende von server.log."
            )
        });
        let there = self.server.people().await.unwrap_or_default();
        let gone: Vec<&str> = people.iter().map(|person| &*person.handle).filter(|handle| there.iter().all(|person| person.handle != *handle)).collect();
        if !gone.is_empty() {
            let gone = gone.join(", ");
            self.talk.tell(&words!(
                "These joined after the backup and have no account now: {gone}. Invite them again under the same username, and they get their files back.",
                "Diese kamen erst nach der Sicherung dazu und haben jetzt kein Konto: {gone}. Lade sie unter demselben Benutzernamen neu ein, dann haben sie ihre Dateien wieder."
            ));
        }
        if is_backed_up {
            self.talk.tell(&words!(
                "What was there before is a backup now too. You can bring it back in the same way.",
                "Was vorher da war, ist jetzt auch eine Sicherung. Du kannst sie genauso zurückholen."
            ));
        }
        self.makes_own_account_if_missing().await
    }

    /// The backup that the person wants back, or none when there is none.
    async fn chooses_a_backup(&mut self) -> Done<Option<Kept>> {
        let listed = if self.has_copies() { self.talk.log.hears(self.server.script("copies", &["list"])).await.unwrap_or_default() } else { String::new() };
        let place = self.server.copies().place;
        // When each was made begins what the person reads of it, so that the newest comes first.
        let mut offers: Vec<(Kept, Words)> = backups_in(&self.server.folder).into_iter().map(|(folder, says)| (Kept::Here(folder), says)).collect();
        offers.extend(listed.lines().filter_map(copy).map(|(name, says)| (Kept::At(name.to_owned()), words!("{says}, at {place}", "{says}, bei {place}"; says))));
        offers.sort_by(|(_, one), (_, other)| other.en.cmp(&one.en));
        offers.truncate(30);
        if offers.is_empty() {
            self.talk.tell(&words!("There is no backup here yet.", "Hier gibt es noch keine Sicherung."));
            return Ok(None);
        }
        let (mut kept, answers): (Vec<_>, Vec<_>) = offers.into_iter().unzip();
        let which = self.talk.chooses(&words!("Which backup?", "Welche Sicherung?"), 0, &answers).await?;
        Ok(Some(kept.swap_remove(which)))
    }

    /// Has the program with the window take this folder out of the volume, and gives back where the person finds it then.
    async fn gives_away(&mut self, folder: &str) -> Done<String> {
        let taken = self.has_done(Question::Take { folder: folder.to_owned() }).await;
        is_gone(&self.server.folder.join(folder))?;
        taken.and_then(|to| if to.is_empty() { Err(Ended::Quietly) } else { Ok(to) })
    }

    /// They have a place.
    pub fn has_copies(&self) -> bool {
        self.server.folder.join("copies/settings").metadata().is_ok_and(|file| file.len() > 0)
    }

    pub async fn copies(&mut self, what: Option<&str>) -> Done {
        if !self.has_copies() {
            self.needs_to_run().await?;
            if !self.takes_a_place().await? {
                return Ok(());
            }
            // Whoever leaves now has a place all the same.
            self.back = Some(Back::Nights);
            self.shows_the_key();
            let has_it = if self.talk.is_program {
                words!("I saved it in another place", "Ich habe ihn woanders gespeichert")
            } else {
                words!("Press Enter once you have saved it in another place", "Drücke Enter, wenn du ihn woanders gespeichert hast")
            };
            self.talk.waits_for(&has_it).await?;
            return self.makes_the_first().await;
        }
        if what == Some("now") {
            return self.makes_a_copy().await;
        }
        let now = self.server.copies();
        let (place, trouble) = (now.place, now.failed.map(|failed| failed.why));
        let trouble = trouble.map_or_else(|| Words::same(""), |why| words!(" The last one failed ({why}).", " Die letzte ist gescheitert ({why})."));
        let asks = words!("Every night a copy goes to {place}.{trouble} What next?", "Jede Nacht geht eine Kopie nach {place}.{trouble} Was möchtest du?"; trouble);
        let answers = [
            words!("Make one now", "Jetzt eine machen"),
            words!("Show the key", "Den Schlüssel zeigen"),
            words!("Download a copy", "Eine Kopie herunterladen"),
            words!("Change the place or the number", "Ort oder Anzahl ändern"),
            words!("Stop making copies", "Keine Kopien mehr machen"),
        ];
        match self.talk.chooses(&asks, 0, &answers).await? {
            0 => self.makes_a_copy().await,
            1 => {
                self.shows_the_key();
                Ok(())
            }
            2 => self.brings_one_back().await,
            3 => {
                self.needs_to_run().await?;
                if self.takes_a_place().await? { self.makes_the_first().await } else { Ok(()) }
            }
            _ => self.makes_no_more().await,
        }
    }

    async fn makes_no_more(&mut self) -> Done {
        // Also one that is just being made.
        self.back = Some(Back::Nights);
        self.ends_nights().await;
        let off = self.talk.log.runs(self.server.script("copies", &["off"]));
        self.talk.step(&words!("Stopping the copies", "Beende die Kopien"), off).await?;
        self.back = None;
        self.talk.tell(&words!(
            "No more copies are made. The ones that are there stay, and this key opens them:",
            "Es werden keine Kopien mehr gemacht. Die vorhandenen bleiben, und dieser Schlüssel öffnet sie:"
        ));
        self.talk.tell(&Words::same(self.server.key_of_copies()));
        Ok(())
    }

    fn shows_the_key(&self) {
        self.talk.tell(&words!(
            "This key opens the copies. Without it nobody can open them, not even you. Write it down or save it in your password manager, not only on this computer.",
            "Dieser Schlüssel öffnet die Kopien. Ohne ihn kann sie niemand öffnen, auch du nicht. Schreib ihn auf oder speichere ihn in deinem Passwortmanager, nicht nur auf diesem Rechner."
        ));
        self.talk.tell(&Words::same(self.server.key_of_copies()));
    }

    async fn needs_to_run(&self) -> Done {
        if self.is_stopped().await {
            return stop(words!("Tilee is stopped, so it can't be backed up. Start it first.", "Tilee ist angehalten und lässt sich so nicht sichern. Starte es zuerst."));
        }
        Ok(())
    }

    async fn makes_a_copy(&mut self) -> Done {
        self.needs_to_run().await?;
        let place = self.server.copies().place;
        let now = self.talk.log.runs(self.server.script("copies", &["now"]));
        self.talk.step(&words!("Making a copy and sending it to {place}", "Mache eine Kopie und schicke sie nach {place}"), now).await?;
        self.talk.tell(&words!("It has arrived.", "Sie ist angekommen."));
        Ok(())
    }

    /// The first one at a place, and from then on the nights: those begin with one of their own while there is none.
    async fn makes_the_first(&mut self) -> Done {
        self.back = Some(Back::Nights);
        self.ends_nights().await;
        let arrived = self.makes_a_copy().await;
        self.back = None;
        self.starts_nights().await?;
        self.talk.tell(&if arrived.is_ok() {
            words!(
                "From now on a copy is made every night, or as soon as this computer is on again.",
                "Ab jetzt wird jede Nacht eine Kopie gemacht, oder sobald dieser Rechner wieder läuft."
            )
        } else {
            words!("Tilee tries again in an hour, and then every night.", "Tilee versucht es in einer Stunde noch einmal, danach jede Nacht.")
        });
        arrived
    }

    /// Fetches one, opens it, and gives it to the person as a backup.
    async fn brings_one_back(&mut self) -> Done {
        let place = self.server.copies().place;
        let listed = self.talk.log.hears(self.server.script("copies", &["list"])).await.unwrap_or_default();
        // The newest is the last.
        let copies: Vec<(&str, Words)> = listed.lines().rev().take(30).filter_map(copy).collect();
        if copies.is_empty() {
            self.talk.tell(&words!("There is no copy at {place}.", "Bei {place} gibt es keine Kopie."));
            return Ok(());
        }
        let (names, answers): (Vec<_>, Vec<_>) = copies.into_iter().unzip();
        let name = names[self.talk.chooses(&words!("Which one?", "Welche?"), 0, &answers).await?];
        let folder = "copy-to-take";
        let to = self.server.folder.join(folder);
        self.fetches_copy(name, &to).await?;
        let to = if self.talk.is_program { self.gives_away(folder).await? } else { to.display().to_string() };
        self.talk.tell(&words!(
            "The copy is in {to}, opened and complete. Let nobody else read it.",
            "Die Kopie liegt in {to}, geöffnet und vollständig. Lass sie sonst niemanden lesen."
        ));
        Ok(())
    }

    /// Fetches a copy into this folder, opened and checked. One of another server needs the key of that.
    async fn fetches_copy(&mut self, name: &str, to: &Path) -> Done {
        let id = read_to_string(self.server.folder.join("copies/id"))?;
        let is_own = name.starts_with(&format!("tilee-{}-", id.trim()));
        let key = if is_own { String::new() } else { self.talk.asks_secret(&words!("The key for that server's copies", "Der Schlüssel für die Kopien dieses Servers")).await? };
        is_gone(to)?;
        let fetches = self.talk.log.runs(self.server.script("copies", &["fetch", name, &to.to_string_lossy()]).reads(format!("{key}\n")));
        Ok(self.talk.step(&words!("Downloading, opening and checking it", "Hole, öffne und prüfe sie"), fetches).await?)
    }

    /// Asks for a place, and has `scripts/copies` try it and take it. No when they gave up.
    async fn takes_a_place(&mut self) -> Done<bool> {
        loop {
            let place = self.asks_for_a_place().await?;
            let kept = self.server.copies().kept.to_string();
            let keep = self.talk.asks(&words!("How many copies stay there? One is made every night", "Wie viele Kopien bleiben dort? Jede Nacht kommt eine dazu"), &kept).await?;
            self.talk.gap();
            let words: Vec<&str> = ["set"].into_iter().chain(place.words.iter().map(String::as_str)).chain(["--keep", &*keep]).collect();
            // Its sign-in is on no command line.
            let takes = self.talk.log.runs(self.server.script("copies", &words).reads(format!("{}\n", place.sign_in)));
            if self.talk.step(&words!("Trying to save something there", "Versuche, dort etwas zu speichern"), takes).await.is_ok() {
                return Ok(true);
            }
            if !self.talk.is_it(&words!("Try again or choose another place?", "Noch einmal versuchen oder einen anderen Ort wählen?"), true).await? {
                return Ok(false);
            }
        }
    }

    async fn asks_for_a_place(&mut self) -> Done<Place> {
        let kinds = [
            words!("A folder: on another disk, a USB disk or a NAS", "Ein Ordner: auf einer anderen Platte, einer USB-Platte oder einem NAS"),
            words!("Nextcloud or another cloud with WebDAV", "Nextcloud oder eine andere Cloud mit WebDAV"),
            words!(
                "Storage with an access key (S3): Hetzner, Backblaze, IONOS, Google Cloud, Amazon and others",
                "Speicher mit Zugangsschlüssel (S3): Hetzner, Backblaze, IONOS, Google Cloud, Amazon und andere"
            ),
            words!(
                "Something else that rclone supports: Google Drive, Dropbox, OneDrive, another computer (SFTP)",
                "Etwas anderes, das rclone unterstützt: Google Drive, Dropbox, OneDrive, ein anderer Rechner (SFTP)"
            ),
        ];
        let asks = words!(
            "Where should copies of your backups go? They are encrypted before they leave this computer, so nobody there can read them.",
            "Wohin sollen Kopien deiner Sicherungen? Sie werden verschlüsselt, bevor sie diesen Rechner verlassen. Dort kann sie also niemand lesen."
        );
        let (folder_there, usual) = (words!("The folder there", "Der Ordner dort"), "Tilee Backups");
        let talk = &mut self.talk;
        match talk.chooses(&asks, 0, &kinds).await? {
            0 => {
                let folder = talk.asks(&words!("The whole path of the folder. It has to exist already", "Der ganze Pfad des Ordners. Es muss ihn schon geben"), "").await?;
                Ok(Place { words: vec!["--folder".to_owned(), self.computer.path_for_docker(&folder).await, folder], sign_in: String::new() })
            }
            1 => {
                let url = talk
                    .asks(
                        &words!("The WebDAV address. In Nextcloud: Files, Files settings, WebDAV", "Die WebDAV-Adresse. In Nextcloud: Dateien, Dateien-Einstellungen, WebDAV"),
                        "",
                    )
                    .await?;
                let user = talk.asks(&words!("Your username there", "Dein Benutzername dort"), "").await?;
                let password = talk
                    .asks_secret(&words!(
                        "An app password. In Nextcloud: Personal settings, Security, Devices & sessions",
                        "Ein App-Passwort. In Nextcloud: Persönliche Einstellungen, Sicherheit, Geräte & Sitzungen"
                    ))
                    .await?;
                let obscured = self.server.script("copies", &["obscure"]).reads(format!("{password}\n")).says().await?;
                let vendor = if url.contains("/remote.php/") { "nextcloud" } else { "other" };
                let folder = talk.asks(&folder_there, usual).await?;
                Ok(Place { words: vec![clean_name(&url), folder], sign_in: format!("[place]\ntype = webdav\nvendor = {vendor}\nurl = {url}\nuser = {user}\npass = {obscured}") })
            }
            2 => {
                let address = talk
                    .asks(
                        &words!(
                            "The address of the storage (endpoint), such as s3.eu-central-1.amazonaws.com",
                            "Die Adresse des Speichers (Endpoint), etwa s3.eu-central-1.amazonaws.com"
                        ),
                        "",
                    )
                    .await?;
                let bucket = talk
                    .asks(
                        &words!(
                            "The bucket, and a folder in it if you like, such as my-bucket/tilee. The bucket has to exist already",
                            "Der Bucket, auf Wunsch mit einem Ordner darin, etwa mein-bucket/tilee. Den Bucket muss es schon geben"
                        ),
                        "",
                    )
                    .await?;
                let key = talk.asks(&words!("The access key", "Der Zugangsschlüssel (Access Key)"), "").await?;
                let secret = talk.asks_secret(&words!("The secret key that belongs to it", "Der geheime Schlüssel dazu (Secret Key)")).await?;
                let sign_in = format!("{}\naccess_key_id = {key}\nsecret_access_key = {secret}", storage(&address));
                Ok(Place { words: vec![format!("{}/{bucket}", clean_name(&address)), bucket], sign_in })
            }
            _ => {
                talk.tell(&words!(
                    "Install rclone on any computer (https://rclone.org). Set the storage up with rclone config, then run rclone config dump.",
                    "Installiere rclone auf irgendeinem Rechner (https://rclone.org). Richte den Speicher mit rclone config ein und starte dann rclone config dump."
                ));
                let is_whole = |text: &str| serde_json::from_str::<serde_json::Value>(text).is_ok();
                let sign_in = talk.asks_secret_of_lines(&words!("What it prints", "Was es ausgibt"), is_whole).await?;
                let name = talk.asks(&words!("Your name for this place", "Dein Name für diesen Ort"), "").await?;
                let folder = talk.asks(&folder_there, usual).await?;
                Ok(Place { words: vec![name, folder], sign_in })
            }
        }
    }
}

/// A backup that can be brought back: a folder here, a copy by its name in another place, or a file that only the program with the
/// window sees.
enum Kept {
    Here(PathBuf),
    At(String),
    Given(String),
}

/// The backups in the server's folder that are whole, with what the person reads of each.
fn backups_in(folder: &Path) -> Vec<(PathBuf, Words)> {
    let kinds = [
        ("backups", Words::same("")),
        ("before-update", words!(", before the last update", ", vor der letzten Aktualisierung")),
        ("before-renewal", words!(", before the Linux was renewed", ", bevor das Linux erneuert wurde")),
        ("before-restore", words!(", before a backup was brought back", ", bevor eine Sicherung zurückgeholt wurde")),
    ];
    let of_kind = |(kind, which): &(&str, Words)| {
        let dated = read_dir(folder.join(kind)).into_iter().flatten().flatten().map(|entry| entry.path());
        let whole = dated.filter(|dated| dated.join("SHA256SUMS").is_file());
        whole
            .filter_map(|dated| {
                let when = moment(dated.file_name()?.to_str()?)?;
                Some((dated, words!("{when}{which}", "{when}{which}"; which)))
            })
            .collect::<Vec<_>>()
    };
    kinds.iter().flat_map(of_kind).collect()
}

/// When a backup was made, by the name of its folder: 2026-12-30T020000Z.
fn moment(stamp: &str) -> Option<String> {
    let (day, time) = stamp.split_at_checked("2026-12-30".len())?;
    Some(format!("{day} {}:{} UTC", time.get(1..3)?, time.get(3..5)?))
}

/// A place for copies, as `scripts/copies set` takes it: these words, and the sign-in as rclone has it, which stays secret.
struct Place {
    words: Vec<String>,
    sign_in: String,
}

/// What rclone has to know of a storage with an access key before that. Most have their region in their name.
fn storage(address: &str) -> String {
    let host = clean_name(address);
    let url = if address.starts_with("http") && address.contains("://") { address.to_owned() } else { format!("https://{address}") };
    let providers = [
        ("amazonaws.com", "AWS"),
        ("googleapis.com", "GCS"),
        ("r2.cloudflarestorage.com", "Cloudflare"),
        ("your-objectstorage.com", "Hetzner"),
        ("ionoscloud.com", "IONOS"),
        ("wasabisys.com", "Wasabi"),
    ];
    let provider = providers.iter().find(|(end, _)| host.strip_suffix(end).is_some_and(|before| before.ends_with('.'))).map_or("Other", |(_, provider)| *provider);
    let region = match provider {
        "Cloudflare" => Some("auto"),
        "Hetzner" => host.split('.').next(),
        _ => host.strip_prefix("s3").and_then(|rest| rest.strip_prefix(['.', '-'])).and_then(|rest| rest.split('.').next()).filter(|region| region.contains('-')),
    };
    let region = region.map(|region| format!("\nregion = {region}")).unwrap_or_default();
    format!("[place]\ntype = s3\nprovider = {provider}\nendpoint = {url}{region}")
}

/// One that `scripts/copies list` names, with its size and whose it is: its name, and what the person reads.
fn copy(line: &str) -> Option<(&str, Words)> {
    let (name, rest) = line.split_once(' ')?;
    let (bytes, whose) = rest.split_once(' ')?;
    let megabytes = bytes.parse::<u64>().ok()? / 1_000_000;
    // tilee-<the server's id>-2026-12-30T020000Z.tar.age
    let when = name.splitn(3, '-').nth(2)?;
    let when = moment(when)?;
    let of_another = words!(", of another server", ", von einem anderen Server").only_if(whose != "this server");
    Some((name, words!("{when}, {megabytes} MB{of_another}", "{when}, {megabytes} MB{of_another}"; of_another)))
}

/// Takes a folder away with all that is in it, if it is there.
pub fn is_gone(folder: &Path) -> Done {
    match remove_dir_all(folder) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

impl crate::server::Server {
    /// How they stand, as `scripts/copies` writes it.
    pub fn copies(&self) -> Copies {
        let written = std::fs::read(self.folder.join("copies/state.json")).ok().and_then(|text| serde_json::from_slice(&text).ok());
        written.unwrap_or_else(|| Copies { kept: 7, ..Copies::default() })
    }

    pub fn key_of_copies(&self) -> String {
        read_to_string(self.folder.join("copies/key")).unwrap_or_default().trim_end().to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_rclone_has_to_know_of_a_storage_stands_in_its_address() {
        for (address, provider, region) in [
            ("s3.eu-central-1.amazonaws.com", "AWS", "eu-central-1"),
            ("https://storage.googleapis.com", "GCS", ""),
            ("abc.r2.cloudflarestorage.com", "Cloudflare", "auto"),
            ("fsn1.your-objectstorage.com", "Hetzner", "fsn1"),
            ("s3-eu-central-2.ionoscloud.com", "IONOS", "eu-central-2"),
            ("s3.eu-central-003.backblazeb2.com", "Other", "eu-central-003"),
            ("s3.wasabisys.com", "Wasabi", ""),
            ("minio.example.org:9000", "Other", ""),
        ] {
            let url = if address.starts_with("https") { address.to_owned() } else { format!("https://{address}") };
            let region = if region.is_empty() { String::new() } else { format!("\nregion = {region}") };
            assert_eq!(storage(address), format!("[place]\ntype = s3\nprovider = {provider}\nendpoint = {url}{region}"));
        }
    }

    #[test]
    fn a_copy_is_read_by_when_it_was_made_and_whose_it_is() {
        let read = |whose| copy(&format!("tilee-aaaaaa-2026-12-30T021500Z.tar.age 5300000 {whose}")).unwrap().1.de;
        assert_eq!(read("this server"), "2026-12-30 02:15 UTC, 5 MB");
        assert_eq!(read("another server"), "2026-12-30 02:15 UTC, 5 MB, von einem anderen Server");
        assert!(copy("something else").is_none());
    }
}

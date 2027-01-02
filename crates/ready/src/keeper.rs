//! What looks after the server: it does one command of whoever started it, and puts back what it had changed if that ends
//! early.

use std::fs::{File, Permissions, set_permissions};
use std::os::unix::fs::PermissionsExt as _;
use std::sync::Arc;

use rustix::fs::{FlockOperation, flock};
use tilee_setup::{Event, Question};

use crate::first::again;
use crate::log::Log;
use crate::machine::Computer;
use crate::server::Server;
use crate::talk::{Done, Ended, Language, Talk, stop, words};
use crate::watch::watch;
use crate::way::url;

pub struct Keeper {
    pub server: Arc<Server>,
    pub computer: Computer,
    pub talk: Talk,
    /// The program with the window can make its computer the server's AI.
    pub brings_ai: bool,
    pub back: Option<Back>,
    /// Held for as long as the server is changed.
    lock: Option<File>,
}

/// What is put back when a command ends early.
pub enum Back {
    /// The settings in `.env.before`, and the server with them.
    Settings,
    /// The container that makes copies of the backups at night.
    Nights,
    /// The names of the images from before an update. The server itself was not touched yet.
    Images,
    /// The version from before an update, with its data: the server was stopped for the new one.
    Version,
}

/// Where the settings are kept for that.
const BEFORE: &str = ".env.before";

impl Keeper {
    pub fn new(server: Server, language: Option<Language>, is_program: bool) -> Self {
        let log = Log::new(server.folder.join("server.log"));
        let brings_ai = is_program && std::env::var("TILEE_BRINGS_AI").is_ok_and(|brings| !brings.is_empty());
        Self { server: Arc::new(server), computer: Computer::from_env(), talk: Talk::new(language, is_program, log), brings_ai, back: None, lock: None }
    }

    /// Does what these words say. Without any, that is the questions of the setting up, and a menu once that is done.
    pub async fn does(&mut self, words: &[&str]) -> Done {
        self.begins().await?;
        match words {
            [command, more @ ..] => self.command(command, more).await,
            [] if self.server.is_set_up() => self.menu().await,
            [] => self.sets_up().await,
        }
    }

    async fn command(&mut self, command: &str, more: &[&str]) -> Done {
        if !matches!(command, "setup" | "watch") && !self.server.is_set_up() {
            return stop(words!(
                "Tilee isn't set up on this computer yet. Start this without a command.",
                "Tilee ist auf diesem Rechner noch nicht eingerichtet. Starte das hier ohne Befehl."
            ));
        }
        // What was broken off on its way back to the version from before an update gets there first: until then this is no whole
        // server.
        if self.is_going_back() && !matches!(command, "watch" | "shell" | "remove") {
            self.alone()?;
            self.goes_back().await?;
        }
        let name = more.first().copied();
        match command {
            "setup" => self.sets_up().await,
            "address" => self.takes_new_address().await,
            "check" => self.checks().await,
            "invite" => self.invites(name).await,
            "password" => self.gives_a_password(name).await,
            "suspend" => self.suspends(name).await,
            "unsuspend" => self.lets_in_again(name).await,
            "ai" => self.connects_an_ai(name).await,
            "set" => self.changes(more).await,
            "stop" => self.stops().await,
            "start" => self.starts().await,
            "restart" => self.restarts().await,
            "update" => self.updates().await,
            "backup" => self.backs_up(name).await,
            "restore" => self.brings_back(name).await,
            "copies" => self.copies(name).await,
            "remove" => self.removes().await,
            "shell" => self.opens_a_shell(more),
            // These are for the program with the window.
            "watch" => watch(&self.server).await.map_err(Ended::Unexpected),
            "own" => self.makes_own_account().await,
            "computer" => self.computer_as_ai(name).await,
            "move" => self.moves().await,
            "renew" => self.renews().await,
            "arrive" => self.arrives().await,
            "left" => self.has_left().await,
            _ => stop(words!("There is no command {command}. The commands: {COMMANDS}.", "Einen Befehl {command} gibt es nicht. Die Befehle: {COMMANDS}.")),
        }
    }

    /// Looks whether it can work here at all, and in which language.
    async fn begins(&mut self) -> Done {
        // The folder is the volume itself, or nothing that Docker mounts from it would be there.
        let probe = format!(".here-{}", std::process::id());
        File::create(self.server.mounted.join(&probe))?;
        let is_there = self.server.folder.join(&probe).exists();
        std::fs::remove_file(self.server.mounted.join(&probe))?;
        if !is_there {
            return stop(words!(
                "This program can't use the volumes of this Docker. Set up Tilee from the repository instead (docs/running-a-server.md).",
                "Dieses Programm kann die Volumes dieses Dockers nicht benutzen. Richte Tilee stattdessen aus dem Repository ein (docs/running-a-server.md)."
            ));
        }
        set_permissions(&self.server.folder, Permissions::from_mode(0o700))?;
        let kept = self.server.folder.join(".language");
        if self.talk.language.is_none() {
            let before = std::fs::read_to_string(&kept).ok().and_then(|language| Language::named(language.trim()));
            self.talk.language = before.or(self.talk.is_program.then_some(Language::English));
        }
        while self.talk.language.is_none() {
            self.talk.prints(format_args!("\n  1  English\n  2  Deutsch\n"));
            self.talk.language = match &*self.talk.asks(&words!("Language", "Sprache"), "1").await? {
                "1" => Some(Language::English),
                "2" => Some(Language::German),
                other => Language::named(other),
            };
        }
        let language = self.talk.language.unwrap_or(Language::English);
        Ok(std::fs::write(kept, format!("{}\n", language.name()))?)
    }

    /// Only one at a time changes the server.
    pub fn alone(&mut self) -> Done {
        if self.lock.is_some() {
            return Ok(());
        }
        let lock = File::create(self.server.folder.join(".lock"))?;
        if flock(&lock, FlockOperation::NonBlockingLockExclusive).is_err() {
            return stop(words!("This program is already running on this computer.", "Dieses Programm läuft auf diesem Rechner schon."));
        }
        self.lock = Some(lock);
        Ok(())
    }

    /// Keeps the settings as they are now, for the way back.
    pub fn keeps_settings(&self) -> Done {
        let before = self.server.folder.join(BEFORE);
        std::fs::copy(self.server.env_file(), &before)?;
        Ok(set_permissions(before, Permissions::from_mode(0o600))?)
    }
    /// They are the ones again.
    pub fn takes_settings_back(&self) -> Done {
        Ok(std::fs::rename(self.server.folder.join(BEFORE), self.server.env_file())?)
    }
    /// The new ones hold from now on.
    pub fn forgets_settings(&mut self) -> Done {
        self.back = None;
        Ok(std::fs::remove_file(self.server.folder.join(BEFORE))?)
    }

    /// Puts back what a command had changed that ended early.
    pub async fn puts_back(&mut self) -> Done {
        match self.back.take() {
            None => Ok(()),
            Some(Back::Nights) => Ok(self.starts_nights().await?),
            Some(Back::Images) => {
                self.names_images_back().await;
                self.forgets_version().await;
                Ok(())
            }
            Some(Back::Version) => self.goes_back().await,
            Some(Back::Settings) => {
                self.talk.gap();
                self.takes_settings_back()?;
                _ = self.talk.log.runs(self.server.compose(&["down", "--remove-orphans"])).await;
                _ = self.opens_ports().await;
                let up = self.talk.log.runs(self.server.script("up", &["--no-build"]));
                Ok(self.talk.step(&words!("Going back to how it was", "Stelle den alten Zustand wieder her"), up).await?)
            }
        }
    }

    /// Asks the program with the window to do something, and gives back what it answers: nothing when it did not work.
    pub async fn has_done(&mut self, what: Question) -> Done<String> {
        self.talk.event(&Event::Question(what));
        self.talk.answers().await
    }

    /// A shell in the server's folder, or one command there. It takes the place of this program.
    fn opens_a_shell(&self, command: &[&str]) -> Done {
        use std::os::unix::process::CommandExt as _;
        if command.is_empty() {
            self.talk.tell(&words!(
                "You are in the server's folder. The settings are in .env. After a change, run scripts/up --no-build. To leave, type exit.",
                "Du bist im Ordner des Servers. Die Einstellungen stehen in .env. Starte nach einer Änderung scripts/up --no-build. Mit exit kommst du hinaus."
            ));
        }
        let (name, arguments) = command.split_first().unwrap_or((&"bash", &[]));
        let mut shell = std::process::Command::new(name);
        // An archive's parts lie where Docker finds them too (scripts/export-workspace).
        shell.args(arguments).current_dir(&self.server.folder).env("BOARD_ENV_FILE", self.server.env_file()).env("BOARD_ARCHIVE_STAGING", self.server.folder.join(".archive"));
        Err(shell.exec().into())
    }

    /// The newest release's own program does the update.
    pub async fn updates_to_newest(&mut self) -> Done {
        if self.server.repository.is_none() {
            return self.updates().await;
        }
        let image = self.server.fetches_newest(&self.talk).await?;
        again(&self.server.socket, &image, &["update"]).await
    }

    /// The hub's answer to a command of its administrator. What it says when it refuses is shown.
    pub async fn admin_says(&self, words: &[&str]) -> Done<String> {
        self.server.admin(words).says_or_why().await.map_err(|said| {
            self.talk.shows(&said);
            Ended::Quietly
        })
    }

    /// The menu of what people do most often.
    async fn menu(&mut self) -> Done {
        let (old, new) = self.server.versions()?;
        // This program is of a later release than the server, which lacks what came since.
        let is_newer = new > old;
        let has_boards = self.server.has_boards();
        let update = ("update", words!("Update it", "Aktualisieren"));
        let own = self.server.people().await.and_then(|people| self.server.awaits(&people));
        let who = own.as_deref().unwrap_or_default();
        let offers = [
            (is_newer, update.clone()),
            (own.is_some(), ("own", words!("Make my own account: {who}", "Mein eigenes Konto anlegen: {who}"))),
            (true, ("check", words!("Check whether everything works", "Prüfen, ob alles geht"))),
            (true, ("invite", words!("Invite somebody", "Jemanden einladen"))),
            (true, ("password", words!("Somebody forgot their password", "Jemand hat das Passwort vergessen"))),
            (self.brings_ai && !is_newer, ("computer", words!("This computer as the AI", "Dieser Rechner als KI"))),
            (has_boards, ("ai", words!("Connect an AI for somebody", "Eine KI für jemanden verbinden"))),
            (!has_boards, ("boards", words!("Add boards", "Boards dazunehmen"))),
            (true, ("setup", words!("Change how people get to it", "Ändern, wie alle hierher kommen"))),
            (true, ("backup", words!("Back up now", "Jetzt sichern"))),
            (!is_newer, ("restore", words!("Bring a backup back", "Eine Sicherung zurückholen"))),
            (!is_newer, ("copies", words!("Copies of the backups in another place", "Kopien der Sicherungen an einem anderen Ort"))),
            (!is_newer, update),
            (true, ("remove", words!("Remove Tilee completely", "Tilee ganz entfernen"))),
            // Somebody with a window has it closed instead, and no terminal.
            (!self.talk.is_program, ("shell", words!("A shell, for everything else", "Eine Shell, für alles andere"))),
            (!self.talk.is_program, ("nothing", words!("Nothing", "Nichts"))),
        ];
        let (commands, answers): (Vec<_>, Vec<_>) = offers.into_iter().filter(|(is_offered, _)| *is_offered).map(|(_, offer)| offer).unzip();
        let url = url(&self.server.settings());
        let is_out = words!(" Version {new} is available.", " Version {new} ist verfügbar.").only_if(is_newer);
        let lacks = words!(" You have no account there yet.", " Du hast dort noch kein Konto.").only_if(own.is_some());
        let asks = words!("Your Tilee {old} is at {url}.{is_out}{lacks} What next?", "Dein Tilee {old} ist unter {url}.{is_out}{lacks} Was möchtest du?"; is_out, lacks);
        let (command, with) = match commands[self.talk.chooses(&asks, 0, &answers).await?] {
            "nothing" => return Ok(()),
            "update" => return self.updates_to_newest().await,
            "boards" => ("set", "BOARDS=on".to_owned()),
            "password" => ("password", self.talk.asks(&words!("Their username", "Der Benutzername"), "").await?),
            "ai" => ("ai", self.talk.asks(&words!("For whom? Their username", "Für wen? Der Benutzername"), &self.server.settings().get("ADMINS")).await?),
            other => return self.command(other, &[]).await,
        };
        self.command(command, &[&with]).await
    }
}

/// What somebody can type.
const COMMANDS: &str = "setup, address, check, invite, password, suspend, unsuspend, ai, set, stop, start, restart, update, backup, restore, copies, remove, shell";

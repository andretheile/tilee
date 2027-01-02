//! Deleting the server from the machine, with all that is in it and nothing else.

use std::fs::read_to_string;

use tilee_setup::{Event, Way};

use crate::keeper::Keeper;
use crate::program::{Failed, Program};
use crate::server::{TUNNEL, VOLUME};
use crate::talk::{Done, Ended, Words, stop, words};
use crate::way::{url, way};

/// The volumes that any of the compose files gives a Tilee, and those of the provisioner (`scripts/start-provisioner`). The way
/// to reach it may have changed, and the volumes of the one before stay with that.
pub const OWN_VOLUMES: [&str; 8] =
    ["board-hub-data", "board-provision", "board-provisioner-state", "board-provisioner-token", "board-tailscale", "board-caddy-data", "board-caddy-config", "board-link-state"];
const OWN_NETWORKS: [&str; 6] = ["board-hub-net", "board-link", "board-embed", "board-speech", "board-model", "board-metrics"];

impl Keeper {
    pub async fn removes(&mut self) -> Done {
        self.alone()?;
        let settings = self.server.settings();
        let (way, url) = (way(&settings), url(&settings));
        self.talk.tell(&self.what_goes().await);
        let keeps = words!("Keep Tilee: nothing is deleted", "Tilee behalten: Nichts wird gelöscht");
        let (backs_up, goes_on) = if self.talk.is_program {
            let answers = [words!("Back up first", "Erst sichern"), words!("No backup", "Keine Sicherung"), keeps];
            let chosen = self.talk.chooses(&words!("Back up before that?", "Vorher sichern?"), 0, &answers).await?;
            (chosen == 0, chosen < 2)
        } else {
            let answers = [
                words!("I have one or need none", "Ich habe eine oder brauche keine"),
                words!("Not yet: make one first with the command backup /a/folder/of/yours", "Noch nicht: Mach zuerst eine, mit dem Befehl backup /ein/ordner/von/dir"),
                keeps,
            ];
            let chosen = self.talk.chooses(&words!("Is there a backup you want to keep?", "Gibt es eine Sicherung, die du behalten willst?"), 2, &answers).await?;
            (false, chosen == 0)
        };
        let nothing = words!("Nothing was deleted.", "Nichts wurde gelöscht.");
        if !goes_on {
            self.talk.tell(&nothing);
            return Ok(());
        }
        if backs_up {
            self.backs_up(None).await?;
        }
        let key = self.server.key_of_copies();
        if !key.is_empty() {
            self.talk.tell(&words!(
                "Copies of your backups in other places stay there. The key that opens them is deleted with your Tilee, so save it now:",
                "Kopien deiner Sicherungen an anderen Orten bleiben dort. Der Schlüssel, der sie öffnet, wird mit deinem Tilee gelöscht, also speichere ihn jetzt:"
            ));
            self.talk.tell(&Words::same(key));
        }
        let word = self
            .talk
            .asks(&words!("This cannot be undone. Type DELETE to delete everything", "Das lässt sich nicht rückgängig machen. Tippe LÖSCHEN, um alles zu löschen"), "")
            .await?;
        if !matches!(&*word.to_lowercase(), "delete" | "löschen" | "loeschen") {
            self.talk.tell(&nothing);
            return Ok(());
        }
        let mut computers = self.server.ai_computers().await;
        if !computers.is_empty() && self.brings_ai {
            match &*self.takes_computer_away().await? {
                "y" => computers = self.server.ai_computers().await,
                "" => {
                    let asks = words!("The model of the AI is still on this computer. Go on anyway?", "Das Modell der KI ist noch auf diesem Rechner. Trotzdem weitermachen?");
                    if !self.talk.is_it(&asks, false).await? {
                        return Err(Ended::Quietly);
                    }
                }
                _ => {}
            }
        }
        self.talk.gap();
        if self.talk.step(&words!("Deleting it", "Lösche es"), self.deletes_all()).await.is_err() {
            return stop(words!("Some of it is still there. Try again.", "Ein Teil ist noch da. Versuche es noch einmal."));
        }
        self.deletes_own_volume().await?;
        self.talk.tell(&words!("Your Tilee is deleted.", "Dein Tilee ist gelöscht."));
        self.says_what_is_left(way, &url, &computers);
        Ok(())
    }

    /// What all is deleted, and what stays.
    async fn what_goes(&self) -> Words {
        let people = self.server.people().await.unwrap_or_default();
        let people = people.iter().map(|person| &*person.handle).collect::<Vec<_>>().join(", ");
        let people = if people.is_empty() { people } else { format!(" ({people})") };
        let what = if self.server.has_boards() {
            words!("the boards, files, chats and tiles of everybody{people}, their workspaces, ", "die Boards, Dateien, Chats und Tiles von allen{people}, ihre Arbeitsbereiche ")
        } else {
            words!("the accounts and conversations of everybody{people}, ", "die Konten und Unterhaltungen von allen{people}, ")
        };
        let has_own_linux = self.computer.has_own_linux;
        let around = if has_own_linux {
            words!("The small Linux that it runs in is deleted too", "Auch das kleine Linux, in dem es läuft, wird gelöscht")
        } else {
            words!("Docker and everything else in it stay as they are", "Docker und alles andere darin bleiben, wie sie sind")
        };
        let backups = match (self.talk.is_program, has_own_linux) {
            (true, true) => words!(". The backups in your folder \"Tilee Backups\" stay", ". Die Sicherungen in deinem Ordner „Tilee Backups“ bleiben"),
            (true, false) => words!(". So do the backups in your folder \"Tilee Backups\"", ". Auch die Sicherungen in deinem Ordner „Tilee Backups“ bleiben"),
            _ => words!(". The backups beside the server are deleted too", ". Auch die Sicherungen neben dem Server werden gelöscht"),
        };
        words!(
            "This deletes your Tilee from this computer for good: the server, {what}and Tilee's programs. {around}{backups}.",
            "Das löscht dein Tilee endgültig von diesem Rechner: den Server, {what}und die Programme von Tilee. {around}{backups}."; what, around, backups
        )
    }

    fn says_what_is_left(&self, way: Way, url: &str, computers: &str) {
        match way {
            Way::Tailscale => self.talk.tell(&words!(
                "One more thing for you to do: open https://login.tailscale.com/admin/machines, press the three dots beside \"tilee\" and choose \"Remove\".",
                "Eins bleibt dir noch zu tun: Öffne https://login.tailscale.com/admin/machines, drücke auf die drei Punkte neben „tilee“ und wähle „Remove“."
            )),
            Way::Name | Way::Address => {
                let name = url.trim_start_matches("https://");
                let entry = words!(". Also delete the entry for {name}", ". Lösche auch den Eintrag für {name}").only_if(way == Way::Name);
                self.talk.tell(&words!(
                    "One more thing for you to do: if you opened the ports 80, 443 and 8443 for Tilee, close them again on your router or at your provider{entry}.",
                    "Eins bleibt dir noch zu tun: Hast du für Tilee die Ports 80, 443 und 8443 freigegeben, dann schließe sie wieder, am Router oder beim Anbieter{entry}."; entry
                ));
            }
            Way::HomeEncrypted => self.talk.tell(&words!(
                "One more thing for you to do: if this Tilee doesn't come back, delete its certificate on each device. It is called \"Tilee at home\".",
                "Eins bleibt dir noch zu tun: Kommt dieses Tilee nicht wieder, dann lösche auf jedem Gerät sein Zertifikat. Es heißt „Tilee at home“."
            )),
            Way::Home | Way::Untold => {}
        }
        if !computers.is_empty() {
            self.talk.tell(&words!(
                "{computers} ran an AI for this Tilee. Its program is still there. This command deletes it with its model: tilee-ai remove",
                "Die KI lief auf: {computers}. Das Programm dafür ist noch dort. Dieser Befehl löscht es samt Modell: tilee-ai remove"
            ));
        }
        if !self.talk.is_program {
            let image = self.server.official_name("server");
            return self.talk.tell(&words!("To delete this program too, run: docker image rm {image}", "Dieses Programm selbst löschst du mit: docker image rm {image}"));
        }
        if !self.computer.has_own_linux {
            self.talk.tell(&words!(
                "If you installed Docker only for Tilee, uninstall it like any other program.",
                "Hast du Docker nur für Tilee installiert, dann deinstalliere es wie jedes andere Programm."
            ));
        }
        self.talk.event(&Event::Gone);
    }

    /// Deletes it all, and fails when some of it is still there.
    pub async fn deletes_all(&self) -> Result<(), Failed> {
        let (server, log) = (&self.server, &self.talk.log);
        let machine = server.settings().get("PROVISION_MACHINE");
        let images = self.images().await;
        // The device leaves its account there, so that the name leads nowhere.
        if server.container(TUNNEL).await.is_some_and(|one| one.runs()) {
            _ = log.runs(Program::new("timeout", &["30", "docker", "exec", TUNNEL, "tailscale", "logout"])).await;
        }
        let of_it = async || {
            let all = server.containers().await?;
            Ok::<_, Failed>(server.own(&all).chain(all.iter().filter(|one| one.whose(&machine).is_some())).map(|one| one.name.clone()).collect::<Vec<_>>())
        };
        let containers = of_it().await?;
        if !containers.is_empty() {
            // The provisioner first, which would make a workspace anew.
            _ = log.runs(Program::docker(&["container", "stop", "--time", "1", &server.provisioner])).await;
            log.runs(Program::docker(&[&["container", "rm", "--force"], &*texts(&containers)].concat())).await?;
        }
        for (kind, own) in [("network", &OWN_NETWORKS[..]), ("volume", &OWN_VOLUMES)] {
            let (there, of_workspaces) = server.names_of(kind).await?;
            for name in there.iter().filter(|name| own.contains(&&***name) || of_workspaces.contains(name)) {
                _ = log.runs(Program::docker(&[kind, "rm", name])).await;
            }
        }
        // An image that something else on this machine uses stays, and so does this program's.
        for image in images {
            _ = log.runs(Program::docker(&["image", "rm", &image])).await;
        }
        let (volumes, of_workspaces) = server.names_of("volume").await?;
        let is_gone = of_it().await?.is_empty() && of_workspaces.is_empty() && !volumes.iter().any(|name| OWN_VOLUMES.contains(&&**name));
        if is_gone { Ok(()) } else { Err(Failed::to("deleting it all")) }
    }

    /// The images of a release by all of their names, those that the compose files name, the one that checks signatures, and
    /// rclone's. This program's own is in use for as long as it runs.
    async fn images(&self) -> Vec<String> {
        let server = &self.server;
        let own: Vec<String> = ["hub", "provisioner", "workspace", "server"].iter().flat_map(|part| [format!("board-{part}"), server.official_name(part)]).collect();
        let listed = Program::docker(&["image", "ls", "--digests", "--format", "{{.Repository}}|{{.Tag}}|{{.Digest}}"]).says().await.unwrap_or_default();
        let of_release = listed.lines().filter_map(|line| {
            let mut parts = line.split('|');
            let (name, tag, digest) = (parts.next()?, parts.next()?, parts.next()?);
            let is = |part: &str| part != "<none>";
            let which = if is(tag) { format!(":{tag}") } else { format!("@{}", Some(digest).filter(|digest| is(digest))?) };
            own.iter().any(|one| one == name).then(|| format!("{name}{which}"))
        });
        let of_compose = server.compose(&["config", "--images"]).says().await.unwrap_or_default();
        // COSIGN_IMAGE="…", and RCLONE_IMAGE="${…:-…}".
        let named_in = |script: &str, name: &str| {
            let text = read_to_string(server.folder.join("scripts").join(script)).unwrap_or_default();
            let value = text.lines().find_map(|line| line.strip_prefix(name)?.strip_prefix("=\"")?.strip_suffix('"').map(str::to_owned))?;
            Some(value.split_once(":-").map_or(value.clone(), |(_, usual)| usual.trim_end_matches('}').to_owned()))
        };
        let of_scripts = [named_in("official-build", "COSIGN_IMAGE"), named_in("copies", "RCLONE_IMAGE")];
        of_release.chain(of_compose.lines().map(str::to_owned)).chain(of_scripts.into_iter().flatten()).collect()
    }

    /// This program's folder is the last volume, which goes once nothing uses it: a moment after this has ended.
    pub async fn deletes_own_volume(&self) -> Result<(), Failed> {
        let socket = format!("{}:/var/run/docker.sock", self.server.socket);
        let once_free = "n=0; until docker volume rm \"$1\" || [ \"$n\" -ge 120 ]; do n=$((n + 1)); sleep 1; done";
        let how = ["run", "--detach", "--rm", "--pull", "never", "--network", "none", "--log-driver", "none", "--volume", &socket];
        Program::docker(&[&how[..], &["--entrypoint", "sh", &self.server.image, "-c", once_free, "sh", VOLUME]].concat()).ends().await
    }
}

fn texts(names: &[String]) -> Vec<&str> {
    names.iter().map(String::as_str).collect()
}

//! Setting a Tilee up with a few questions, and changing later how people get to it.

use std::fs::{File, OpenOptions};
use std::io::Write as _;
use std::net::Ipv4Addr;
use std::os::unix::fs::OpenOptionsExt as _;
use std::time::Duration;

use tilee_setup::{Event, ForAi, Question, Way};

use crate::keeper::{Back, Keeper};
use crate::machine::{addresses_of, free_block, is_public, memory};
use crate::people::{is_handle, last_line};
use crate::reach::says_whether;
use crate::server::Server;
use crate::talk::{Done, Ended, Words, stop, words};
use crate::way::{cannot, clean_name, is_name, tiles_url, url, way};

/// Below so many MB of memory it can get tight with boards.
const TIGHT: u64 = 3500;

/// The compose files of every way to the server. What the operator added beside them stays.
const OF_WAYS: [&str; 8] = [
    "compose.yaml",
    "compose.proxy.yaml",
    "compose.one-name.yaml",
    "compose.address.yaml",
    "compose.ipv6.yaml",
    "compose.tailscale.yaml",
    "compose.traefik.yaml",
    "compose.traefik.acme.yaml",
];

/// How people are to get to it, and by which name or address.
pub struct Wanted {
    pub way: Way,
    pub name: String,
    /// The name and port of the tiles' origin; at home that has a port of its own on the same name.
    pub tiles: String,
}

impl Wanted {
    /// The tiles have the same name, and another port.
    pub fn one_name(way: Way, name: String) -> Self {
        Self { way, tiles: format!("{name}:8443"), name }
    }

    /// Nobody else gets there.
    fn is_this_machine_alone(&self) -> bool {
        self.way == Way::Home && self.name == "localhost"
    }

    fn ports(&self) -> &'static [u16] {
        match self.way {
            Way::Name | Way::Address if self.tiles.ends_with(":8443") => &[80, 443, 8443],
            Way::Name | Way::Address => &[80, 443],
            Way::Home => &[4400, 4401],
            Way::Tailscale | Way::Untold => &[],
        }
    }
}

impl Server {
    /// The setting that names the compose files: these of a way in place of those of another.
    pub fn compose_files(&self, of_way: &[&str]) -> String {
        let now = self.settings().get("COMPOSE_FILE");
        let added = now.split(':').filter(|file| !file.is_empty() && !OF_WAYS.contains(file));
        ["compose.yaml"].into_iter().chain(of_way.iter().copied()).chain(added).collect::<Vec<_>>().join(":")
    }
}

impl Keeper {
    pub async fn sets_up(&mut self) -> Done {
        // A server that somebody set up from a checkout is theirs to run from there.
        if let Some(hub) = self.server.container(&self.server.hub).await.filter(|hub| *hub.from != *self.server.folder) {
            let from = hub.from;
            return stop(words!(
                "A Tilee runs on this machine already, set up from {from}. This program looks only after one it set up itself. Nothing was changed.",
                "Auf diesem Rechner läuft schon ein Tilee, eingerichtet aus {from}. Dieses Programm kümmert sich nur um eins, das es selbst eingerichtet hat. Nichts wurde geändert."
            ));
        }
        let is_new = !self.server.is_set_up();
        if is_new {
            self.talk.tell(&words!(
                "This sets up a Tilee of your own on this machine: a few questions, then everything is fetched and started. Nothing leaves Docker, and you can start over at any time.",
                "Das richtet dein eigenes Tilee auf diesem Rechner ein: ein paar Fragen, dann wird alles geholt und gestartet. Nichts davon liegt außerhalb von Docker, und du kannst jederzeit neu anfangen."
            ));
            self.places_files().await?;
        }
        self.alone()?;
        if !self.server.env_file().exists() {
            let mut file = OpenOptions::new().write(true).create_new(true).mode(0o600).open(self.server.env_file())?;
            writeln!(file, "# Written by the ready server (docker/README.md, \"The ready server\"). Every setting is in \"The hub's settings\" there.")?;
        }
        let before = url(&self.server.settings());
        let (wanted, person, model) = self.asks_everything(is_new).await?;
        let taken = if is_new || wanted.way != Way::Home { self.computer.ports_taken(&self.server, wanted.ports()).await.join(" ") } else { String::new() };
        if !taken.is_empty() {
            return stop(words!(
                "Another program on this machine uses port {taken}, which Tilee needs for this. Stop that program, or start again and choose another way. A server that already has a web server in front: docker/README.md, \"Behind an existing Traefik\".",
                "Ein anderes Programm auf diesem Rechner benutzt Port {taken}, den Tilee dafür braucht. Beende es, oder fang noch einmal an und wähle einen anderen Weg. Ein Server, der schon einen Webserver davor hat: docker/README.md, „Behind an existing Traefik“."
            ));
        }
        self.changes_way(&wanted, person.as_deref(), is_new).await?;
        let wanted = if wanted.way == Way::Tailscale { self.opens_the_tunnel().await? } else { wanted };
        if wanted.way == Way::Tailscale {
            self.writes_way(&wanted)?;
        }
        self.stage("start");
        self.talk.tell(&words!("That was all you had to do. The rest takes some minutes.", "Das war alles, was du tun musstest. Der Rest dauert ein paar Minuten."));
        self.talk.gap();
        if is_new {
            self.talk.step(&words!("Fetching Tilee and checking its signature", "Hole Tilee und prüfe seine Signatur"), self.fetches_images(&self.server.folder)).await?;
        }
        let up = self.talk.log.runs(self.server.script("up", &["--no-build"]));
        self.talk.step(&words!("Starting it", "Starte es"), up).await?;
        File::create(self.server.folder.join(".ready"))?;
        self.forgets_settings()?;
        let gets_in = says_whether(&self.server, &self.talk, Duration::from_secs(1500)).await;
        match person {
            Some(person) => self.welcomes(&wanted, &person, model.as_deref(), gets_in).await?,
            None => self.says_where_it_is_now(&before).await?,
        }
        if gets_in { Ok(()) } else { Err(Ended::Quietly) }
    }

    /// To a program: which part of the setting up begins.
    pub fn stage(&self, of: &str) {
        if self.talk.is_program {
            self.talk.event(&Event::Stage { of: of.to_owned() });
        }
    }

    /// Asks until it is right: how people get to it, and of a new one also who sets it up, and which model this computer is to
    /// have as its AI.
    async fn asks_everything(&mut self, is_new: bool) -> Done<(Wanted, Option<String>, Option<String>)> {
        let admin = Some(self.server.settings().get("ADMINS")).filter(|admins| !admins.is_empty());
        let guess = admin.unwrap_or_else(|| handle_from(&self.computer.person));
        loop {
            if is_new {
                self.stage("what");
                self.asks_what().await?;
            }
            let has_boards = self.server.has_boards();
            self.stage("way");
            let wanted = self.asks_way(has_boards).await?;
            let (mut person, mut model) = (None, None);
            if is_new {
                self.stage("person");
                person = Some(self.asks_who(&guess).await?);
                if self.brings_ai {
                    self.stage("ai");
                    let of = if has_boards { "" } else { "chat" };
                    model = self.chooses_model(|version| ForAi::Offer { version, of: of.to_owned() }).await?;
                }
            }
            let Wanted { name, tiles, .. } = &wanted;
            self.talk.tell(&match wanted.way {
                Way::Tailscale => words!("So: from everywhere, through Tailscale.", "Also: von überall, durch Tailscale."),
                _ if wanted.is_this_machine_alone() => words!("So: http://localhost:4400, on this machine only.", "Also: http://localhost:4400, nur auf diesem Rechner."),
                Way::Home => words!("So: http://{name}:4400, in the home network only.", "Also: http://{name}:4400, nur im Heimnetz."),
                _ if has_boards => words!("So: https://{name}, with the tiles at https://{tiles}.", "Also: https://{name}, mit den Kacheln unter https://{tiles}."),
                _ => words!("So: https://{name}.", "Also: https://{name}."),
            });
            if let Some(model) = &model {
                self.talk.tell(&words!("The AI: {model}, on this computer.", "Die KI: {model}, auf diesem Rechner."));
            }
            // Behind clicks alone there is nothing to look over once more, and all of it can be changed later.
            let is_clicked = self.talk.is_program && is_new && !matches!(wanted.way, Way::Name | Way::Address);
            if is_clicked || self.talk.is_it(&words!("Is that right?", "Stimmt das?"), true).await? {
                return Ok((wanted, person, model));
            }
        }
    }

    /// Whether it is to have boards. The answer stands in `.env` at once: what comes next asks for it there.
    async fn asks_what(&mut self) -> Done {
        let total = memory().size;
        let usual = usize::from(!self.server.has_boards() || total < TIGHT);
        let answers = [
            words!(
                "Chat and boards: beside the chat everybody has a board, with tiles such as lists, calendars and small apps, and an assistant that builds them. For each person who is at it, Tilee plans about 1.5 GB of memory.",
                "Chat und Boards: Neben dem Chat haben alle ein Board, mit Kacheln wie Listen, Kalendern und kleinen Apps, und einen Assistenten, der sie baut. Für jede Person, die gerade daran ist, plant Tilee etwa 1,5 GB Speicher ein."
            ),
            words!(
                "Just the chat: everybody talks with an AI, in conversations that only they see. It needs little memory, and you can add the boards later.",
                "Nur der Chat: Alle reden mit einer KI, in Unterhaltungen, die nur sie selbst sehen. Er braucht wenig Speicher, und die Boards kannst du später dazunehmen."
            ),
        ];
        let has_boards = self.talk.chooses(&words!("What do you want to set up?", "Was möchtest du einrichten?"), usual, &answers).await? == 0;
        self.server.set([("BOARDS", if has_boards { String::new() } else { "off".to_owned() })])?;
        if has_boards && total < TIGHT {
            self.talk.tell(&words!(
                "This machine has {total} MB of memory. That is enough for one person at a time; with less than 4 GB it can get tight.",
                "Dieser Rechner hat {total} MB Speicher. Das reicht für eine Person auf einmal; unter 4 GB kann es eng werden."
            ));
        }
        Ok(())
    }

    async fn asks_who(&mut self, guess: &str) -> Done<String> {
        loop {
            let asks = words!("Your own user name here, in small letters, such as ann", "Dein eigener Benutzername hier, klein geschrieben, etwa anna");
            let name = self.talk.asks(&asks, guess).await?.to_lowercase();
            if is_handle(&name) {
                return Ok(name);
            }
            self.talk.say(&words!("Only a to z, 0 to 9, - and _, please.", "Bitte nur a bis z, 0 bis 9, - und _."));
        }
    }

    async fn asks_way(&mut self, has_boards: bool) -> Done<Wanted> {
        let address = self.computer.address().await;
        let public = address.filter(|address| is_public(*address));
        let settings = self.server.settings();
        let before = if way(&settings) == Way::Name { settings.get("BOARD_HOST") } else { String::new() };
        // Whoever sits at the machine and clicks is at home with it, unless its address says something else.
        let is_at_home = if self.talk.is_program && public.is_none() {
            true
        } else {
            let answers = [
                words!("At home: a small computer, a NAS, a PC that stays on", "Zu Hause: ein kleiner Rechner, ein NAS, ein PC, der anbleibt"),
                words!("At a provider: a rented server that can be called from the internet", "Bei einem Anbieter: ein gemieteter Server, der aus dem Internet erreichbar ist"),
            ];
            self.talk.chooses(&words!("Where is this machine?", "Wo steht dieser Rechner?"), usize::from(public.is_some()), &answers).await? == 0
        };
        if is_at_home { self.asks_way_at_home(address, &before).await } else { self.asks_way_at_a_provider(public, &before, has_boards).await }
    }

    async fn asks_way_at_home(&mut self, address: Option<Ipv4Addr>, before: &str) -> Done<Wanted> {
        let answers = [
            words!(
                "From everywhere, through Tailscale's tunnel (recommended). Nothing to change on your router, and it works with every internet connection. You need a free account there, the others need nothing. Tailscale passes everything on encrypted and cannot read it.",
                "Von überall, durch den Tunnel von Tailscale (empfohlen). Am Router ist nichts zu ändern, und es geht mit jedem Internetanschluss. Du brauchst dort ein kostenloses Konto, die anderen brauchen nichts. Tailscale leitet alles verschlüsselt weiter und kann es nicht lesen."
            ),
            words!(
                "From everywhere, through your own router. No other company is in between. You open three ports there and need a name that follows your connection, such as MyFRITZ! or DynDNS.",
                "Von überall, durch deinen eigenen Router. Keine andere Firma ist dazwischen. Du gibst dort drei Ports frei und brauchst einen Namen, der deinem Anschluss folgt, etwa von MyFRITZ! oder DynDNS."
            ),
            words!(
                "Only in your home network, to try it out. It is not encrypted, so browsers refuse some things: on the page nobody can sign in to their AI, and there is no microphone and no notifications.",
                "Nur in deinem Heimnetz, zum Ausprobieren. Es ist nicht verschlüsselt, deshalb verweigern Browser manches: Auf der Seite kann niemand die eigene KI anmelden, und es gibt kein Mikrofon und keine Mitteilungen."
            ),
            words!(
                "Only on this machine, to try it out: no account, no router, and everything works, but nobody opens it from another device. You can change that later.",
                "Nur auf diesem Rechner, zum Ausprobieren: ohne Konto und ohne Router, und alles geht, aber von keinem anderen Gerät aus. Du kannst das später ändern."
            ),
        ];
        match self.talk.chooses(&words!("How do people get to your Tilee?", "Wie kommen alle zu deinem Tilee?"), 0, &answers).await? {
            // What the tunnel calls this machine is known once it is signed in, and its compose file asks for a name.
            0 => Ok(Wanted::one_name(Way::Tailscale, "not-yet.invalid".to_owned())),
            1 => {
                let this = address.map(|address| format!(", {address}")).unwrap_or_default();
                self.talk.tell(&words!(
                    "On your router, open the ports 80, 443 and 8443 (TCP) to this machine{this}. On a FRITZ!Box: Internet, Permit Access, Port Sharing. The name is there under Internet, MyFRITZ! Account. If your provider gives you no IPv4 address of your own (DS-Lite, common with cable and fibre), take Tailscale's tunnel instead.",
                    "Gib an deinem Router die Ports 80, 443 und 8443 (TCP) für diesen Rechner frei{this}. An einer FRITZ!Box: Internet, Freigaben, Portfreigaben. Den Namen findest du dort unter Internet, MyFRITZ!-Konto. Gibt dir dein Anbieter keine eigene IPv4-Adresse (DS-Lite, häufig bei Kabel und Glasfaser), dann nimm den Tunnel von Tailscale."
                ));
                let name = self.asks_name(&words!("The name that leads to your connection", "Der Name, der zu deinem Anschluss führt"), before, None).await?;
                Ok(Wanted::one_name(Way::Name, name))
            }
            2 => {
                let known = address.map(|address| address.to_string()).unwrap_or_default();
                // A window's program knows it, and the person seldom does.
                let mut name = if self.talk.is_program { known.clone() } else { String::new() };
                while name.is_empty() {
                    name = self.talk.asks(&words!("This machine's address in your home network", "Die Adresse dieses Rechners in deinem Heimnetz"), &known).await?.to_lowercase();
                    if name != "localhost" && !is_name(&name) && name.parse::<Ipv4Addr>().is_err() {
                        self.talk.say(&words!("That is no address, such as 192.168.1.20.", "Das ist keine Adresse wie 192.168.1.20."));
                        name.clear();
                    }
                }
                Ok(Wanted { way: Way::Home, name, tiles: String::new() })
            }
            _ => Ok(Wanted { way: Way::Home, name: "localhost".to_owned(), tiles: String::new() }),
        }
    }

    async fn asks_way_at_a_provider(&mut self, address: Option<Ipv4Addr>, before: &str, has_boards: bool) -> Done<Wanted> {
        let answers = [
            words!(
                "Yes, such as tilee.example.org, with an entry at my provider that leads to this server",
                "Ja, etwa tilee.example.org, mit einem Eintrag bei meinem Anbieter, der zu diesem Server führt"
            ),
            words!(
                "No: people open it by the server's address, such as https://203.0.113.10. It is encrypted too. Passkeys and sharing with other servers need a name; you can add one later.",
                "Nein: Alle öffnen es über die Adresse des Servers, etwa https://203.0.113.10. Verschlüsselt ist es auch. Passkeys und das Teilen mit anderen Servern brauchen einen Namen; den kannst du später ergänzen."
            ),
        ];
        if self.talk.chooses(&words!("Do you have a name for it?", "Hast du einen Namen dafür?"), 0, &answers).await? == 1 {
            let known = address.map(|address| address.to_string()).unwrap_or_default();
            loop {
                let address = self.talk.asks(&words!("The server's address", "Die Adresse des Servers"), &known).await?;
                if address.parse().is_ok_and(is_public) {
                    return Ok(Wanted::one_name(Way::Address, address));
                }
                self.talk.say(&words!("That is no address on the internet, such as 203.0.113.10.", "Das ist keine Adresse im Internet wie 203.0.113.10."));
            }
        }
        let name = self.asks_name(&words!("The name", "Der Name"), before, address).await?;
        let mut wanted = Wanted::one_name(Way::Name, name);
        if has_boards {
            let second = words!(
                "A second name for the tiles, which keeps them further apart from the board (Enter: the same name with port 8443)",
                "Ein zweiter Name für die Kacheln, der sie weiter vom Board trennt (Enter: derselbe Name mit Port 8443)"
            );
            let tiles = clean_name(&self.talk.asks(&second, "").await?);
            if is_name(&tiles) && tiles != wanted.name {
                wanted.tiles = tiles;
            }
        }
        Ok(wanted)
    }

    /// Asks for a name that leads here: to this address, where that is known. `before` is what it was.
    async fn asks_name(&mut self, asks: &Words, before: &str, here: Option<Ipv4Addr>) -> Done<String> {
        let mut before = before.to_owned();
        loop {
            let name = clean_name(&self.talk.asks(asks, &before).await?);
            if !is_name(&name) {
                self.talk.say(&words!("That is no such name.", "Das ist kein solcher Name."));
                continue;
            }
            let found = addresses_of(&name).await;
            let there = found.iter().map(ToString::to_string).collect::<Vec<_>>().join(" ");
            self.talk.say(&match (here, found.first()) {
                (Some(here), None) => words!(
                    "{name} leads nowhere yet: it needs an entry (A) with {here}. A new entry can take some minutes.",
                    "{name} führt noch nirgendwohin: Es fehlt ein Eintrag (A) mit {here}. Ein neuer Eintrag kann ein paar Minuten brauchen."
                ),
                (None, None) => words!("{name} leads nowhere yet. A new entry can take some minutes.", "{name} führt noch nirgendwohin. Ein neuer Eintrag kann ein paar Minuten brauchen."),
                (Some(here), Some(_)) if !found.contains(&here) => words!("{name} leads to {there}, and this machine is {here}.", "{name} führt zu {there}, und dieser Rechner ist {here}."),
                (_, Some(first)) if !is_public(*first) => words!(
                    "{name} leads to {there}, which nobody can call from the internet. Your provider may not give you an address of your own; Tailscale's tunnel works all the same.",
                    "{name} führt zu {there}. Das ist aus dem Internet nicht erreichbar. Vielleicht gibt dir dein Anbieter keine eigene Adresse; der Tunnel von Tailscale geht trotzdem."
                ),
                _ => return Ok(name),
            });
            if self.talk.is_it(&words!("Take it all the same?", "Trotzdem nehmen?"), false).await? {
                return Ok(name);
            }
            // Enter looks at the same name once more, after a change at the provider say.
            before = name;
        }
    }

    /// Writes the settings of the new way, if Compose takes them and the ports open, and stops the server on the old one. From
    /// then on, one that does not get up goes back to how it was.
    async fn changes_way(&mut self, wanted: &Wanted, person: Option<&str>, is_new: bool) -> Done {
        self.keeps_settings()?;
        self.has_common_settings().await?;
        if let Some(person) = person {
            self.server.set([("ADMINS", person.to_owned())])?;
        }
        self.writes_way(wanted)?;
        if let Err(said) = self.server.compose(&["config", "--quiet"]).says_or_why().await {
            self.talk.shows(&said);
            self.takes_settings_back()?;
            return stop(words!(
                "Docker Compose does not take these settings (see above); one of the compose files you added yourself may not fit this way. Nothing was changed.",
                "Docker Compose nimmt diese Einstellungen nicht an (siehe oben); vielleicht passt eine Compose-Datei, die du selbst ergänzt hast, nicht zu diesem Weg. Nichts wurde geändert."
            ));
        }
        if !self.opens_ports().await {
            self.takes_settings_back()?;
            return stop(words!(
                "Windows lets no other device in now: nobody said yes to that, or another program of this computer uses the same ports. Start again, and choose another way if it stays so. Nothing was changed.",
                "Windows lässt jetzt kein anderes Gerät herein: Niemand hat dem zugestimmt, oder ein anderes Programm dieses Rechners benutzt dieselben Ports. Fang noch einmal an, und wähle einen anderen Weg, wenn es so bleibt. Nichts wurde geändert."
            ));
        }
        if !is_new {
            // Two ways cannot be up at once: the old one goes first.
            self.back = Some(Back::Settings);
            let down = self.talk.log.runs(self.server.compose(&["--env-file", ".env.before", "down"]));
            self.talk.step(&words!("Stopping it for a moment", "Halte es kurz an"), down).await?;
        }
        Ok(())
    }

    /// Has the program that made this small Linux let other devices in at the ports of the way that is set up, and at no others.
    /// Without that, Windows leads only itself here.
    pub async fn opens_ports(&mut self) -> bool {
        if !self.computer.has_own_linux {
            return true;
        }
        let settings = self.server.settings();
        let ports = match way(&settings) {
            Way::Home if !url(&settings).starts_with("http://localhost:") => "4400 4401",
            Way::Name | Way::Address if tiles_url(&settings).ends_with(":8443") => "80 443 8443",
            Way::Name | Way::Address => "80 443",
            _ => "",
        };
        self.has_done(Question::Open { ports: ports.to_owned() }).await.is_ok_and(|answer| answer == "y")
    }

    /// What every way shares. Settings that are there stay, as the operator may have changed them.
    pub async fn has_common_settings(&self) -> Done {
        let (server, settings) = (&self.server, self.server.settings());
        if settings.get("HUB_NETWORK_SUBNET").is_empty() {
            let [a, b, c, _] = free_block(24, ["192.168.240.0/20", "10.213.0.0/16", "172.28.0.0/16"]).await.octets();
            server.set([("HUB_NETWORK_SUBNET", format!("{a}.{b}.{c}.0/24")), ("CADDY_ADDRESS", format!("{a}.{b}.{c}.250"))])?;
        }
        if settings.get("PROVISION_SUBNETS").is_empty() {
            let range = free_block(16, ["10.84.0.0/16", "10.128.0.0/9", "172.24.0.0/13"]).await;
            server.set([("PROVISION_SUBNETS", format!("{range}/16"))])?;
        }
        if server.has_boards() && settings.get("PROVISIONER_SOCKET").is_empty() {
            // All but a gigabyte for the server itself and the system; at least one workspace.
            let budget = memory().size.saturating_sub(1024).max(1536);
            server.set([
                ("PROVISIONER_SOCKET", "/run/board-provision/hub.sock".to_owned()),
                ("PROVISION_SLEEP", "on".to_owned()),
                ("PROVISION_REMOVE", "on".to_owned()),
                ("PROVISION_MEMORY_BUDGET", format!("{budget}m")),
            ])?;
        }
        Ok(())
    }

    fn writes_way(&self, wanted: &Wanted) -> Done {
        let Wanted { way, name, tiles } = wanted;
        let files = match way {
            Way::Tailscale => &["compose.tailscale.yaml"][..],
            Way::Name if tiles.ends_with(":8443") => &["compose.proxy.yaml", "compose.one-name.yaml"],
            Way::Name => &["compose.proxy.yaml"],
            Way::Address => &["compose.proxy.yaml", "compose.one-name.yaml", "compose.address.yaml"],
            // Windows leads to its Linux over IPv6.
            Way::Home | Way::Untold if self.computer.has_own_linux && !wanted.is_this_machine_alone() => &["compose.ipv6.yaml"],
            Way::Home | Way::Untold => &[],
        };
        let at_home = |value: String| if *way == Way::Home { value } else { String::new() };
        let outside = |value: &str| if *way == Way::Home { String::new() } else { value.to_owned() };
        self.server.set([
            ("COMPOSE_FILE", self.server.compose_files(files)),
            ("BOARD_HOST", outside(name)),
            ("WIDGET_HOST", outside(tiles)),
            ("BIND_ADDRESS", at_home(if wanted.is_this_machine_alone() { "127.0.0.1" } else { "0.0.0.0" }.to_owned())),
            ("PUBLIC_ORIGIN", at_home(format!("http://{name}:4400"))),
            ("WIDGET_ORIGIN", at_home(format!("http://{name}:4401"))),
        ])?;
        // With one of these switched on the hub would not start.
        Ok(self.server.set(cannot(&self.server.settings()).iter().map(|name| (&**name, String::new())))?)
    }

    async fn says_where_it_is_now(&mut self, before: &str) -> Done {
        let now = url(&self.server.settings());
        self.talk.tell(&words!(
            "People find it at {now} from now on (before: {before}). Links from before lead nowhere, and people sign in once more there. If a computer is the AI here, connect it anew.",
            "Ab jetzt ist es unter {now} zu finden (vorher: {before}). Ältere Links führen ins Leere, und alle melden sich dort einmal neu an. Ist ein Rechner hier die KI, dann verbinde ihn neu."
        ));
        self.makes_own_account_if_missing().await?;
        self.says_when_the_way_ends().await;
        Ok(())
    }

    /// The person's own way in, and what is left to do.
    async fn welcomes(&mut self, wanted: &Wanted, person: &str, model: Option<&str>, gets_in: bool) -> Done {
        let has_own_ai = match model {
            Some(model) => self.connects_computer(model).await.is_ok(),
            None => false,
        };
        // Data of an earlier Tilee on this machine is taken over, with its accounts.
        if self.server.people().await.is_some_and(|people| people.iter().any(|one| one.handle == person)) {
            let url = url(&self.server.settings());
            self.talk
                .tell(&words!("Tilee runs, with the accounts that were on this machine before: {url}", "Tilee läuft, mit den Konten, die es auf diesem Rechner schon gab: {url}"));
            return Ok(());
        }
        self.stage("account");
        let invites = words!("Invite somebody", "Jemanden einladen");
        let Ok(said) = self.talk.log.hears(self.server.admin(&["invite", "--handle", person])).await else {
            let invite = self.talk.finds(&format!("invite {person}"), &invites);
            return stop(words!("Your invitation could not be made; try it with {invite}.", "Deine Einladung ließ sich nicht machen; versuche es mit {invite}."; invite));
        };
        self.talk.tell(&own_way_in(wanted, gets_in, self.talk.is_program));
        self.talk.shows_link(&last_line(&said)).await;
        self.talk.tell(&match (self.server.has_boards(), has_own_ai) {
            (false, true) => words!("This computer's AI answers everybody in the chat, as soon as its model is here.", "Die KI dieses Rechners antwortet im Chat allen, sobald ihr Modell da ist."),
            (false, false) => words!(
                "The chat still needs an AI that answers: choose it on the page, in Settings, Server AI. That can be a computer with a good graphics card, without any key, or a paid model of a provider such as OpenRouter.",
                "Der Chat braucht noch eine KI, die antwortet: Wähle sie auf der Seite, in den Einstellungen unter Server AI. Das kann ein Rechner mit einer guten Grafikkarte sein, ganz ohne Schlüssel, oder ein bezahltes Modell eines Anbieters wie OpenRouter."
            ),
            (true, true) => words!(
                "Nobody has to connect an AI there: this computer's own answers everybody, as soon as its model is here. Whoever wants another one connects it in Settings, Your AI.",
                "Dort muss niemand eine KI verbinden: Die eigene dieses Rechners antwortet allen, sobald ihr Modell da ist. Wer eine andere will, verbindet sie in den Einstellungen unter Deine KI."
            ),
            (true, false) => words!(
                "The page then asks which AI you use. With a subscription for Claude or ChatGPT, choose it there: the page installs its program for you alone and signs you in. OpenCode takes a key of many providers, such as OpenRouter. And a computer with a good graphics card can be everybody's AI, without any key: on the page, Settings, Server AI.",
                "Die Seite fragt dich dann, welche KI du nutzt. Hast du ein Abo für Claude oder ChatGPT, dann wähle es dort: Die Seite installiert das Programm dafür nur für dich und meldet dich an. OpenCode nimmt Schlüssel vieler Anbieter, etwa von OpenRouter. Und ein Rechner mit einer guten Grafikkarte kann die KI für alle sein, ganz ohne Schlüssel: auf der Seite, in den Einstellungen unter Server AI."
            ),
        });
        let invite = self.talk.finds("invite", &invites);
        self.talk.tell(&words!(
            "You invite your family with {invite}, or on the page in Settings, Accounts. Leave this machine on: after a restart Tilee starts by itself.",
            "Deine Familie lädst du mit {invite} ein oder auf der Seite, in den Einstellungen unter Konten. Lass diesen Rechner an: Nach einem Neustart startet Tilee von selbst."; invite
        ));
        if self.computer.is_within().await {
            self.talk.tell(&words!(
                "Let this computer not go to sleep, or nobody gets in meanwhile.",
                "Lass diesen Computer nicht in den Ruhezustand gehen, sonst kommt solange niemand herein."
            ));
            if !self.computer.starts_docker {
                self.talk.tell(&words!(
                    "And in Docker Desktop, Settings, General, switch on \"Start Docker Desktop when you sign in to your computer\".",
                    "Und schalte in Docker Desktop unter Settings, General „Start Docker Desktop when you sign in to your computer“ ein."
                ));
            }
        }
        self.says_when_the_way_ends().await;
        Ok(())
    }
}

/// What the person does with the link to their own account.
fn own_way_in(wanted: &Wanted, gets_in: bool, is_program: bool) -> Words {
    if !gets_in {
        return words!(
            "Keep this link: it is your own way in, and opens as soon as that address works.",
            "Heb diesen Link auf: Er ist dein eigener Zugang und geht auf, sobald die Adresse funktioniert."
        );
    }
    let (is_at_home, is_here) = (wanted.way == Way::Home, wanted.is_this_machine_alone());
    if is_program {
        let where_ = match (is_at_home, is_here) {
            (_, true) => words!(", once other devices get here too", ", sobald auch andere Geräte hierher kommen"),
            (true, false) => words!(" in your home network", " in deinem Heimnetz"),
            _ => Words::same(""),
        };
        return words!(
            "Tilee runs. This link is your own way in: open it, and choose a password. The picture is the same link, for the camera of a phone{where_}.",
            "Tilee läuft. Dieser Link ist dein eigener Zugang: Öffne ihn und wähle ein Passwort. Das Bild ist derselbe Link, für die Kamera eines Handys{where_}."; where_
        );
    }
    if is_at_home {
        let on = if is_here { words!("on this machine", "auf diesem Rechner") } else { words!("on a device in your home network", "auf einem Gerät in deinem Heimnetz") };
        return words!(
            "Tilee runs. This link is your own way in: open it {on} and choose a password.",
            "Tilee läuft. Dieser Link ist dein eigener Zugang: Öffne ihn {on} und wähle ein Passwort."; on
        );
    }
    words!(
        "Tilee runs. This link is your own way in: open it on your phone with Wi-Fi switched off, which shows that it works from outside too, and choose a password.",
        "Tilee läuft. Dieser Link ist dein eigener Zugang: Öffne ihn auf dem Handy mit ausgeschaltetem WLAN, dann siehst du auch, dass es von außen geht, und wähle ein Passwort."
    )
}

/// What a person is called on their own computer is a good guess.
fn handle_from(name: &str) -> String {
    let letters: String = name.to_lowercase().chars().filter(|c| matches!(c, 'a'..='z' | '0'..='9' | '-' | '_')).collect();
    letters.trim_start_matches(['-', '_']).chars().take(40).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_user_name_is_guessed_from_what_somebody_is_called() {
        assert_eq!(handle_from("Ann Example"), "annexample");
        assert_eq!(handle_from("_Änn-1"), "nn-1");
        assert_eq!(handle_from("日本"), "");
    }
}

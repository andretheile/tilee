//! Setting a Tilee up with a few questions, and changing later how people get to it.

use std::fs::{File, OpenOptions};
use std::io::{self, Write as _};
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
use crate::way::{cannot, clean_name, is_name, part, tiles_url, url, way};

/// Below so many MB of memory it can get tight with boards.
const TIGHT: u64 = 3500;

/// The optional compose files of every way to the server. What the operator added beside them stays.
const OF_WAYS: [&str; 8] = ["proxy", "one-name", "address", "own-authority", "ipv6", "tailscale", "traefik", "traefik.acme"];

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
            Way::Name | Way::Address | Way::HomeEncrypted if self.tiles.ends_with(":8443") => &[80, 443, 8443],
            Way::Name | Way::Address | Way::HomeEncrypted => &[80, 443],
            Way::Home => &[4400, 4401],
            Way::Tailscale | Way::Untold => &[],
        }
    }
}

impl Server {
    /// The setting that names the compose files: these of a way in place of those of another.
    pub fn compose_files(&self, of_way: &[&str]) -> String {
        let now = self.settings().get("COMPOSE_FILE");
        let is_added = |file: &&str| !file.is_empty() && *file != "compose.yaml" && !part(file).is_some_and(|part| OF_WAYS.contains(&part));
        let added = now.split(':').filter(is_added).map(str::to_owned);
        ["compose.yaml".to_owned()].into_iter().chain(of_way.iter().map(|part| self.compose_file(part))).chain(added).collect::<Vec<_>>().join(":")
    }

    /// Where the optional compose file of this part is in the folder, which may be of a release from before 0.7.2.
    pub fn compose_file(&self, part: &str) -> String {
        let before = format!("compose.{part}.yaml");
        if self.folder.join(&before).exists() { before } else { format!("compose/{part}.yaml") }
    }
}

impl Keeper {
    pub async fn sets_up(&mut self) -> Done {
        // A server that somebody set up from a checkout is theirs to run from there.
        if let Some(hub) = self.server.container(&self.server.hub).await.filter(|hub| *hub.from != *self.server.folder) {
            let from = hub.from;
            return stop(words!(
                "A Tilee that this program didn’t set up is already running on this computer, from {from}. Nothing was changed.",
                "Auf diesem Rechner läuft schon ein Tilee, das dieses Programm nicht eingerichtet hat: {from}. Es wurde nichts geändert."
            ));
        }
        let is_new = !self.server.is_set_up();
        if is_new {
            self.talk.tell(&words!(
                "This sets up your own Tilee on this computer. You answer a few questions, then everything is downloaded and started. Everything stays inside Docker, and you can start over at any time.",
                "Hier richtest du dein eigenes Tilee auf diesem Rechner ein. Du beantwortest ein paar Fragen, dann wird alles geholt und gestartet. Alles bleibt in Docker, und du kannst jederzeit neu anfangen."
            ));
            self.places_files().await?;
        }
        self.alone()?;
        if !self.server.env_file().exists() {
            let mut file = OpenOptions::new().write(true).create_new(true).mode(0o600).open(self.server.env_file())?;
            writeln!(file, "# Written by the ready server (docs/running-a-server.md, \"The ready server\"). Every setting is in \"The hub's settings\" there.")?;
        }
        let before = url(&self.server.settings());
        let (wanted, person, model) = self.asks_everything(is_new).await?;
        let taken = if is_new || wanted.way != Way::Home { self.computer.ports_taken(&self.server, wanted.ports()).await.join(" ") } else { String::new() };
        if !taken.is_empty() {
            return stop(words!(
                "Another program on this computer uses port {taken}, which Tilee needs for this. Stop that program, or start again and choose another way. If this server already has a web server in front, see docs/running-a-server.md, \"Behind an existing Traefik\".",
                "Ein anderes Programm auf diesem Rechner benutzt Port {taken}, den Tilee dafür braucht. Beende es, oder fang noch einmal an und wähle einen anderen Weg. Hat dieser Server schon einen Webserver davor, hilft docs/running-a-server.md, „Behind an existing Traefik“."
            ));
        }
        self.changes_way(&wanted, person.as_deref(), is_new).await?;
        let wanted = if wanted.way == Way::Tailscale { self.opens_the_tunnel().await? } else { wanted };
        if wanted.way == Way::Tailscale {
            self.writes_way(&wanted)?;
        }
        self.stage("start");
        self.talk.tell(&words!("You are done. The rest takes a few minutes by itself.", "Dein Teil ist fertig. Der Rest läuft von selbst und dauert ein paar Minuten."));
        self.talk.gap();
        if is_new {
            self.talk.step(&words!("Downloading Tilee and checking its signature", "Hole Tilee und prüfe die Signatur"), self.fetches_images(&self.server.folder)).await?;
        }
        let up = self.talk.log.runs(self.server.script("up", &["--no-build"]));
        self.talk.step(&words!("Starting Tilee", "Starte Tilee"), up).await?;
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
                Way::Tailscale => words!("People get to it from everywhere, through Tailscale.", "Alle kommen von überall hierher, durch Tailscale."),
                _ if wanted.is_this_machine_alone() => {
                    words!("Tilee opens at http://localhost:4400, on this computer only.", "Tilee geht unter http://localhost:4400 auf, nur auf diesem Rechner.")
                }
                Way::Home => words!("Tilee opens at http://{name}:4400, in your home network only.", "Tilee geht unter http://{name}:4400 auf, nur in deinem Heimnetz."),
                Way::HomeEncrypted => words!("Tilee opens at http://{name}, in your home network only.", "Tilee geht unter http://{name} auf, nur in deinem Heimnetz."),
                _ if has_boards => {
                    words!("Tilee opens at https://{name}, with the tiles at https://{tiles}.", "Tilee geht unter https://{name} auf, mit den Tiles unter https://{tiles}.")
                }
                _ => words!("Tilee opens at https://{name}.", "Tilee geht unter https://{name} auf."),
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
                "Chat and boards: everybody also gets a board with tiles and an assistant that builds them. Tilee plans about 1.5 GB of memory for each person who uses it at the same time.",
                "Chat und Boards: Alle bekommen auch ein Board mit Tiles und einen Assistenten, der sie baut. Tilee plant etwa 1,5 GB Speicher für jede Person ein, die es gleichzeitig benutzt."
            ),
            words!(
                "Just the chat: everybody writes with an AI, in conversations that only they see. It needs little memory.",
                "Nur der Chat: Alle schreiben mit einer KI, und jeder sieht nur die eigenen Unterhaltungen. Das braucht wenig Speicher."
            ),
        ];
        let has_boards = self.talk.chooses(&words!("What do you want to set up?", "Was möchtest du einrichten?"), usual, &answers).await? == 0;
        self.server.set([("BOARDS", if has_boards { String::new() } else { "off".to_owned() })])?;
        if has_boards && total < TIGHT {
            self.talk.tell(&words!(
                "This computer has {total} MB of memory. That is enough for one person at a time. With less than 4 GB it can get tight.",
                "Dieser Rechner hat {total} MB Speicher. Das reicht für eine Person auf einmal. Unter 4 GB kann es eng werden."
            ));
        }
        Ok(())
    }

    async fn asks_who(&mut self, guess: &str) -> Done<String> {
        loop {
            let asks = words!("Your username here, in small letters, such as ann", "Dein Benutzername hier, klein geschrieben, etwa anna");
            let name = self.talk.asks(&asks, guess).await?.to_lowercase();
            if is_handle(&name) {
                return Ok(name);
            }
            self.talk.say(&words!("Use only a to z, 0 to 9, - and _.", "Nur a bis z, 0 bis 9, - und _ gehen."));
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
                words!("At home: a small computer, a NAS or a PC that stays on", "Zu Hause: ein kleiner Rechner, ein NAS oder ein PC, der anbleibt"),
                words!("At a provider: a rented server with its own address on the internet", "Bei einem Anbieter: ein gemieteter Server mit eigener Adresse im Internet"),
            ];
            self.talk.chooses(&words!("Where is this computer?", "Wo steht dieser Rechner?"), usize::from(public.is_some()), &answers).await? == 0
        };
        if is_at_home { self.asks_way_at_home(address, &before).await } else { self.asks_way_at_a_provider(public, &before, has_boards).await }
    }

    async fn asks_way_at_home(&mut self, address: Option<Ipv4Addr>, before: &str) -> Done<Wanted> {
        let answers = [
            words!(
                "From everywhere, through Tailscale's tunnel (recommended). You need a free account there, the others need nothing. What goes through is encrypted, and Tailscale can't read it.",
                "Von überall, durch den Tunnel von Tailscale (empfohlen). Du brauchst dort ein kostenloses Konto, die anderen brauchen nichts. Alles geht verschlüsselt hindurch, Tailscale kann es nicht lesen."
            ),
            words!(
                "From everywhere, through your own router. No other company is in between. You open three ports there and need a name for your connection, such as one from MyFRITZ! or DynDNS.",
                "Von überall, durch deinen eigenen Router. Keine andere Firma ist dazwischen. Du gibst dort drei Ports frei und brauchst einen Namen für deinen Anschluss, etwa von MyFRITZ! oder DynDNS."
            ),
            words!(
                "Only in your home network, encrypted. This also works without internet. Each device needs Tilee's certificate once, and a page shows how to install it.",
                "Nur in deinem Heimnetz, verschlüsselt. Das geht auch ohne Internet. Jedes Gerät braucht einmal das Zertifikat von Tilee, und eine Seite zeigt, wie man es installiert."
            ),
            words!(
                "Only in your home network, not encrypted, to try it out. Browsers then refuse some things: signing in to your own AI on the page, the microphone and notifications.",
                "Nur in deinem Heimnetz, unverschlüsselt, zum Ausprobieren. Browser sperren dann manches: die Anmeldung bei der eigenen KI auf der Seite, das Mikrofon und Mitteilungen."
            ),
            words!(
                "Only on this computer, to try it out. You need no account and no router, and everything works. Nobody can open it from another device.",
                "Nur auf diesem Rechner, zum Ausprobieren. Du brauchst kein Konto und keinen Router, und alles funktioniert. Von anderen Geräten kann es niemand öffnen."
            ),
        ];
        match self.talk.chooses(&words!("How do people get to your Tilee?", "Wie kommen alle zu deinem Tilee?"), 0, &answers).await? {
            // What the tunnel calls this machine is known once it is signed in, and its compose file asks for a name.
            0 => Ok(Wanted::one_name(Way::Tailscale, "not-yet.invalid".to_owned())),
            1 => {
                let this = address.map(|address| format!(", {address}")).unwrap_or_default();
                self.talk.tell(&words!(
                    "On your router, open the ports 80, 443 and 8443 (TCP) to this computer{this}. On a FRITZ!Box you find that under Internet, Permit Access, Port Sharing. The name is under Internet, MyFRITZ! Account. Some cable and fibre providers give you no IPv4 address of your own (DS-Lite). Then choose Tailscale's tunnel instead.",
                    "Gib an deinem Router die Ports 80, 443 und 8443 (TCP) für diesen Rechner frei{this}. An einer FRITZ!Box geht das unter Internet, Freigaben, Portfreigaben. Den Namen findest du unter Internet, MyFRITZ!-Konto. Manche Kabel- und Glasfaseranbieter geben dir keine eigene IPv4-Adresse (DS-Lite). Nimm dann den Tunnel von Tailscale."
                ));
                let name = self.asks_name(&words!("The name of your connection", "Der Name deines Anschlusses"), before, None).await?;
                Ok(Wanted::one_name(Way::Name, name))
            }
            way @ (2 | 3) => {
                // Its own authority signs for no address on the internet.
                let fits = |address: &Ipv4Addr| way == 3 || address.is_private();
                let known = address.filter(fits).map(|address| address.to_string()).unwrap_or_default();
                // A window's program knows it, and the person seldom does.
                let mut name = if self.talk.is_program { self.asks_name_at_home(&known).await? } else { String::new() };
                while name.is_empty() {
                    name = self.talk.asks(&words!("This computer's address in your home network", "Die Adresse dieses Rechners in deinem Heimnetz"), &known).await?.to_lowercase();
                    let is_address = name.parse().is_ok_and(|address| fits(&address));
                    if !is_address && !is_name(&name) && !(way == 3 && name == "localhost") {
                        self.talk.say(&words!("This isn't an address. It looks like 192.168.1.20.", "Das ist keine Adresse. Sie sieht aus wie 192.168.1.20."));
                        name.clear();
                    }
                }
                Ok(if way == 2 { Wanted::one_name(Way::HomeEncrypted, name) } else { Wanted { way: Way::Home, name, tiles: String::new() } })
            }
            _ => Ok(Wanted { way: Way::Home, name: "localhost".to_owned(), tiles: String::new() }),
        }
    }

    /// Which of the two it is to be, where the router has a name for this computer. `known` is its address.
    async fn asks_name_at_home(&mut self, known: &str) -> Done<String> {
        let Some(name) = self.computer.name.clone().filter(|_| !known.is_empty()) else { return Ok(known.to_owned()) };
        let answers = [
            words!("{name} (recommended). Your router knows this name, and it stays the same.", "{name} (empfohlen). Dein Router kennt diesen Namen, und er bleibt gleich."),
            words!(
                "{known}. It works on every device, but your router may give this computer another address one day.",
                "{known}. Das geht auf jedem Gerät, aber dein Router kann diesem Rechner irgendwann eine andere Adresse geben."
            ),
        ];
        let asks = words!("Where should Tilee open in your home network?", "Unter welcher Adresse soll Tilee in deinem Heimnetz aufgehen?");
        Ok(if self.talk.chooses(&asks, 0, &answers).await? == 0 { name } else { known.to_owned() })
    }

    /// The router gave this computer another address at home, so nobody gets in at the one from before.
    pub async fn takes_new_address(&mut self) -> Done {
        let settings = self.server.settings();
        let before = url(&settings);
        let way = way(&settings);
        if !matches!(way, Way::Home | Way::HomeEncrypted) || !before.split(['/', ':']).any(|part| part.parse::<Ipv4Addr>().is_ok()) {
            return stop(words!(
                "Tilee doesn't open at an address of your home network. Nothing was changed.",
                "Tilee geht nicht unter einer Adresse deines Heimnetzes auf. Es wurde nichts geändert."
            ));
        }
        let Some(address) = self.computer.address().await else {
            return stop(words!(
                "This computer's address can't be seen from here. Start the command again with setup at its end, choose that Tilee stays in your home network, and enter the address.",
                "Die Adresse dieses Rechners ist von hier aus nicht zu sehen. Starte den Befehl noch einmal mit setup am Ende, wähle wieder das Heimnetz und gib die Adresse ein."
            ));
        };
        self.alone()?;
        let name = address.to_string();
        let wanted = if way == Way::HomeEncrypted { Wanted::one_name(way, name) } else { Wanted { way, name, tiles: String::new() } };
        self.changes_way(&wanted, None, false).await?;
        let up = self.talk.log.runs(self.server.script("up", &["--no-build"]));
        self.talk.step(&words!("Starting Tilee", "Starte Tilee"), up).await?;
        self.forgets_settings()?;
        let gets_in = says_whether(&self.server, &self.talk, Duration::from_secs(60)).await;
        self.says_where_it_is_now(&before).await?;
        if gets_in { Ok(()) } else { Err(Ended::Quietly) }
    }

    async fn asks_way_at_a_provider(&mut self, address: Option<Ipv4Addr>, before: &str, has_boards: bool) -> Done<Wanted> {
        let answers = [
            words!(
                "Yes, such as tilee.example.org, with an entry at my provider that leads to this server",
                "Ja, etwa tilee.example.org, und mein Anbieter leitet ihn zu diesem Server"
            ),
            words!(
                "No: people open it at the server's address, such as https://203.0.113.10. It is encrypted too. Passkeys and sharing with other servers need a name, which you can add later.",
                "Nein: Alle öffnen es über die Adresse des Servers, etwa https://203.0.113.10. Auch das ist verschlüsselt. Passkeys und das Teilen mit anderen Servern brauchen einen Namen, den du später ergänzen kannst."
            ),
        ];
        if self.talk.chooses(&words!("Do you have a name for this server?", "Hast du einen Namen für diesen Server?"), 0, &answers).await? == 1 {
            let known = address.map(|address| address.to_string()).unwrap_or_default();
            loop {
                let address = self.talk.asks(&words!("The server's address", "Die Adresse des Servers"), &known).await?;
                if address.parse().is_ok_and(is_public) {
                    return Ok(Wanted::one_name(Way::Address, address));
                }
                self.talk.say(&words!("This isn't an address on the internet. It looks like 203.0.113.10.", "Das ist keine Adresse im Internet. Sie sieht aus wie 203.0.113.10."));
            }
        }
        let name = self.asks_name(&words!("The name", "Der Name"), before, address).await?;
        let mut wanted = Wanted::one_name(Way::Name, name);
        if has_boards {
            let second = words!(
                "A second name for the tiles, which separates them better from the board (Enter: the same name with port 8443)",
                "Ein zweiter Name für die Tiles, der sie besser vom Board trennt (Enter: derselbe Name mit Port 8443)"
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
                self.talk.say(&words!("This isn't a name. It looks like tilee.example.org.", "Das ist kein Name. Er sieht aus wie tilee.example.org."));
                continue;
            }
            let found = addresses_of(&name).await;
            let there = found.iter().map(ToString::to_string).collect::<Vec<_>>().join(" ");
            self.talk.say(&match (here, found.first()) {
                (Some(here), None) => words!(
                    "{name} doesn't lead anywhere yet. It needs an entry (A) with {here}. A new entry can take some minutes.",
                    "{name} führt noch nirgendwohin. Es fehlt ein Eintrag (A) mit {here}. Ein neuer Eintrag kann ein paar Minuten brauchen."
                ),
                (None, None) => words!("{name} doesn't lead anywhere yet. A new entry can take some minutes.", "{name} führt noch nirgendwohin. Ein neuer Eintrag kann ein paar Minuten brauchen."),
                (Some(here), Some(_)) if !found.contains(&here) => words!("{name} leads to {there}, but this computer is {here}.", "{name} führt zu {there}, aber dieser Rechner ist {here}."),
                (_, Some(first)) if !is_public(*first) => words!(
                    "{name} leads to {there}, which can't be reached from the internet. Maybe your provider doesn't give you an address of your own. Tailscale's tunnel still works then.",
                    "{name} führt zu {there}. Das ist aus dem Internet nicht erreichbar. Vielleicht gibt dir dein Anbieter keine eigene Adresse. Der Tunnel von Tailscale geht dann trotzdem."
                ),
                _ => return Ok(name),
            });
            if self.talk.is_it(&words!("Use it anyway?", "Trotzdem nehmen?"), false).await? {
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
                "Docker Compose refuses these settings (see above). Maybe a compose file that you added doesn't fit this way. Nothing was changed.",
                "Docker Compose nimmt diese Einstellungen nicht an (siehe oben). Vielleicht passt eine Compose-Datei, die du ergänzt hast, nicht zu diesem Weg. Es wurde nichts geändert."
            ));
        }
        if !self.opens_ports().await {
            self.takes_settings_back()?;
            return stop(words!(
                "Windows doesn't let other devices in. Either the request was declined, or another program uses the same ports. Start again, or choose another way. Nothing was changed.",
                "Windows lässt keine anderen Geräte herein. Entweder wurde die Frage danach abgelehnt, oder ein anderes Programm benutzt dieselben Ports. Fang noch einmal an, oder wähle einen anderen Weg. Es wurde nichts geändert."
            ));
        }
        if !is_new {
            // Two ways cannot be up at once: the old one goes first.
            self.back = Some(Back::Settings);
            let down = self.talk.log.runs(self.server.compose(&["--env-file", ".env.before", "down"]));
            self.talk.step(&words!("Stopping Tilee for a moment", "Halte Tilee kurz an"), down).await?;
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
            Way::Name | Way::Address | Way::HomeEncrypted if tiles_url(&settings).ends_with(":8443") => "80 443 8443",
            Way::Name | Way::Address | Way::HomeEncrypted => "80 443",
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
            Way::Tailscale => &["tailscale"][..],
            Way::Name if tiles.ends_with(":8443") => &["proxy", "one-name"],
            Way::Name => &["proxy"],
            Way::Address => &["proxy", "one-name", "address"],
            Way::HomeEncrypted => &["proxy", "one-name", "own-authority"],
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
            ("BIND_ADDRESS_IPV6", String::new()),
        ])?;
        self.listens_over_ipv6()?;
        // With one of these switched on the hub would not start.
        Ok(self.server.set(cannot(&self.server.settings()).iter().map(|name| (&**name, String::new())))?)
    }

    /// Without a proxy, Tilee in a small Linux listens over IPv6 as well: Windows leads other devices there that way, and a
    /// browser tries `localhost` that way first. What leads into that Linux takes such a call whether or not somebody listens, so
    /// the browser would not go on to IPv4. A Tilee for this computer alone stays for it alone.
    pub fn listens_over_ipv6(&self) -> io::Result<()> {
        let settings = self.server.settings();
        if !self.computer.has_own_linux || way(&settings) != Way::Home {
            return Ok(());
        }
        let address = if url(&settings).starts_with("http://localhost:") { "::1" } else { "" };
        self.server.set([("COMPOSE_FILE", self.server.compose_files(&["ipv6"])), ("BIND_ADDRESS_IPV6", address.to_owned())])
    }

    async fn says_where_it_is_now(&mut self, before: &str) -> Done {
        let now = url(&self.server.settings());
        self.talk.tell(&words!(
            "Tilee is now at {now} (before: {before}). Old links no longer work, and everybody signs in there once more. If a computer is the AI here, connect it again.",
            "Tilee ist jetzt unter {now} (vorher: {before}). Alte Links gehen nicht mehr, und alle melden sich dort einmal neu an. Ist ein Rechner hier die KI, dann verbinde ihn neu."
        ));
        if way(&self.server.settings()) == Way::HomeEncrypted {
            self.talk.tell(&of_the_certificate());
        }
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
            self.talk.tell(&words!(
                "Tilee runs at {url}, with the accounts that were already on this computer.",
                "Tilee läuft unter {url}, mit den Konten, die es auf diesem Rechner schon gab."
            ));
            return Ok(());
        }
        self.stage("account");
        let invites = words!("Invite somebody", "Jemanden einladen");
        let Ok(said) = self.talk.log.hears(self.server.admin(&["invite", "--handle", person])).await else {
            let invite = self.talk.finds(&format!("invite {person}"), &invites);
            return stop(words!("Your invitation couldn't be made. Try it with {invite}.", "Deine Einladung ließ sich nicht erstellen. Versuche es mit {invite}."; invite));
        };
        self.talk.tell(&own_way_in(wanted, gets_in, self.talk.is_program));
        if wanted.way == Way::HomeEncrypted {
            self.talk.tell(&of_the_certificate());
        }
        self.talk.shows_link(&last_line(&said)).await;
        self.talk.tell(&match (self.server.has_boards(), has_own_ai) {
            (false, true) => words!("This computer's AI answers in the chat as soon as its model is downloaded.", "Die KI dieses Rechners antwortet im Chat, sobald ihr Modell geladen ist."),
            (false, false) => words!(
                "The chat still needs an AI. Choose it on the page, in Settings, Server AI. That can be a computer with a good graphics card, without any key. Or it is a paid model of a provider such as OpenRouter.",
                "Der Chat braucht noch eine KI. Wähle sie auf der Seite, in den Einstellungen unter Server AI. Das kann ein Rechner mit einer guten Grafikkarte sein, ganz ohne Schlüssel. Oder du nimmst ein bezahltes Modell eines Anbieters wie OpenRouter."
            ),
            (true, true) => words!(
                "This computer's AI answers everybody as soon as its model is downloaded. Nobody has to connect an AI. If someone wants another one, they connect it in Settings, Your AI.",
                "Die KI dieses Rechners antwortet allen, sobald ihr Modell geladen ist. Niemand muss eine KI verbinden. Wer eine andere will, verbindet sie in den Einstellungen unter Deine KI."
            ),
            (true, false) => words!(
                "The page then asks which AI you use. If you have a subscription for Claude or ChatGPT, choose it there and sign in. OpenCode takes a key of many providers, such as OpenRouter. A computer with a good graphics card can also be the AI for everybody, without any key. You set that up on the page, in Settings, Server AI.",
                "Die Seite fragt dich dann, welche KI du nutzt. Hast du ein Abo für Claude oder ChatGPT, dann wähle es dort und melde dich an. OpenCode nimmt Schlüssel vieler Anbieter, etwa von OpenRouter. Auch ein Rechner mit einer guten Grafikkarte kann die KI für alle sein, ganz ohne Schlüssel. Das richtest du auf der Seite ein, in den Einstellungen unter Server AI."
            ),
        });
        let invite = self.talk.finds("invite", &invites);
        self.talk.tell(&words!(
            "You invite others with {invite}, or on the page in Settings, Accounts. Leave this computer on. After a restart Tilee starts by itself.",
            "Andere lädst du mit {invite} ein, oder auf der Seite in den Einstellungen unter Konten. Lass diesen Rechner an. Nach einem Neustart startet Tilee von selbst."; invite
        ));
        if self.computer.is_within().await {
            self.talk.tell(&words!(
                "Turn off sleep mode on this computer. While it sleeps, nobody can open Tilee.",
                "Schalte den Ruhezustand dieses Rechners aus. Solange er schläft, kann niemand Tilee öffnen."
            ));
            if !self.computer.starts_docker {
                self.talk.tell(&words!(
                    "In Docker Desktop, open Settings, General and switch on \"Start Docker Desktop when you sign in to your computer\".",
                    "Öffne in Docker Desktop Settings, General und schalte „Start Docker Desktop when you sign in to your computer“ ein."
                ));
            }
        }
        self.says_when_the_way_ends().await;
        Ok(())
    }
}

/// What every device at home meets first.
fn of_the_certificate() -> Words {
    words!(
        "On a new device, a page opens first that shows how to install Tilee's certificate. Then Tilee opens by itself.",
        "Auf einem neuen Gerät geht zuerst eine Seite auf, die zeigt, wie man das Zertifikat von Tilee installiert. Danach geht Tilee von selbst auf."
    )
}

/// What the person does with the link to their own account.
fn own_way_in(wanted: &Wanted, gets_in: bool, is_program: bool) -> Words {
    if !gets_in {
        return words!(
            "Keep this link, it makes your account. It works as soon as that address does.",
            "Heb diesen Link auf, mit ihm legst du dein Konto an. Er geht, sobald die Adresse funktioniert."
        );
    }
    let (is_at_home, is_here) = (matches!(wanted.way, Way::Home | Way::HomeEncrypted), wanted.is_this_machine_alone());
    if is_program {
        let where_ = match (is_at_home, is_here) {
            (_, true) => words!(", once other devices get here too", ", sobald auch andere Geräte hierher kommen"),
            (true, false) => words!(" in your home network", " in deinem Heimnetz"),
            _ => Words::same(""),
        };
        return words!(
            "Tilee runs. This link makes your account: open it and choose a password. The picture is the same link, for the camera of a phone{where_}.",
            "Tilee läuft. Mit diesem Link legst du dein Konto an: Öffne ihn und wähle ein Passwort. Das Bild ist derselbe Link, für die Kamera eines Handys{where_}."; where_
        );
    }
    if is_at_home {
        let on = if is_here { words!("on this computer", "auf diesem Rechner") } else { words!("on a device in your home network", "auf einem Gerät in deinem Heimnetz") };
        return words!(
            "Tilee runs. This link makes your account: open it {on} and choose a password.",
            "Tilee läuft. Mit diesem Link legst du dein Konto an: Öffne ihn {on} und wähle ein Passwort."; on
        );
    }
    words!(
        "Tilee runs. This link makes your account: open it on your phone and choose a password. Switch off Wi-Fi first, then you also see that it works from outside.",
        "Tilee läuft. Mit diesem Link legst du dein Konto an: Öffne ihn auf dem Handy und wähle ein Passwort. Schalte vorher das WLAN aus, dann siehst du auch, dass es von außen geht."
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

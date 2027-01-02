//! Whether people get in, and what to do if they do not.

use std::time::Duration;

use serde_json::Value;
use tilee_setup::{Event, Reached, Way};
use tokio::task::JoinSet;
use tokio::time::{Instant, sleep};

use crate::machine::addresses_of;
use crate::program::Program;
use crate::server::{CADDY, PAUSE, Server, TooLong};
use crate::talk::{Talk, Words, words};
use crate::way::{origin, tiles_url, url, way};

/// What curl is to do: say nothing of what it gets, and not wait for long.
const CURL: [&str; 6] = ["--silent", "--show-error", "--max-time", "10", "--output", "/dev/null"];
/// Whoever waits for longer than that waits for a name that is new.
const NOT_NEW: Duration = Duration::from_secs(5 * 60);

/// The computers that a name leads to: how many there are, and how many of them bring people to the server. Tailscale has
/// several for each, of which a browser takes any, and a new name can be known to one later than to the others.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Entrances {
    all: usize,
    open: usize,
}

impl Server {
    /// Whether somebody gets in now.
    pub async fn is_reached(&self) -> Reached {
        if way(&self.settings()) == Way::Tailscale && self.is_signed_out().await {
            return Reached::SignedOut;
        }
        if self.answers_here(None).await { Reached::Yes } else { Reached::No }
    }

    /// Whether the page and the tiles' origin answer at the server itself, with a certificate that browsers take. Only from
    /// outside can that be told of a tunnel.
    async fn answers_here(&self, talk: Option<&Talk>) -> bool {
        let settings = self.settings();
        let (origin, tiles) = (origin(&settings), tiles_url(&settings));
        let way = way(&settings);
        let (container, page, other) = match way {
            Way::Tailscale => return self.entrances(talk).await.open > 0,
            Way::Home => (&*self.hub, 4400, 4401),
            _ => (CADDY, 443, if tiles.ends_with(":8443") { 8443 } else { 443 }),
        };
        // In the container's own network these are its own ports, whatever of this machine can call itself.
        let network = format!("container:{container}");
        let alone = ["run", "--rm", "--pull", "never", "--log-driver", "none", "--network", &network, "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true"];
        let authority = format!("{}:/authority.crt:ro", self.folder.join("own-authority/root.crt").display());
        let (mounts, trusts): (&[&str], &[&str]) = if way == Way::HomeEncrypted { (&["--volume", &authority], &["--cacert", "/authority.crt"]) } else { (&[], &[]) };
        let asks = async |port: u16, more: &[&str]| {
            let here = format!("::127.0.0.1:{port}");
            let asks = Program::docker(&[&alone, mounts, &["--entrypoint", "curl", &*self.image], &CURL, trusts, &["--connect-to", &*here], more].concat());
            match talk {
                Some(talk) => talk.log.runs(asks).await.is_ok(),
                None => asks.ends().await.is_ok(),
            }
        };
        asks(page, &["--fail", &format!("{origin}/api/health")]).await && asks(other, &[&format!("{tiles}/")]).await
    }

    /// Tries them by the way that anybody takes. From a machine behind a router this can fail and yet work for others.
    async fn entrances(&self, talk: Option<&Talk>) -> Entrances {
        let settings = self.settings();
        let (url, tiles) = (url(&settings), tiles_url(&settings));
        let name = url.trim_start_matches("https://").to_owned();
        let tries = addresses_of(&name).await.into_iter().map(|at| {
            let (page, other) = (format!("{name}:443:{at}"), format!("{name}:8443:{at}"));
            let (health, tiles) = (format!("{url}/api/health"), format!("{tiles}/"));
            async move {
                let asks = async |more: &[&str]| Program::new("curl", &[&CURL, &["--resolve", &*page, "--resolve", &*other][..], more].concat()).ends().await.is_ok();
                (asks(&["--fail", &health]).await && asks(&[&tiles]).await, at)
            }
        });
        let tried = tries.collect::<JoinSet<_>>().join_all().await;
        for (_, at) in tried.iter().filter(|(is_open, _)| !is_open) {
            if let Some(talk) = talk {
                talk.log.says(&format!("not through {at}"));
            }
        }
        Entrances { all: tried.len(), open: tried.iter().filter(|(is_open, _)| *is_open).count() }
    }
}

/// Says whether people get in, and what to do if not. `within` is how long to wait for a certificate and for names.
pub async fn says_whether(server: &Server, talk: &Talk, within: Duration) -> bool {
    let settings = server.settings();
    let url = url(&settings);
    match way(&settings) {
        way @ (Way::Home | Way::HomeEncrypted) => {
            let answers = server.waits_until(Duration::from_secs(20), async || server.answers_here(Some(talk)).await).await.is_ok();
            talk.say(&if answers && way == Way::HomeEncrypted {
                let encrypted = origin(&settings);
                words!("✓ Tilee answers at {encrypted}, and its certificate is good", "✓ Tilee antwortet unter {encrypted}, und sein Zertifikat ist gültig")
            } else if answers {
                words!("✓ Tilee answers at {url}", "✓ Tilee antwortet unter {url}")
            } else {
                words!("✗ Tilee doesn't answer at {url}.", "✗ Tilee antwortet nicht unter {url}.")
            });
            answers
        }
        Way::Tailscale => says_of_the_tunnel(server, talk, &url, within).await,
        _ => {
            let waits = server.waits_until(within, async || server.answers_here(Some(talk)).await);
            if talk.step(&words!("Waiting for the certificate of {url}", "Warte auf das Zertifikat für {url}"), waits).await.is_err() {
                talk.say(&words!(
                    "✗ There is no certificate for {url} yet, so nobody can open Tilee. Most often this computer can't be reached from the internet on ports 80 and 443. Check your router or your provider's firewall, and where the name leads. Tilee keeps trying by itself. Check again later.",
                    "✗ Für {url} gibt es noch kein Zertifikat, also kann niemand Tilee öffnen. Meist ist dieser Rechner aus dem Internet auf den Ports 80 und 443 nicht erreichbar. Prüfe deinen Router oder die Firewall des Anbieters, und wohin der Name führt. Tilee versucht es von selbst weiter. Sieh später noch einmal nach."
                ));
                talk.shows(&certificate_trouble().await.map(|why| format!("    {why}")).unwrap_or_default());
                return false;
            }
            // The authority called this machine from outside before it signed, on port 80 or 443.
            talk.say(&words!(
                "✓ {url} has its certificate: this computer can be reached from the internet",
                "✓ {url} hat sein Zertifikat: Dieser Rechner ist aus dem Internet erreichbar"
            ));
            if tiles_url(&settings).ends_with(":8443") {
                talk.say(&words!(
                    "! Port 8443, which brings the tiles, wasn't checked from outside. Open the page on a phone without Wi-Fi. If the tiles stay empty, that port is closed.",
                    "! Port 8443, über den die Tiles kommen, wurde nicht von außen geprüft. Öffne die Seite auf einem Handy ohne WLAN. Bleiben die Tiles leer, ist dieser Port zu."
                ));
            }
            true
        }
    }
}

async fn says_of_the_tunnel(server: &Server, talk: &Talk, url: &str, within: Duration) -> bool {
    let is_new = within > NOT_NEW;
    let gets_in = if is_new {
        opens_up(server, talk, url, within).await
    } else {
        talk.step(&words!("Trying to reach {url} from the internet", "Versuche, {url} aus dem Internet zu erreichen"), async {
            server.waits_until(within, async || server.entrances(Some(talk)).await.open > 0 || server.is_signed_out().await).await?;
            if server.is_signed_out().await {
                return Err(TooLong);
            }
            // For the others two minutes at most.
            _ = server.waits_until(within.min(Duration::from_secs(120)), async || server.entrances(Some(talk)).await.are_all_open()).await;
            Ok(())
        })
        .await
        .is_ok()
    };
    if !gets_in {
        if server.is_signed_out().await {
            let again = talk.finds("setup", &words!("Change how people get to it", "Ändern, wie alle hierher kommen"));
            talk.say(&words!(
                "✗ Tailscale no longer knows this computer, so nobody can open Tilee from outside. Sign it in again with {again}.",
                "✗ Tailscale kennt diesen Rechner nicht mehr, also kann niemand Tilee von außen öffnen. Melde ihn neu an mit {again}."; again
            ));
            return false;
        }
        let check = talk.finds("check", &words!("Check whether everything works", "Prüfen, ob alles geht"));
        talk.say(&words!(
            "✗ {url} can't be reached yet. The cause can be Tailscale or your internet connection. Check again in an hour with {check}.",
            "✗ {url} ist noch nicht erreichbar. Das kann an Tailscale liegen oder an deinem Anschluss. Sieh in einer Stunde noch einmal nach, mit {check}."; check
        ));
        return false;
    }
    talk.say(&if server.entrances(Some(talk)).await.are_all_open() {
        words!("✓ Tilee can be reached from everywhere: {url}", "✓ Tilee ist von überall erreichbar: {url}")
    } else {
        words!(
            "! Tilee can be reached at {url}, but not through every server of Tailscale yet. If a browser says that the connection was closed, load the page again or wait a little. A new name at Tailscale can take a while.",
            "! Tilee ist unter {url} erreichbar, aber noch nicht über jeden Server von Tailscale. Meldet ein Browser, dass die Verbindung geschlossen wurde, dann lade die Seite neu oder warte etwas. Ein neuer Name bei Tailscale kann dauern."
        )
    });
    // Whoever sets it up reads that last of all.
    if let Some(day) = server.tunnel_ends().await.filter(|_| !is_new) {
        talk.say(&words!(
            "! People can no longer get in after {day}. Open https://login.tailscale.com/admin/machines, press the three dots beside this computer and choose \"Disable key expiry\".",
            "! Nach dem {day} kommt niemand mehr herein. Öffne https://login.tailscale.com/admin/machines, drücke auf die drei Punkte neben diesem Rechner und wähle „Disable key expiry“."
        ));
    }
    true
}

/// Waits for a name that is new, which takes so long that people think it is broken. They are shown all the while how far it
/// is. All entrances have that long, but once somebody gets in the last ones have ten minutes: one may be out of order.
async fn opens_up(server: &Server, talk: &Talk, url: &str, within: Duration) -> bool {
    let name = url.trim_start_matches("https://");
    let what = words!("Your address is getting ready. That takes 10 to 20 minutes", "Deine Adresse wird eingerichtet. Das dauert 10 bis 20 Minuten");
    let more = words!(
        "You don't have to do anything. {name} is a new name that the internet has to learn first. Until then a browser says that the page can't be reached. Your link appears here as soon as it works. Leave this computer on.",
        "Du musst nichts tun. {name} ist ein neuer Name, den das Internet erst kennenlernen muss. So lange meldet ein Browser, dass die Seite nicht erreichbar ist. Dein Link erscheint hier, sobald er funktioniert. Lass diesen Rechner an."
    );
    if !talk.is_program {
        talk.tell(&words!("{what}.", "{what}."; what));
        talk.tell(&more);
    }
    let mut until = Instant::now() + server.patience.unwrap_or(within);
    let mut shown: Option<Entrances> = None;
    let found = loop {
        let found = server.entrances(Some(talk)).await;
        if shown != Some(found) {
            if found.open > 0 && shown.is_none_or(|shown| shown.open == 0) {
                until = until.min(Instant::now() + Duration::from_secs(10 * 60));
            }
            shown = Some(found);
            let parts = found.parts();
            if talk.is_program {
                let parts = parts.iter().map(|(is_ready, part)| format!("{}{}", if *is_ready { "✓ " } else { "" }, talk.in_words(part))).collect();
                talk.event(&Event::Wait { text: talk.in_words(&what), more: talk.in_words(&more), parts });
            } else {
                talk.gap();
                for (is_ready, part) in &parts {
                    let mark = if *is_ready { '✓' } else { '…' };
                    talk.say(&words!("{mark} {part}", "{mark} {part}"; part));
                }
            }
        }
        if found.are_all_open() || Instant::now() >= until {
            break found;
        }
        sleep(PAUSE).await;
    };
    if talk.is_program {
        talk.event(&Event::Waited);
    }
    found.open > 0
}

impl Entrances {
    fn are_all_open(self) -> bool {
        self.open > 0 && self.open == self.all
    }

    /// What is ready of a new name, and what is not yet.
    fn parts(self) -> [(bool, Words); 3] {
        let Self { all, open } = self;
        let let_in = if all == 0 {
            words!("Tailscale's servers let people in", "Die Server von Tailscale lassen alle herein")
        } else {
            words!("Tailscale's servers let people in: {open} of {all}", "Die Server von Tailscale lassen alle herein: {open} von {all}")
        };
        [
            (true, words!("Tilee runs on this computer", "Tilee läuft auf diesem Rechner")),
            (all > 0, words!("The name is known on the internet", "Der Name ist im Internet bekannt")),
            (self.are_all_open(), let_in),
        ]
    }
}

/// Why there is no certificate: the last thing that the certificate authority said, from Caddy's log.
async fn certificate_trouble() -> Option<String> {
    let log = Program::docker(&["logs", "--tail", "500", CADDY]).says_all().await;
    let why = |line: &str| {
        let event: Value = serde_json::from_str(line).ok()?;
        let why = event["problem"]["detail"].as_str().or(event["error"].as_str()).filter(|_| event["level"] == "error")?;
        Some(why.chars().take(400).collect())
    };
    log.lines().rev().find_map(why)
}

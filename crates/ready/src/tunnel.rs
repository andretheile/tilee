//! Tailscale's tunnel: the person signs this machine in there, and lets people in from the internet.

use std::time::Duration;

use serde_json::Value;
use tilee_setup::{Event, Way};
use tokio::time::{Instant, sleep};

use crate::keeper::Keeper;
use crate::program::{Failed, Program};
use crate::server::{Server, TUNNEL};
use crate::setup::Wanted;
use crate::talk::{Done, Ended, Told, Words, stop, words};
use crate::way::{is_name, way};

/// The ports that it leads in by, and where each leads.
const LEADS: [(&str, &str); 2] = [("443", "http://hub:4400"), ("8443", "http://hub:4401")];

fn tailscale(words: &[&str]) -> Program {
    Program::docker(&[&["exec", TUNNEL, "tailscale"], words].concat())
}

impl Server {
    /// What Tailscale says of this machine.
    pub async fn tunnel(&self) -> Value {
        json(tailscale(&["status", "--json", "--peers=false"])).await
    }

    /// Somebody took this machine off the list at Tailscale, say: no waiting helps then.
    pub async fn is_signed_out(&self) -> bool {
        self.tunnel().await["BackendState"] == "NeedsLogin"
    }

    /// The day on which Tailscale ends the way in, if it does.
    pub async fn tunnel_ends(&self) -> Option<String> {
        Some(self.tunnel().await["Self"]["KeyExpiry"].as_str()?.chars().take("2027-01-01".len()).collect()).filter(|day: &String| !day.is_empty())
    }
}

async fn json(says: Program) -> Value {
    says.says().await.ok().and_then(|said| serde_json::from_str(&said).ok()).unwrap_or_default()
}

/// Whether both ports are open to the internet. They are named with the machine's name before them.
async fn is_open() -> bool {
    let funnel = json(tailscale(&["funnel", "status", "--json"])).await;
    let allowed = funnel["AllowFunnel"].as_object();
    LEADS.iter().all(|(port, _)| allowed.is_some_and(|allowed| allowed.iter().any(|(at, is_on)| *is_on == true && at.rsplit_once(':').is_some_and(|(_, one)| one == *port))))
}

impl Keeper {
    /// Signs this machine in at Tailscale and opens the two ports. What it is called there is the name of this way.
    pub async fn opens_the_tunnel(&mut self) -> Done<Wanted> {
        self.stage("tunnel");
        if self.talk.is_program {
            self.talk.event(&self.explains());
            self.talk.waits_for(&words!("On to Tailscale", "Weiter zu Tailscale")).await?;
        } else {
            self.talk.tell(&words!(
                "Open the link from Tailscale on any device and sign in. If you have no account there, you make one in the same place, for example with your Google, Apple or GitHub account.",
                "Öffne den Link von Tailscale auf irgendeinem Gerät und melde dich an. Hast du dort noch kein Konto, legst du es an derselben Stelle an, etwa mit deinem Google-, Apple- oder GitHub-Konto."
            ));
        }
        let up = self.talk.log.runs(self.server.compose(&["up", "--detach", "--no-deps", "tailscale"]));
        self.talk.step(&words!("Starting the tunnel", "Starte den Tunnel"), up).await?;
        let begun = Instant::now();
        while self.server.tunnel().await["BackendState"].is_null() && begun.elapsed() < Duration::from_secs(30) {
            sleep(Duration::from_secs(1)).await;
        }
        while self.server.tunnel().await["BackendState"] != "Running" {
            // The picture of the link is drawn here for a program.
            let picture = if self.talk.is_program { "--qr=false" } else { "--qr" };
            _ = self
                .awaits(&words!("Waiting for you at Tailscale", "Warte auf dich bei Tailscale"), vec![tailscale(&["up", picture, "--accept-dns=false", "--hostname=tilee"])])
                .await;
            let is_in = self.server.tunnel().await["BackendState"] == "Running";
            if !is_in
                && !self
                    .talk
                    .is_it(&words!("This computer isn't signed in there yet. Try again?", "Dieser Rechner ist dort noch nicht angemeldet. Noch einmal versuchen?"), true)
                    .await?
            {
                return Err(Ended::Quietly);
            }
        }
        self.talk.tell(&words!(
            "Signed in. Tailscale now has to allow that this computer is reached from the internet (it calls that Funnel). If it shows a link, open it and agree.",
            "Angemeldet. Jetzt muss Tailscale erlauben, dass dieser Rechner aus dem Internet erreichbar ist (dort heißt das Funnel). Zeigt es einen Link, dann öffne ihn und stimme zu."
        ));
        loop {
            let opens = LEADS.map(|(port, to)| tailscale(&["funnel", "--bg", "--yes", &format!("--https={port}"), to]));
            _ = self.awaits(&words!("Opening the way in", "Öffne den Weg herein"), opens.into()).await;
            if is_open().await {
                break;
            }
            if !self.talk.is_it(&words!("Tailscale doesn't allow it yet. Try again?", "Tailscale erlaubt es noch nicht. Noch einmal versuchen?"), true).await? {
                return Err(Ended::Quietly);
            }
        }
        let tunnel = self.server.tunnel().await;
        let name = tunnel["Self"]["DNSName"].as_str().unwrap_or_default().trim_end_matches('.');
        if !is_name(name) {
            return stop(words!("Tailscale didn't say what this computer is called.", "Tailscale hat nicht gesagt, wie dieser Rechner heißt."));
        }
        Ok(Wanted::one_name(Way::Tailscale, name.to_owned()))
    }

    /// Runs these, each of which shows a link and waits until somebody has been there. Of what they say a program gets the links
    /// alone: the sentences around them are here already.
    async fn awaits(&self, what: &Words, programs: Vec<Program>) -> Result<(), Told<Failed>> {
        let waits = async {
            for program in programs {
                if self.talk.is_program {
                    program
                        .ends_saying(async |line| {
                            if let Some(link) = line.find("https://").and_then(|at| line[at..].split_whitespace().next()) {
                                self.talk.shows_link(link).await;
                            }
                        })
                        .await?;
                } else {
                    program.ends_in_front().await?;
                }
            }
            Ok(())
        };
        if !self.talk.is_program {
            return waits.await.map_err(Told);
        }
        self.talk.event(&Event::Step { text: self.talk.in_words(what) });
        let ended = waits.await;
        self.talk.event(&Event::Done);
        ended.map_err(Told)
    }

    /// What Tailscale is there for, and what the person does there, before its own pages take over.
    fn explains(&self) -> Event {
        let pictures = [
            words!("Your Tilee is on this computer, with everything you put there.", "Dein Tilee ist auf diesem Rechner, mit allem, was ihr dort ablegt."),
            words!(
                "Tailscale gives it an address and a tunnel to it. What goes through is encrypted, and Tailscale can't read it.",
                "Tailscale gibt ihm eine Adresse und einen Tunnel dorthin. Alles geht verschlüsselt hindurch, Tailscale kann es nicht lesen."
            ),
            words!(
                "The others open the link in the browser. They need no account at Tailscale and no app.",
                "Die anderen öffnen den Link im Browser. Sie brauchen kein Konto bei Tailscale und keine App."
            ),
        ];
        let steps = [
            words!(
                "Open the link that comes next and sign in at Tailscale, for example with your Google, Apple or GitHub account. If you are new there, that makes your account. It is free.",
                "Öffne den Link, der gleich kommt, und melde dich bei Tailscale an, etwa mit deinem Google-, Apple- oder GitHub-Konto. Bist du neu dort, entsteht dabei dein Konto. Es ist kostenlos."
            ),
            words!(
                "If it asks what you use it for, choose “Personal use”. Then press “Connect”. That lets this computer in, which is called “tilee” there.",
                "Fragt es, wofür du es nutzt, dann wähle „Personal use“. Drücke dann auf „Connect“. Damit lässt du diesen Rechner zu, der dort „tilee“ heißt."
            ),
            words!(
                "Come back here. Often a second link follows, with which Tailscale opens the way from the internet. Agree there too.",
                "Komm hierher zurück. Oft folgt ein zweiter Link, mit dem Tailscale den Weg aus dem Internet öffnet. Stimme auch dort zu."
            ),
            words!(
                "If Tailscale wants you to install something or to add devices, skip that.",
                "Möchte Tailscale, dass du etwas installierst oder Geräte hinzufügst, dann überspringe das."
            ),
        ];
        Event::Explain {
            of: "tailscale".to_owned(),
            text: self.talk.in_words(&words!("How people get to your Tilee from everywhere", "So kommen alle von überall zu deinem Tilee")),
            pictures: pictures.iter().map(|one| self.talk.in_words(one)).collect(),
            steps: steps.iter().map(|one| self.talk.in_words(one)).collect(),
        }
    }

    /// The one thing that has time, so nobody waits for it: "check" says it again.
    pub async fn says_when_the_way_ends(&self) {
        if way(&self.server.settings()) == Way::Tailscale && self.server.tunnel_ends().await.is_some() {
            self.talk.tell(&words!(
                "There is one more thing for later. Without it, people can't get in any more after half a year. Open https://login.tailscale.com/admin/machines, press the three dots beside \"tilee\" and choose \"Disable key expiry\".",
                "Eins bleibt für später. Ohne das kommt nach einem halben Jahr niemand mehr herein. Öffne https://login.tailscale.com/admin/machines, drücke auf die drei Punkte neben „tilee“ und wähle „Disable key expiry“."
            ));
        }
    }
}

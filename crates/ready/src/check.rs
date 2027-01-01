//! Whether everything works, and what to do if not.

use std::time::Duration;

use tilee_setup::Runs;

use crate::keeper::Keeper;
use crate::program::Program;
use crate::reach::says_whether;
use crate::server::version_of;
use crate::talk::{Done, Ended, words};

impl Keeper {
    pub async fn checks(&mut self) -> Done {
        let (server, talk) = (&self.server, &self.talk);
        let here = version_of(&server.folder);
        let version = here.as_ref().map(ToString::to_string).unwrap_or_default();
        talk.gap();
        // A backup pauses the hub, and Docker takes it for unwell from then on until it asks again, every 30 seconds.
        let is_healthy = server.is_healthy_within(Duration::from_secs(40)).await;
        if is_healthy {
            talk.say(&words!("✓ The server runs ({version})", "✓ Der Server läuft ({version})"));
        } else {
            talk.say(&words!("✗ The server doesn't run. Its last messages:", "✗ Der Server läuft nicht. Seine letzten Meldungen:"));
            let said = Program::docker(&["logs", "--tail", "8", &server.hub]).says_all().await;
            talk.shows(&said.lines().map(|line| format!("    {line}\n")).collect::<String>());
        }
        let makes = !server.has_boards() || server.container(&server.provisioner).await.is_some_and(|one| one.runs());
        talk.say(&if !server.has_boards() {
            words!("✓ This Tilee has only the chat, no boards", "✓ Dieses Tilee hat nur den Chat, keine Boards")
        } else if makes {
            words!("✓ New accounts get their workspace automatically", "✓ Neue Konten bekommen ihren Arbeitsbereich automatisch")
        } else {
            let by_hand = words!(". Start it with: shell scripts/up --no-build", ". Starte ihn mit: shell scripts/up --no-build").only_if(!talk.is_program);
            words!("✗ The part that makes workspaces doesn't run{by_hand}", "✗ Der Teil, der die Arbeitsbereiche macht, läuft nicht{by_hand}"; by_hand)
        });
        let is_reached = says_whether(server, talk, Duration::from_secs(60)).await;
        if let Some(newest) = server.newest_release().await.filter(|newest| Some(newest) != here.as_ref()) {
            let update = talk.finds("update", &words!("Update it", "Aktualisieren"));
            talk.say(&words!("! Version {newest} is available. You get it with {update}", "! Version {newest} ist verfügbar. Du bekommst sie mit {update}"; update));
        }
        if is_healthy && makes && is_reached { Ok(()) } else { Err(Ended::Quietly) }
    }
}

impl crate::server::Server {
    pub async fn is_healthy_within(&self, within: Duration) -> bool {
        self.waits_until(within, async || self.runs_now().await == Runs::Yes).await.is_ok()
    }
}

//! The settings that can be changed here, and what each can be.

use tilee_setup::{Runs, Way};

use crate::keeper::{Back, Keeper};
use crate::machine::memory;
use crate::people::is_handle;
use crate::talk::{Done, stop, words};
use crate::way::{cannot, url, way};

/// docs/running-a-server.md has them all, and what each means.
pub const SETTINGS: [&str; 10] = ["BOARDS", "APP_NAME", "ADMINS", "MAX_WORKSPACES", "PROVISION_MEMORY_BUDGET", "PASSKEYS", "MCP", "MAILBOXES", "PAGES", "SERVERS"];

impl Keeper {
    /// Changes the settings that are given as `NAME=value`, all of them or none.
    pub async fn changes(&mut self, given: &[&str]) -> Done {
        let all = SETTINGS.join(" ");
        if given.is_empty() {
            return stop(words!(
                "Which setting, and which value? For example: set APP_NAME=\"Our Tilee\". You can set: {all}",
                "Welche Einstellung, und welcher Wert? Zum Beispiel: set APP_NAME=\"Unser Tilee\". Es gibt: {all}"
            ));
        }
        self.alone()?;
        let mut wanted = vec![];
        for one in given {
            let Some((name, value)) = one.split_once('=') else {
                return stop(words!("Write a setting as NAME=value, not {one}", "Schreib eine Einstellung als NAME=Wert, nicht {one}"));
            };
            self.needs_to_fit(name, value).await?;
            wanted.push((name, value));
        }
        self.keeps_settings()?;
        let gets_boards = !self.server.has_boards() && wanted.contains(&("BOARDS", "on"));
        for (name, value) in wanted {
            let value = value.to_owned();
            match name {
                "BOARDS" if gets_boards => {
                    self.server.set([("BOARDS", String::new())])?;
                    self.has_common_settings().await?;
                }
                "BOARDS" => {}
                "APP_NAME" if !value.is_empty() => self.server.set([(name, format!("\"{value}\""))])?,
                // The hub counts places, and the provisioner the containers of the same.
                "MAX_WORKSPACES" => self.server.set([(name, value.clone()), ("PROVISION_MAX_WORKSPACES", value)])?,
                _ => self.server.set([(name, value)])?,
            }
        }
        if gets_boards {
            let fetches = self.fetches_images(&self.server.folder);
            if let Err(failed) =
                self.talk.step(&words!("Downloading what boards need and checking its signature", "Hole, was Boards brauchen, und prüfe die Signatur"), fetches).await
            {
                self.takes_settings_back()?;
                return Err(failed.into());
            }
        }
        if self.server.runs_now().await == Runs::Stopped {
            self.forgets_settings()?;
            self.talk.tell(&words!("Saved. It applies from the next start.", "Gespeichert. Es gilt ab dem nächsten Start."));
            return Ok(());
        }
        self.back = Some(Back::Settings);
        let up = self.talk.log.runs(self.server.script("up", &["--no-build"]));
        self.talk.step(&words!("Starting Tilee with it", "Starte Tilee damit"), up).await?;
        self.forgets_settings()?;
        let url = url(&self.server.settings());
        self.talk.tell(&if gets_boards {
            words!(
                "Boards are available now: {url}. Everybody gets theirs when they first open it. The chat and its conversations stay as they are.",
                "Jetzt gibt es Boards: {url}. Alle bekommen ihres beim ersten Öffnen. Der Chat und die Unterhaltungen bleiben, wie sie sind."
            )
        } else {
            words!("Saved.", "Gespeichert.")
        });
        Ok(())
    }

    /// Ends it unless this setting can have this value.
    async fn needs_to_fit(&self, name: &str, value: &str) -> Done {
        let settings = self.server.settings();
        match name {
            // Compose reads the file too, and these mean something to it.
            "APP_NAME" if value.chars().count() > 40 || value.contains(['"', '\\', '$', '`', '#']) || value.chars().any(char::is_control) => {
                stop(words!("The name can have at most 40 characters, and none of these: \" \\ $ ` #", "Der Name darf höchstens 40 Zeichen haben, und keins davon: \" \\ $ ` #"))
            }
            "ADMINS" => {
                let mut admins = value.split([',', ' ']).filter(|one| !one.is_empty()).peekable();
                if admins.peek().is_none() {
                    return stop(words!("This Tilee needs at least one admin.", "Dieses Tilee braucht mindestens einen Admin."));
                }
                let (people, now) = (self.server.people().await, settings.get("ADMINS"));
                let is_here = |one: &str| {
                    now.split(',').any(|admin| admin.trim() == one) || people.as_ref().is_none_or(|people| people.is_empty() || people.iter().any(|person| person.handle == one))
                };
                match admins.find(|one| !is_handle(one) || !is_here(one)) {
                    Some(one) => stop(words!("Nobody here has the username {one}.", "Niemand hier hat den Benutzernamen {one}.")),
                    None => Ok(()),
                }
            }
            "MAX_WORKSPACES" if !number(value).is_some_and(|places| (1..=999).contains(&places)) => {
                stop(words!("The number of places is from 1 to 999.", "Die Zahl der Plätze geht von 1 bis 999."))
            }
            "PROVISION_MEMORY_BUDGET" => {
                let total = memory().size;
                // Below that no workspace runs at all.
                if value.strip_suffix('m').and_then(number).is_some_and(|budget| (1536..=total.max(1536)).contains(&budget)) {
                    return Ok(());
                }
                stop(words!(
                    "The memory for workspaces is from 1536m to {total}m. This computer has no more.",
                    "Der Speicher für Arbeitsbereiche geht von 1536m bis {total}m. Mehr hat dieser Rechner nicht."
                ))
            }
            "BOARDS" | "PASSKEYS" | "MCP" | "MAILBOXES" | "PAGES" | "SERVERS" if !matches!(value, "on" | "off") => {
                stop(words!("{name} can only be on or off.", "{name} kann nur on oder off sein."))
            }
            "BOARDS" if value == "off" && self.server.has_boards() => stop(words!(
                "You can add boards, but you can't remove them again. People have tiles and files there.",
                "Boards kannst du dazunehmen, aber nicht wieder entfernen. Dort liegen Tiles und Dateien."
            )),
            "MCP" | "SERVERS" if value == "on" && way(&settings) == Way::HomeEncrypted => stop(words!(
                "{name} only works if Tilee can be opened from everywhere. Choose another way to your Tilee first.",
                "{name} geht nur, wenn man Tilee von überall öffnen kann. Wähle zuerst einen anderen Weg zu deinem Tilee."
            )),
            _ if value == "on" && cannot(&settings).iter().any(|one| one == name) => stop(words!(
                "{name} only works if Tilee has a name and is encrypted. Choose another way to your Tilee first.",
                "{name} geht nur, wenn Tilee einen Namen hat und verschlüsselt ist. Wähle zuerst einen anderen Weg zu deinem Tilee."
            )),
            _ if SETTINGS.contains(&name) => Ok(()),
            _ => {
                let all = SETTINGS.join(" ");
                stop(words!(
                    "There is no setting {name} here. You can set: {all}. All others are in .env, in the server's folder (docs/running-a-server.md).",
                    "Eine Einstellung {name} gibt es hier nicht. Es gibt: {all}. Alle anderen stehen in .env, im Ordner des Servers (docs/running-a-server.md)."
                ))
            }
        }
    }
}

/// A number without zeros before it or a sign.
fn number(text: &str) -> Option<u64> {
    text.parse().ok().filter(|number: &u64| number.to_string() == text)
}

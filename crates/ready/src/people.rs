//! Who gets in: invitations, passwords, and locking somebody out.

use crate::keeper::Keeper;
use crate::program::Failed;
use crate::server::version_of;
use crate::talk::{Done, Words, stop, words};

/// What a user name is made of, as the hub has it (`Handle` in crates/rules).
pub fn is_handle(text: &str) -> bool {
    let is_first = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit();
    text.len() <= 40 && text.starts_with(is_first) && text.chars().all(|c| is_first(c) || matches!(c, '-' | '_')) && text != "local"
}

/// The user name that was given, or else the question for it.
pub fn named<'a>(who: Option<&'a str>, asks: &Words) -> Done<&'a str> {
    match who.filter(|who| !who.is_empty()) {
        None => stop(asks.clone()),
        Some(who) if is_handle(who) => Ok(who),
        Some(who) => stop(words!(
            "\"{who}\" isn't a username. Use only a to z, 0 to 9, - and _, at most 40 characters.",
            "„{who}“ ist kein Benutzername. Nimm nur a bis z, 0 bis 9, - und _, höchstens 40 Zeichen."
        )),
    }
}

impl Keeper {
    /// The link of an invitation for this person. One that was made before holds the name, and is ended by the new one. A hub
    /// from before 0.6.9 cannot do that, and this fails.
    async fn link_for(&self, who: &str) -> Result<String, Failed> {
        let invite = ["invite", "--handle", who];
        let said = match self.talk.log.hears(self.server.admin(&invite)).await {
            Ok(said) => said,
            Err(_) => self.talk.log.hears(self.server.admin(&[&invite[..], &["--anew"]].concat())).await?,
        };
        Ok(last_line(&said))
    }

    /// Somebody of that name was here, and the server's data is from before them.
    async fn has_a_workspace_without_account(&self, who: &str) -> bool {
        let is_known = self.server.people().await.is_none_or(|people| people.iter().any(|person| person.handle == who));
        !is_known && self.server.container(&format!("board-ws-{who}")).await.is_some()
    }

    pub async fn invites(&mut self, who: Option<&str>) -> Done {
        let link = match who.filter(|who| !who.is_empty()) {
            None => last_line(&self.admin_says(&["invite"]).await?),
            Some(_) => {
                let who = named(who, &Words::same(""))?;
                let mut link = self.link_for(who).await;
                if link.is_err() && self.has_a_workspace_without_account(who).await {
                    let asks = words!(
                        "There is still a workspace of {who} here, from before a backup was brought back. Is this invitation for the same person?",
                        "Hier gibt es noch einen Arbeitsbereich von {who}, aus der Zeit vor dem Zurückholen einer Sicherung. Ist die Einladung für dieselbe Person?"
                    );
                    if self.talk.is_it(&asks, false).await? {
                        link = self.talk.log.hears(self.server.admin(&["invite", "--handle", who, "--take-listed"])).await.map(|said| last_line(&said));
                    }
                }
                let Ok(link) = link else {
                    return stop(words!(
                        "{who} can't be invited. The name is taken, or there is no place left.",
                        "{who} lässt sich nicht einladen. Den Namen hat schon jemand, oder es ist kein Platz mehr frei."
                    ));
                };
                link
            }
        };
        self.talk.tell(&words!("An invitation for one person, good for seven days:", "Eine Einladung für eine Person, sieben Tage gültig:"));
        self.talk.shows_link(&link).await;
        Ok(())
    }

    pub async fn gives_a_password(&mut self, who: Option<&str>) -> Done {
        let who = named(who, &words!("For whom? Add the username: password ann", "Für wen? Nenne den Benutzernamen: password anna"))?;
        let link = last_line(&self.admin_says(&["reset-password", who]).await?);
        self.talk.tell(&words!(
            "With this link {who} chooses a new password. It works once and for 24 hours:",
            "Mit diesem Link wählt {who} ein neues Passwort. Er geht einmal und 24 Stunden lang:"
        ));
        self.talk.shows_link(&link).await;
        Ok(())
    }

    /// The way in for whoever set this up and has no account yet.
    pub async fn makes_own_account(&mut self) -> Done {
        let Some(who) = self.server.people().await.and_then(|people| self.server.awaits(&people)) else {
            self.talk.tell(&words!(
                "You already have an account. If you forgot your password, make a link for a new one.",
                "Du hast schon ein Konto. Hast du dein Passwort vergessen, dann mach einen Link für ein neues."
            ));
            return Ok(());
        };
        if let Ok(link) = self.link_for(&who).await {
            self.talk.tell(&words!(
                "This link makes your account: open it and choose a password. Earlier links no longer work.",
                "Mit diesem Link legst du dein Konto an: Öffne ihn und wähle ein Passwort. Frühere Links gehen nicht mehr."
            ));
            self.talk.shows_link(&link).await;
            return Ok(());
        }
        if version_of(&self.server.folder) == version_of(&self.server.release) {
            return stop(words!("Your link couldn't be made (see server.log). Try again.", "Dein Link ließ sich nicht erstellen (siehe server.log). Versuche es noch einmal."));
        }
        self.talk.tell(&words!("Your server needs an update first.", "Dein Server braucht dafür zuerst eine Aktualisierung."));
        // That ends with this again.
        Box::pin(self.updates_to_newest()).await
    }
    /// The same after something else, for whoever still waits for it.
    pub async fn makes_own_account_if_missing(&mut self) -> Done {
        if self.server.people().await.and_then(|people| self.server.awaits(&people)).is_some() { self.makes_own_account().await } else { Ok(()) }
    }

    pub async fn suspends(&mut self, who: Option<&str>) -> Done {
        let who = named(who, &words!("Whom? Add the username: suspend ann", "Wen? Nenne den Benutzernamen: suspend anna"))?;
        if self.server.settings().get("ADMINS").split(',').any(|admin| admin.trim() == who) {
            return stop(words!("{who} is an admin of this Tilee. Remove {who} from the admins first.", "{who} ist Admin dieses Tilees. Nimm {who} zuerst aus den Admins heraus."));
        }
        self.changes_access("suspend", who).await?;
        self.talk.tell(&words!(
            "{who} is suspended and can't sign in. Nobody sees what {who} shares. Nothing was deleted.",
            "{who} ist gesperrt und kann sich nicht anmelden. Was {who} teilt, sieht niemand mehr. Es wurde nichts gelöscht."
        ));
        Ok(())
    }

    pub async fn lets_in_again(&mut self, who: Option<&str>) -> Done {
        let who = named(who, &words!("Whom? Add the username: unsuspend ann", "Wen? Nenne den Benutzernamen: unsuspend anna"))?;
        self.changes_access("unsuspend", who).await?;
        self.talk.tell(&words!("{who} can sign in again. Everything is as it was.", "{who} kann sich wieder anmelden. Alles ist, wie es war."));
        Ok(())
    }

    async fn changes_access(&self, how: &str, who: &str) -> Done {
        if self.admin_says(&[how, who]).await.is_err() {
            return stop(words!("That didn't work.", "Das hat nicht geklappt."));
        }
        Ok(())
    }
}

/// The hub says more for people to read before the link.
pub fn last_line(said: &str) -> String {
    said.lines().last().unwrap_or_default().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_user_name_is_one_that_the_server_takes_too() {
        for name in ["ann", "0", "a-b_c", &"a".repeat(40)] {
            assert!(is_handle(name), "{name}");
        }
        for name in ["", "Ann", "-ann", "_ann", "ann example", "local", "änn", &"a".repeat(41)] {
            assert!(!is_handle(name), "{name}");
        }
    }
}

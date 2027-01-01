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
            "\"{who}\" is no user name: it has only a to z, 0 to 9, - and _, and at most 40 of them.",
            "„{who}“ ist kein Benutzername: Er hat nur a bis z, 0 bis 9, - und _, und höchstens 40 davon."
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

    pub async fn invites(&mut self, who: Option<&str>) -> Done {
        let link = match who.filter(|who| !who.is_empty()) {
            None => last_line(&self.admin_says(&["invite"]).await?),
            Some(_) => {
                let who = named(who, &Words::same(""))?;
                let Ok(link) = self.link_for(who).await else {
                    return stop(words!(
                        "There is no invitation for {who}: somebody has that name already, or there is no place left.",
                        "Für {who} gibt es keine Einladung: Den Namen hat schon jemand, oder es ist kein Platz mehr frei."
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
        let who = named(who, &words!("Whose password? Name the user name: password ann", "Wessen Passwort? Nenne den Benutzernamen: password anna"))?;
        let link = last_line(&self.admin_says(&["reset-password", who]).await?);
        self.talk.tell(&words!(
            "With this link {who} sets a new password, once and within 24 hours:",
            "Mit diesem Link setzt {who} ein neues Passwort, einmal und innerhalb von 24 Stunden:"
        ));
        self.talk.shows_link(&link).await;
        Ok(())
    }

    /// The way in for whoever set this up and has no account yet.
    pub async fn makes_own_account(&mut self) -> Done {
        let Some(who) = self.server.people().await.and_then(|people| self.server.awaits(&people)) else {
            self.talk.tell(&words!(
                "You have your account already. If you forgot your password, make a link for a new one.",
                "Du hast dein Konto schon. Hast du dein Passwort vergessen, dann mach einen Link für ein neues."
            ));
            return Ok(());
        };
        if let Ok(link) = self.link_for(&who).await {
            self.talk.tell(&words!(
                "This link is your own way in: open it, and choose a password. An earlier one leads nowhere now.",
                "Dieser Link ist dein eigener Zugang: Öffne ihn und wähle ein Passwort. Ein früherer führt jetzt ins Leere."
            ));
            self.talk.shows_link(&link).await;
            return Ok(());
        }
        if version_of(&self.server.folder) == version_of(&self.server.release) {
            return stop(words!("Your link could not be made (see server.log). Try it again.", "Dein Link ließ sich nicht machen (siehe server.log). Versuche es noch einmal."));
        }
        self.talk.tell(&words!("Your server is updated for that first.", "Dafür wird dein Server erst aktualisiert."));
        // That ends with this again.
        Box::pin(self.updates_to_newest()).await
    }
    /// The same after something else, for whoever still waits for it.
    pub async fn makes_own_account_if_missing(&mut self) -> Done {
        if self.server.people().await.and_then(|people| self.server.awaits(&people)).is_some() { self.makes_own_account().await } else { Ok(()) }
    }

    pub async fn suspends(&mut self, who: Option<&str>) -> Done {
        let who = named(who, &words!("Whom? Name the user name: suspend ann", "Wen? Nenne den Benutzernamen: suspend anna"))?;
        if self.server.settings().get("ADMINS").split(',').any(|admin| admin.trim() == who) {
            return stop(words!(
                "{who} is an administrator of this Tilee. Take {who} out of the administrators first.",
                "{who} verwaltet dieses Tilee. Nimm {who} erst aus der Liste derer, die es verwalten."
            ));
        }
        self.changes_access("suspend", who).await?;
        self.talk.tell(&words!(
            "{who} is suspended: nobody signs in as {who}, and what they share is not there meanwhile. Nothing was deleted.",
            "{who} ist gesperrt: Niemand meldet sich als {who} an, und was {who} teilt, ist so lange nicht da. Nichts wurde gelöscht."
        ));
        Ok(())
    }

    pub async fn lets_in_again(&mut self, who: Option<&str>) -> Done {
        let who = named(who, &words!("Whom? Name the user name: unsuspend ann", "Wen? Nenne den Benutzernamen: unsuspend anna"))?;
        self.changes_access("unsuspend", who).await?;
        self.talk.tell(&words!("{who} can sign in again, and everything is as it was.", "{who} kann sich wieder anmelden, und alles ist, wie es war."));
        Ok(())
    }

    async fn changes_access(&self, how: &str, who: &str) -> Done {
        if self.admin_says(&[how, who]).await.is_err() {
            return stop(words!("That did not work.", "Das hat nicht geklappt."));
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

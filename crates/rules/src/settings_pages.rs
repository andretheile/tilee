//! The pages of the settings that an agent may hand its person as a button: by the last part of their address
//! (`shell/src/words/settings-place.ts` has the same, held to it by `docs/test-vectors/settings-pages.json`), each with what is
//! decided there, for the agent. The page of the board names the button itself, and leaves it out where the person has no
//! such page. Those of an administrator, and the one to sign out, are not among them.

use crate::checked::checked_text;

checked_text! {
    /// The last part of the address of such a page: `/settings/<this>`.
    SettingsPage, check, NoSettingsPage
}

#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("there is no such page of the settings")]
pub struct NoSettingsPage;

/// Every page, as the settings list them, with what is decided there.
pub const PAGES: [(&str, &str); 26] = [
    ("look", "the colors, letters and background of the board"),
    ("arrange-each-morning", "whether the assistant arranges the board each morning"),
    ("board-history", "earlier states of the board, to go back to one"),
    ("agent-sign-in", "which AI answers, signing in and out of it, whether it sleeps while nobody uses it"),
    ("models-and-internet", "the model, the thinking level and how much of the internet each kind of run has"),
    ("routines", "every routine: allow, change, stop or delete one"),
    ("what-must-fit", "the rules on what must fit together"),
    ("messages", "notifications: Telegram, mail and on devices"),
    ("instructions-for-the-assistant", "the tiles' instructions for the assistant"),
    ("secrets", "keys and passwords for the tiles' scripts"),
    ("mailbox", "the mailbox that tiles read"),
    ("database", "the tables, who else may use one, and what the assistant may read"),
    ("projects", "the programs behind tiles, with their settings"),
    ("publishing", "where the board can be published from: GitHub and push addresses"),
    ("workspace", "where the AI runs: on this server or on a computer of the user's own"),
    ("connectors", "the programs at home that tiles run at"),
    ("page-settings", "the user's public page"),
    ("page-accounts", "page accounts: boards apart from the user's own"),
    ("your-name-in-tiles", "the name that others see in tiles"),
    ("language", "the language of the board"),
    ("e-mail-address", "the e-mail address, and confirming one"),
    ("time-zone", "the time zone"),
    ("passkeys", "passkeys, the password and what signs in"),
    ("sign-ins", "where the user is signed in, and signing out elsewhere"),
    ("apps-with-access", "which apps from outside may use the board"),
    ("account", "downloading everything, and deleting the account"),
];

fn check(page: &str) -> Result<(), NoSettingsPage> {
    if PAGES.iter().any(|(slug, _)| *slug == page) { Ok(()) } else { Err(NoSettingsPage) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_agent_can_name_the_pages_that_the_board_has() {
        #[derive(serde::Deserialize)]
        struct Vectors {
            pages: Vec<String>,
            #[serde(rename = "neverNamed")]
            never_named: Vec<String>,
        }
        let Vectors { pages, never_named } = serde_json::from_str(include_str!("../../../docs/test-vectors/settings-pages.json")).unwrap();
        assert_eq!(pages, PAGES.map(|(slug, _)| slug));
        for page in &pages {
            assert_eq!(SettingsPage::try_from(page.as_str()).as_deref(), Ok(page.as_str()));
        }
        for none in never_named.iter().map(String::as_str).chain(["", "Language", "../language", "https://evil.example"]) {
            assert_eq!(SettingsPage::try_from(none), Err(NoSettingsPage), "{none}");
        }
    }
}

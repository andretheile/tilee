//! What a workspace's runner can do beyond what every runner does. It says so when it connects, in the header
//! `X-Board-Knows`.
//!
//! A server's hub and its workspaces are updated one after the other. So the hub asks for one of these only where the
//! runner said it, and otherwise tells the person that their workspace needs an update. What every runner of the last
//! release can do is no ability any more: its word goes with the release, and the question for it.

use std::fmt;

use crate::checked::words;
use crate::text::trim;

words! {
    /// The abilities, oldest first.
    Ability, "an ability" {
        /// To run a tile's own reader of a file.
        Intake = "intake",
        /// To run a person's own scripts as tiles.
        Scripts = "scripts",
        /// To give a refresh script what was sent to its tile's push address.
        Receive = "receive",
        /// To run the actions of tiles.
        Actions = "actions",
    }
}

/// The abilities of one runner. It is written as the header is.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Abilities(Vec<Ability>);

impl Abilities {
    /// Those that a header names. A word that is none of them is a newer runner's, for what this hub never asks.
    pub fn said_in(header: &str) -> Self {
        Self(Ability::ALL.into_iter().filter(|ability| header.split(',').any(|word| trim(word) == ability.as_str())).collect())
    }

    pub fn has(&self, ability: Ability) -> bool {
        self.0.contains(&ability)
    }
}

impl FromIterator<Ability> for Abilities {
    fn from_iter<T: IntoIterator<Item = Ability>>(abilities: T) -> Self {
        Self(abilities.into_iter().collect())
    }
}

impl fmt::Display for Abilities {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0.iter().map(|ability| ability.as_str()).collect::<Vec<_>>().join(", "))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_runner_says_what_it_can_do() {
        let all: Abilities = Ability::ALL.into_iter().collect();
        assert_eq!(all.to_string(), "intake, scripts, receive, actions");
        assert_eq!(Abilities::said_in(&all.to_string()), all);
        assert_eq!(Abilities::said_in("later-1,later-2,actions,receive,scripts,BAD WORD,intake"), all);
        assert!(all.has(Ability::Scripts));
        for none in ["", " , ,", "folder, FOLDERS, notes entries"] {
            assert_eq!(Abilities::said_in(none), Abilities::default(), "{none}");
        }
    }
}

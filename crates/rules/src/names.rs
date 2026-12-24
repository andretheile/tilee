//! What a tile and a connector may be called. Such a name stands in paths, addresses and commands, so a name
//! that came from outside is made one of these types before anything is done with it.

use std::borrow::Borrow;
use std::fmt;
use std::ops::Deref;

use serde::{Deserialize, Serialize};

/// Declares a name that holds only what `$valid` takes.
macro_rules! name {
    ($(#[$doc:meta])* $name:ident, $valid:expr, $fault:literal) => {
        $(#[$doc])*
        #[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
        #[serde(try_from = "String", into = "String")]
        pub struct $name(String);

        impl TryFrom<String> for $name {
            type Error = NoName;

            fn try_from(name: String) -> Result<Self, NoName> {
                if $valid(&name) { Ok(Self(name)) } else { Err(NoName($fault)) }
            }
        }

        impl TryFrom<&str> for $name {
            type Error = NoName;

            fn try_from(name: &str) -> Result<Self, NoName> {
                name.to_owned().try_into()
            }
        }

        impl From<$name> for String {
            fn from(name: $name) -> Self {
                name.0
            }
        }

        impl Deref for $name {
            type Target = str;

            fn deref(&self) -> &str {
                &self.0
            }
        }

        impl Borrow<str> for $name {
            fn borrow(&self) -> &str {
                &self.0
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&self.0)
            }
        }
    };
}

/// A text that is no name of the kind asked for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct NoName(&'static str);

name! {
    /// A tile's name, `widgets/<name>/` in a workspace. A folder of a board, a site and a source that publishes
    /// are named by the same rule.
    TileName, is_tile, "a tile's name has small letters, digits and \"-\", at most 40, and does not begin with a \"-\""
}

name! {
    /// The name of a connector of an account.
    ConnectorName, |name: &str| word(name, 40, letter, |c| digit(c) || c == b'-'), "a connector's name has small letters, digits and \"-\", at most 40, and begins with a letter"
}

impl TileName {
    pub const MAX: usize = 40;

    /// The name of the `n`-th tile called so: itself for the first, `<name>-<n>` after it, cut to a name's length.
    #[must_use]
    pub fn numbered(&self, n: u32) -> Self {
        if n <= 1 {
            return self.clone();
        }
        let suffix = format!("-{n}");
        let base = self.get(..Self::MAX - suffix.len()).unwrap_or(self).trim_end_matches('-');
        Self(format!("{base}{suffix}"))
    }
}

fn is_tile(name: &str) -> bool {
    word(name, TileName::MAX, |c| letter(c) || digit(c), |c| c == b'-')
}

pub(crate) fn letter(c: u8) -> bool {
    c.is_ascii_lowercase()
}

pub(crate) fn digit(c: u8) -> bool {
    c.is_ascii_digit()
}

/// Whether a text is one word of at most `max` characters: `start` is what it may start with, and `more` what
/// may come after that besides.
pub(crate) fn word(text: &str, max: usize, start: impl Fn(u8) -> bool, more: impl Fn(u8) -> bool) -> bool {
    text.len() <= max && text.bytes().next().is_some_and(&start) && text.bytes().all(|c| start(c) || more(c))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tile(name: &str) -> TileName {
        name.try_into().unwrap()
    }

    #[test]
    fn a_tile_has_a_plain_name() {
        let longest = "a".repeat(40);
        for name in ["a", "7", "to-do", "0-", &longest] {
            assert_eq!(&*tile(name), name);
        }
        let too_long = "a".repeat(41);
        for name in ["", "-a", "A", "to_do", "to do", "tö", "a/b", "..", "a\n", &too_long] {
            assert!(TileName::try_from(name).is_err(), "{name:?}");
        }
        assert_eq!(serde_json::to_string(&tile("to-do")).unwrap(), r#""to-do""#);
        assert!(serde_json::from_str::<TileName>(r#""../x""#).is_err());
    }

    #[test]
    fn a_connector_has_one_that_begins_with_a_letter() {
        assert!(ConnectorName::try_from("home-2").is_ok());
        for name in ["2home", "home_2", "-home", ""] {
            assert!(ConnectorName::try_from(name).is_err(), "{name}");
        }
    }

    #[test]
    fn the_next_of_a_name_is_a_name_too() {
        assert_eq!(&*tile("todo").numbered(1), "todo");
        assert_eq!(&*tile("todo").numbered(2), "todo-2");
        assert_eq!(*tile(&"a".repeat(40)).numbered(12), format!("{}-12", "a".repeat(37)));
        assert_eq!(*tile(&format!("{}--a", "a".repeat(37))).numbered(2), format!("{}-2", "a".repeat(37)));
        for name in ["a", "0--", &"9-".repeat(20), &"a".repeat(40)] {
            for n in [2, 10, u32::MAX] {
                assert!(is_tile(&tile(name).numbered(n)), "{name} {n}");
            }
        }
    }
}

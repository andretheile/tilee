//! What tiles, connectors and files that pass between a person and their workspace may be called. Such a name stands in paths, addresses and commands, so a name
//! that came from outside is made one of these types before anything is done with it.

use std::borrow::Borrow;
use std::fmt;
use std::ops::Deref;

use serde::{Deserialize, Serialize};

use crate::text::units;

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

name! {
    /// The key under which a tile's own picture is kept (`--as <key>`).
    PictureKey, |key: &str| word(key, 64, |c| letter(c) || digit(c), |c| b"._-".contains(&c)), "a picture's key has small letters, digits, \".\", \"_\" and \"-\", at most 64, and begins with a letter or a digit"
}

name! {
    /// The name of a file that a person keeps in the workspace: one part of a path, which does not begin with a dot.
    KeptName, is_kept, "a kept name is one part of a path without a leading dot or control characters, at most 180 characters"
}

name! {
    /// The word of a source that publishes for what it publishes, such as a commit or a tag. It stands in a commit's
    /// message and in a manifest that assistants read, so it is a word and never a sentence.
    SourceVersion, |version: &str| word(version, 80, |c| c.is_ascii_alphanumeric(), |c| b"._+:@/-".contains(&c)), "a version is one word of letters, digits and . _ + : @ / -, at most 80, and begins with a letter or a digit"
}

/// A file that a person keeps for a tile: `<tile>/<name>`.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct KeptFile {
    pub tile: TileName,
    pub name: KeptName,
}

impl TryFrom<String> for KeptFile {
    type Error = NoName;

    fn try_from(text: String) -> Result<Self, NoName> {
        let (tile, name) = text.split_once('/').ok_or(NoName("a kept file is \"<tile>/<name>\""))?;
        Ok(Self { tile: tile.try_into()?, name: name.try_into()? })
    }
}

impl From<KeptFile> for String {
    fn from(KeptFile { tile, name }: KeptFile) -> Self {
        format!("{tile}/{name}")
    }
}

/// Who published a tile or a site from outside, and in which version: `from` in its manifest.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PublishedFrom {
    /// The source's name, which is of a tile's form.
    pub source: TileName,
    pub version: SourceVersion,
}

impl TileName {
    /// The names for a new tile that is to be called so, one after another until one is free: the name itself,
    /// then `<name>-2` to `<name>-50`, each cut to a name's length.
    pub fn choices(&self) -> impl Iterator<Item = Self> {
        let numbered = (2..=50).map(|n| {
            let suffix = format!("-{n}");
            let base = self.get(..TILE_MAX - suffix.len()).unwrap_or(self).trim_end_matches('-');
            Self(format!("{base}{suffix}"))
        });
        std::iter::once(self.clone()).chain(numbered)
    }
}

const TILE_MAX: usize = 40;

fn is_tile(name: &str) -> bool {
    word(name, TILE_MAX, |c| letter(c) || digit(c), |c| c == b'-')
}

fn is_kept(name: &str) -> bool {
    (1..=180).contains(&units(name)) && !name.starts_with('.') && !name.contains(|c: char| c.is_ascii_control() || matches!(c, '/' | '\\'))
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
    fn files_that_pass_have_names_of_their_own() {
        let long = "x".repeat(180);
        for name in ["a", "Rechnung 2026 (1).pdf", "日本.txt", &long] {
            assert!(KeptName::try_from(name).is_ok(), "{name}");
        }
        for name in ["", ".env", "a/b", "a\\b", "a\nb", "a\u{7f}", &"x".repeat(181)] {
            assert!(KeptName::try_from(name).is_err(), "{name:?}");
        }
        let kept: KeptFile = serde_json::from_str(r#""bills/may.pdf""#).unwrap();
        assert_eq!((&*kept.tile, &*kept.name), ("bills", "may.pdf"));
        assert_eq!(serde_json::to_string(&kept).unwrap(), r#""bills/may.pdf""#);
        for text in [r#""may.pdf""#, r#""bills/""#, r#""Bills/may.pdf""#, r#""bills/a/b""#] {
            assert!(serde_json::from_str::<KeptFile>(text).is_err(), "{text}");
        }
        assert!(PictureKey::try_from("cover_1.png").is_ok() && PictureKey::try_from("_x").is_err() && PictureKey::try_from("A").is_err());
        assert!(SourceVersion::try_from("v1.2+3:a@b/c").is_ok() && SourceVersion::try_from("a word").is_err() && SourceVersion::try_from("-x").is_err());
    }

    #[test]
    fn a_record_of_a_publish_has_a_source_and_a_version_and_nothing_else() {
        let read = serde_json::from_str::<PublishedFrom>;
        assert!(read(r#"{ "source": "ci", "version": "1.0" }"#).is_ok());
        for text in
            [r#"{ "source": "ci" }"#, r#"{ "source": "CI", "version": "1" }"#, r#"{ "source": "ci", "version": "1", "by": "x" }"#, r#"{ "source": "ci", "version": 1 }"#, "[]"]
        {
            assert!(read(text).is_err(), "{text}");
        }
    }

    #[test]
    fn a_new_tile_has_fifty_names_to_choose_from() {
        let choices = |name: &str| tile(name).choices().map(String::from).collect::<Vec<_>>();
        let todo = choices("todo");
        assert_eq!((todo.len(), &*todo[0], &*todo[1], &*todo[49]), (50, "todo", "todo-2", "todo-50"));
        assert_eq!(choices(&"a".repeat(40))[11], format!("{}-12", "a".repeat(37)));
        assert_eq!(choices(&format!("{}--a", "a".repeat(37)))[1], format!("{}-2", "a".repeat(37)));
        for name in ["a", "0--", &"9-".repeat(20)] {
            assert!(choices(name).iter().all(|name| is_tile(name)), "{name}");
        }
    }
}

//! What people call things of theirs, in their own words and in any script. Such a name is shown as the text it is, so
//! nothing in it may be invisible or change the direction of what stands around it.

use std::sync::LazyLock;

use regex::Regex;

use crate::text;

/// Why a text is no such name, for whoever typed it.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct Unfit(String);

/// Runs of spaces of every kind.
static SPACES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\p{Zs}+").unwrap());
/// What draws nothing, changes the direction of text or cannot be shown. The braille blank is a letter for Unicode.
static INVISIBLE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{2800}]").unwrap());

/// What somebody calls a passkey of theirs, `Anna's phone (work)`: 1 to 40 characters. Nobody else is shown it.
pub fn passkey(typed: &str) -> Result<String, Unfit> {
    read(typed, "name", 40)
}

/// With one space for each run of them, and none around it.
fn read(typed: &str, what: &str, most: usize) -> Result<String, Unfit> {
    let composed = text::composed(typed);
    let words = text::trim(&SPACES.replace_all(&composed, " ")).to_owned();
    if words.is_empty() {
        return Err(Unfit(format!("the {what} must not be empty")));
    }
    if INVISIBLE.is_match(&words) {
        return Err(Unfit(format!("the {what} may not contain control characters, invisible characters or direction marks")));
    }
    if text::code_points(&words) > most {
        return Err(Unfit(format!("the {what} may have at most {most} characters")));
    }
    Ok(words)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_passkey_has_a_name_in_its_owners_words() {
        for (typed, name) in
            [("  Anna's   phone\u{a0}(work) ", "Anna's phone (work)"), ("Bu\u{308}ro @ home", "B\u{fc}ro @ home"), ("携帯 📱", "携帯 📱"), (&"ä".repeat(40), &"ä".repeat(40))]
        {
            assert_eq!(passkey(typed).as_deref(), Ok(name));
        }
    }

    #[test]
    fn nothing_in_a_name_is_hidden() {
        let why = |typed: &str| passkey(typed).unwrap_err().to_string();
        assert_eq!((why(""), why(" \u{3000} ")), ("the name must not be empty".into(), "the name must not be empty".into()));
        assert_eq!(why(&"a".repeat(41)), "the name may have at most 40 characters");
        for hidden in ["\n", "\u{7f}", "\u{200b}", "\u{202e}", "\u{ad}", "\u{feff}", "\u{e000}", "\u{378}", "\u{2028}", "\u{3164}", "\u{fe0f}", "\u{2800}", "\u{e0041}"] {
            assert_eq!(why(&format!("a{hidden}b")), "the name may not contain control characters, invisible characters or direction marks", "{hidden:?}");
        }
    }
}

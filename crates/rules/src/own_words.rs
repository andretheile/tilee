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
/// Those of every script, and the angle ones and quotation marks that look like them.
static BRACKETS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{Ps}\p{Pe}<>＜＞﹤﹥‹›«»]").unwrap());

/// What an account is called, `Anna Berg`: 1 to 40 characters. It always stands beside the account's handle, and so nothing in
/// it may look like one or like what Tilee itself says there.
pub fn account(typed: &str) -> Result<String, Unfit> {
    let name = read(typed, "name", 40)?;
    if name.contains(['@', '\u{ff20}', '\u{fe6b}']) {
        return Err(Unfit("the name may not contain \"@\": that is how handles are written".into()));
    }
    if BRACKETS.is_match(&name) {
        return Err(Unfit("the name may not contain brackets".into()));
    }
    Ok(name)
}

/// What an administrator notes about an invitation, for administrators alone: at most 80 characters, or nothing.
pub fn note(typed: &str) -> Result<Option<String>, Unfit> {
    let is_empty = text::trim(&SPACES.replace_all(typed, " ")).is_empty();
    (!is_empty).then(|| read(typed, "note", 80)).transpose()
}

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
    fn the_name_of_an_account_cannot_be_taken_for_a_handle() {
        assert_eq!(account("  Anna   Berg-O\u{2019}Neill ").as_deref(), Ok("Anna Berg-O\u{2019}Neill"));
        let why = |typed: &str| account(typed).unwrap_err().to_string();
        for typed in ["Anna @anna", "\u{ff20}anna", "anna\u{fe6b}"] {
            assert_eq!(why(typed), "the name may not contain \"@\": that is how handles are written");
        }
        for typed in ["Anna (admin)", "Anna [1]", "\u{300c}Anna\u{300d}", "<Anna>", "\u{ab}Anna"] {
            assert_eq!(why(typed), "the name may not contain brackets");
        }
        assert_eq!((why(" "), why(&"a".repeat(41))), ("the name must not be empty".into(), "the name may have at most 40 characters".into()));
    }

    #[test]
    fn a_note_may_be_anything_that_can_be_seen_or_nothing() {
        for (typed, noted) in [("", None), (" \u{3000} ", None), ("Ben  (@ben)   Cafe\u{301}", Some("Ben (@ben) Caf\u{e9}")), (&"x".repeat(80), Some(&*"x".repeat(80)))] {
            assert_eq!(note(typed).unwrap().as_deref(), noted);
        }
        for (typed, why) in
            [("line\nbreak", "the note may not contain control characters, invisible characters or direction marks"), (&"x".repeat(81), "the note may have at most 80 characters")]
        {
            assert_eq!(note(typed).unwrap_err().to_string(), why);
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

//! Plain text from someone else (a runner, an agent, a tile's author, a person) as Tilee takes it: its
//! length, one line of it cut to a length, and the named classes of the characters it may not hold or
//! that are not shown as they are.
//!
//! The classes differ, some on purpose and some for reasons nobody wrote down; each says which. A class
//! changes here for all its users at once: one that ought to differ gets a name of its own.
//!
//! The page counts and trims text as JavaScript does, so what is said here of white space and of UTF-16
//! units is JavaScript's: a text that the page takes is taken here too.

use std::borrow::Cow;
use std::fmt::Write as _;
use std::sync::LazyLock;

use icu_normalizer::{ComposingNormalizerBorrowed, DecomposingNormalizerBorrowed};
use icu_properties::CodePointMapData;
use icu_properties::props::GeneralCategory;
use regex::{Captures, Regex};

/// A text's length as a person counts it: in code points.
pub fn code_points(text: &str) -> usize {
    text.chars().count()
}

/// A text's length as JavaScript's `length` says it: in UTF-16 units.
pub fn units(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

/// The beginning of a text, at most `max` UTF-16 units of it, and never half a character.
pub fn first_units(text: &str, max: usize) -> &str {
    let mut read = 0;
    let end = text.char_indices().find(|(_, c)| {
        read += c.len_utf16();
        read > max
    });
    end.map_or(text, |(at, _)| &text[..at])
}

/// The end of a text, at most `max` UTF-16 units of it, and never half a character.
pub fn last_units(text: &str, max: usize) -> &str {
    let mut read = 0;
    let before = text.char_indices().rev().find(|(_, c)| {
        read += c.len_utf16();
        read > max
    });
    before.map_or(text, |(at, c)| &text[at + c.len_utf8()..])
}

/// The beginning of a text, at most `max` code points of it.
pub fn first(text: &str, max: usize) -> &str {
    text.char_indices().nth(max).map_or(text, |(at, _)| &text[..at])
}

/// A text of at most `max` code points: a longer one ends in `…`.
pub fn cut(text: &str, max: usize) -> Cow<'_, str> {
    if first(text, max) == text { text.into() } else { format!("{}…", first(text, max.saturating_sub(1).max(1)).trim_end_matches(is_space)).into() }
}

/// Whether each accented letter that there is as one character is written as one (NFC).
pub(crate) fn is_composed(text: &str) -> bool {
    ComposingNormalizerBorrowed::new_nfc().is_normalized(text)
}

/// A text in Unicode's form NFC, in which a letter and its accents are one character if there is one: the same text
/// typed on two devices is the same here.
pub fn composed(text: &str) -> Cow<'_, str> {
    ComposingNormalizerBorrowed::new_nfc().normalize(text)
}

/// What JavaScript takes for white space, in `trim` and in `\s`: U+FEFF is, and U+0085 is not.
pub fn is_space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

/// A text without the white space around it, as JavaScript's `trim` leaves it.
pub fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

/// A text as one line: each run of ASCII's control characters one space, trimmed, cut to `max` code points.
pub fn one_line(text: &str, max: usize) -> String {
    first(trim(&spaced(text, |c| c.is_ascii_control())), max).to_owned()
}

/// A text that somebody else wrote as one line for a person: with one space for each run of what does not show, and cut to
/// `max` code points.
pub fn line(text: &str, max: usize) -> String {
    let gone = |c: char| is_control_or_invisible(c) || is_space(c) || matches!(c, '\u{61c}' | '\u{2066}'..='\u{2069}');
    // It may be long, so it is cut roughly first.
    let line = first_units(text, max * 8).split(gone).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ");
    cut(&line, max).into_owned()
}

/// What draws nothing, changes the direction of text or cannot be shown. The braille blank is a letter for Unicode.
pub(crate) static INVISIBLE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{2800}]").unwrap());
/// One emoji of several characters. Two that draw nothing by themselves hold it together, U+FE0F and U+200D.
static EMOJI: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[0-9#*]\u{fe0f}\u{20e3}|\p{Extended_Pictographic}[\u{fe0f}\p{Emoji_Modifier}]?(?:\u{200d}\p{Extended_Pictographic}[\u{fe0f}\p{Emoji_Modifier}]?)*").unwrap()
});
static QUOTATION_MARK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\p{Quotation_Mark}").unwrap());

/// Whether something in a text does not show, so that two that look the same are not.
pub fn hides_something(text: &str) -> bool {
    INVISIBLE.is_match(text)
}

/// The same for words that people write for others, in which an emoji may be of several characters.
pub fn hides_beside_emoji(text: &str) -> bool {
    hides_something(&EMOJI.replace_all(text, |emoji: &Captures<'_>| emoji[0].replace(['\u{fe0f}', '\u{200d}'], "")))
}

/// A text by somebody else as it is quoted: on one line, with nothing in it that does not show, and without a quotation
/// mark that is not a plain one, at which a reader could take the quotation to be over.
pub fn quotable(text: &str) -> String {
    one_plain_line(&INVISIBLE.replace_all(text, " "))
}

/// The name of a file by somebody else as it is shown: the same, but what does not show leaves no space.
pub fn shown_name(name: &str) -> String {
    let lines: String = name.chars().map(|c| if is_line_break(c) { ' ' } else { c }).collect();
    one_plain_line(&INVISIBLE.replace_all(&lines, ""))
}

fn is_line_break(c: char) -> bool {
    matches!(c, '\t'..='\r' | '\u{85}' | '\u{2028}' | '\u{2029}')
}

/// A text with plain quotation marks and one space at a time.
fn one_plain_line(shown: &str) -> String {
    let plain = QUOTATION_MARK.replace_all(shown, |mark: &Captures<'_>| if matches!(&mark[0], "'" | "‘" | "’" | "‚" | "‛" | "‹" | "›" | "＇") { "'" } else { "\"" });
    plain.split(is_space).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ")
}

/// A text with one space for each run of the characters that `gone` names.
pub fn spaced(text: &str, gone: impl Fn(char) -> bool) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_run = false;
    for c in text.chars() {
        let run = gone(c);
        if !run {
            out.push(c);
        } else if !in_run {
            out.push(' ');
        }
        in_run = run;
    }
    out
}

/// The control characters (C0, DEL, C1), the line and paragraph separators (U+2028, U+2029) and the marks
/// that change the direction of text: what a text that others read in one line may not hold (a tile's
/// manifest, a gallery entry, a suggestion, a site's publish), and what an address shown in a problem loses.
pub fn is_control_or_bidi(c: char) -> bool {
    c.is_control() || matches!(c, '\u{61c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

/// A text that others wrote, for a terminal: what [`is_control_or_bidi`] is written out, as `\n`, `\r`, `\t` or `\u202e`.
pub fn visible(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '\n' | '\r' | '\t' => out.extend(c.escape_default()),
            c if is_control_or_bidi(c) => _ = write!(out, "\\u{:04x}", u32::from(c)),
            c => out.push(c),
        }
    }
    out
}

/// What a name in a tile's folder may not hold and the archive shows as `?`: [`is_control_or_bidi`] and also
/// what shows nothing, since a file's name must be read as it is.
pub fn is_hidden_in_name(c: char) -> bool {
    is_control_or_bidi(c) || matches!(c, '\u{ad}' | '\u{180e}' | '\u{200b}'..='\u{200d}' | '\u{2060}'..='\u{2065}' | '\u{feff}')
}

/// What a title from the gallery or a tile's chat shows as a space: [`is_control_or_bidi`] and the zero-width
/// U+200B to U+200D, but not U+061C. Why it leaves U+061C, the Arabic letter mark, is not known.
pub fn is_control_or_invisible(c: char) -> bool {
    c != '\u{61c}' && (is_control_or_bidi(c) || matches!(c, '\u{200b}'..='\u{200d}'))
}

/// What no text from a repository, no playbook and no title of a tile's step shows as it is: Unicode's
/// control characters, its format characters (those that change the direction of text, the invisible ones,
/// the whole block of tag characters), and the line and paragraph separators.
pub fn is_hidden(c: char) -> bool {
    matches!(
        c,
        '\0'..='\u{1f}'
            | '\u{7f}'..='\u{9f}'
            | '\u{ad}'
            | '\u{600}'..='\u{605}'
            | '\u{61c}'
            | '\u{6dd}'
            | '\u{70f}'
            | '\u{890}'..='\u{891}'
            | '\u{8e2}'
            | '\u{180e}'
            | '\u{200b}'..='\u{200f}'
            | '\u{2028}'..='\u{202e}'
            | '\u{2060}'..='\u{2064}'
            | '\u{2066}'..='\u{206f}'
            | '\u{feff}'
            | '\u{fff9}'..='\u{fffb}'
            | '\u{110bd}'
            | '\u{110cd}'
            | '\u{13430}'..='\u{1343f}'
            | '\u{1bca0}'..='\u{1bca3}'
            | '\u{1d173}'..='\u{1d17a}'
            | '\u{e0000}'..='\u{e007f}'
    )
}

/// Whether a text of several lines holds a character that does not show: [`is_hidden`], but a line feed and a
/// tab are its lines.
pub(crate) fn hides_in_lines(text: &str) -> bool {
    text.contains(|c| is_hidden(c) && !matches!(c, '\n' | '\t'))
}

/// A text of several lines with every character that does not show written as its code, `<U+202E>`: whoever reads it sees
/// that something is there, and what is a line is one.
pub fn spelled_out(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if is_hidden(c) && !matches!(c, '\n' | '\t') {
            _ = write!(out, "<U+{:04X}>", c as u32);
        } else {
            out.push(c);
        }
    }
    out
}

/// What names are put in order by, so that `Änne` stands beside `Anna` and `ben` before `Carl`: a list that people read is
/// never in the order of code points. Of names with the same letters, those without marks come first, and then those in small
/// letters. Names that are the same are told apart by whoever sorts them.
#[must_use]
pub fn in_order(name: &str) -> impl Ord + use<> {
    let spelled = DecomposingNormalizerBorrowed::new_nfkd().normalize(name);
    let is_mark = |c: &char| CodePointMapData::<GeneralCategory>::new().get(*c) == GeneralCategory::NonspacingMark;
    let small = |c: char| c.to_lowercase();
    let letters: String = spelled.chars().filter(|c| !is_mark(c)).flat_map(small).collect();
    let marked: String = spelled.chars().flat_map(small).collect();
    let capitals: Vec<bool> = spelled.chars().map(char::is_uppercase).collect();
    (letters, marked, capitals)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_is_cut_with_a_sign_that_it_goes_on() {
        assert_eq!([cut("Anna", 4), cut("Annas", 4), cut("An  nas", 5), cut("Annas", 0)], ["Anna", "Ann…", "An…", "A…"]);
    }

    #[test]
    fn what_does_not_show_is_spelled_out_and_a_line_stays_one() {
        assert_eq!(spelled_out("a\tb\r\nc\u{202e}d\u{85}\u{e0041}ä"), "a\tb<U+000D>\nc<U+202E>d<U+0085><U+E0041>ä");
        assert!(!hides_in_lines(&spelled_out("\0\u{2028}\u{feff}")));
    }

    /// The characters a class has, as ranges.
    fn ranges(class: impl Fn(char) -> bool) -> Vec<(u32, u32)> {
        let mut out: Vec<(u32, u32)> = Vec::new();
        for c in ('\0'..=char::MAX).filter(|c| class(*c)) {
            match out.last_mut() {
                Some((_, last)) if *last + 1 == c as u32 => *last = c as u32,
                _ => out.push((c as u32, c as u32)),
            }
        }
        out
    }

    #[test]
    fn counts_as_a_person_and_as_javascript_does() {
        assert_eq!((code_points("a🥛ü"), units("a🥛ü")), (3, 4));
        assert_eq!((first("a🥛ü", 2), first("a🥛ü", 9)), ("a🥛", "a🥛ü"));
        assert_eq!(["", "a", "a", "a🥛", "a🥛ü", "a🥛ü"], [0, 1, 2, 3, 4, 5].map(|max| first_units("a🥛ü", max)));
    }

    #[test]
    fn the_end_of_a_text_is_whole_characters_too() {
        assert_eq!(["", "ü", "ü", "🥛ü", "a🥛ü", "a🥛ü"], [0, 1, 2, 3, 4, 5].map(|max| last_units("a🥛ü", max)));
    }

    #[test]
    fn nothing_in_a_quoted_text_ends_the_quotation() {
        assert_eq!(quotable(" The “plug”\r\n\tsaid: «no», 'yes’\u{202e} \u{200b}\u{3164}\u{e0041}. "), r#"The "plug" said: "no", 'yes' ."#);
        assert_eq!(quotable("\n\u{2800}"), "");
    }

    #[test]
    fn a_name_loses_what_does_not_show_and_keeps_its_words() {
        assert_eq!(shown_name("week\r\n\t12 \u{202e}\u{0}re\u{200b}port\u{e0041}\u{2800}. “may”.pdf "), "week 12 report. \"may\".pdf");
        assert_eq!(shown_name("a\u{2028}b\u{85}c\u{3164}d"), "a b cd");
    }

    #[test]
    fn puts_names_in_the_order_people_expect() {
        let mut names = ["Zoë", "ben", "Änne", "Carl", "anna", "Özlem", "Åsa", "Otto"];
        names.sort_by_key(|name| in_order(name));
        assert_eq!(names, ["anna", "Änne", "Åsa", "ben", "Carl", "Otto", "Özlem", "Zoë"]);
        let mut alike = ["Bob", "bób", "BOB", "bob"];
        alike.sort_by_key(|name| in_order(name));
        assert_eq!(alike, ["bob", "Bob", "BOB", "bób"]);
    }

    #[test]
    fn trims_as_javascript_does() {
        assert_eq!(trim(" \t\r\n\u{b}\u{c}\u{a0}\u{1680}\u{2000}\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}a b\u{feff} "), "a b");
        assert_eq!(trim("\u{85}a\u{200b}"), "\u{85}a\u{200b}");
    }

    #[test]
    fn makes_one_line_of_several() {
        assert_eq!(one_line("\n one\r\n\ttwo \u{7f} three\u{85}\n", 100), "one two   three\u{85}");
        assert_eq!(one_line("🥛🥛🥛", 2), "🥛🥛");
    }

    #[test]
    fn the_classes_are_these() {
        let controls = [(0, 0x1f), (0x7f, 0x9f)];
        let with = |more: &[(u32, u32)]| [&controls, more].concat();
        assert_eq!(ranges(is_control_or_bidi), with(&[(0x61c, 0x61c), (0x200e, 0x200f), (0x2028, 0x202e), (0x2066, 0x2069)]));
        assert_eq!(ranges(is_hidden_in_name), with(&[(0xad, 0xad), (0x61c, 0x61c), (0x180e, 0x180e), (0x200b, 0x200f), (0x2028, 0x202e), (0x2060, 0x2069), (0xfeff, 0xfeff)]));
        assert_eq!(ranges(is_control_or_invisible), with(&[(0x200b, 0x200f), (0x2028, 0x202e), (0x2066, 0x2069)]));
    }

    #[test]
    fn an_emoji_hides_nothing() {
        for shows in ["Rosé, sehr hell", "❤\u{fe0f} Rose", "👩\u{1f3fd}\u{200d}🚀", "🏳\u{fe0f}\u{200d}🌈!", "3\u{fe0f}\u{20e3} colours", "🌅🌅"] {
            assert!(!hides_beside_emoji(shows), "{shows:?}");
        }
        for hidden in [
            "\u{3164}\u{3164}",
            "\u{2800}",
            "a\u{e0041}b",
            "a\u{200b}b",
            "a\u{ad}b",
            "a\nb",
            "a\u{fe0f}",
            "3\u{fe0f}",
            "a\u{200d}b",
            "🌅\u{200d}",
            "🌅\u{fe0f}\u{fe0f}",
            "\u{200d}🌅",
            "🏴\u{e0067}\u{e007f}",
        ] {
            assert!(hides_beside_emoji(hidden), "{hidden:?}");
        }
    }

    #[test]
    fn what_would_confuse_a_terminal_is_written_out() {
        assert_eq!(visible("Runs\r\n\t\u{1b}[2J \u{202e}für \u{85}„dich“"), "Runs\\r\\n\\t\\u001b[2J \\u202efür \\u0085„dich“");
    }

    #[test]
    fn a_text_of_lines_may_have_lines() {
        assert!(!hides_in_lines("one\n\ttwo"));
        for hidden in ["one\r\ntwo", "a\u{200b}b", "a\u{e0041}", "\u{feff}a"] {
            assert!(hides_in_lines(hidden), "{hidden:?}");
        }
    }
}

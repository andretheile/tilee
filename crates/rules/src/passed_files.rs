//! How large a file may be that passes between a person and their workspace. Whoever sends one keeps to these
//! limits before it goes, and whoever takes it checks them again; what it may be called is in [`crate::names`], and what
//! one is called that somebody named as they liked is here.

use icu_properties::CodePointMapData;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup};

use crate::text::composed;

/// A file that a person attaches to a message.
pub const ATTACHED_MAX_BYTES: u64 = 25 * 1024 * 1024;
pub const ATTACHED_PER_MESSAGE: usize = 5;
/// The preview of an attached picture, which the page makes, as a `data:` address.
pub const PREVIEW_MAX_CHARS: usize = 64 * 1024;
/// A file that a run or a script gives to the person.
pub const GIVEN_MAX_BYTES: u64 = 20 * 1024 * 1024;
/// A file of a tile that is published from outside.
pub const PUBLISHED_MAX_BYTES: usize = 1024 * 1024;

/// The longest name in the workspace's file space, in characters, and in bytes, of which the disk takes no more.
const STORED_MAX: usize = 100;
const STORED_MAX_BYTES: usize = 240;
/// A longer end of a name is no extension.
const EXTENSION_MAX: usize = 15;

/// The name that a file from outside has in the workspace's file space: its own, without any folder, of the letters and
/// digits of any script, with `_` in the place of whatever else was there. It never begins with a dot.
pub fn stored_name(name: &str) -> String {
    let name = composed(name);
    let mut plain = String::new();
    for c in name.rsplit(['/', '\\']).next().unwrap_or_default().chars() {
        match c {
            '.' | '_' | ' ' | '-' => plain.push(c),
            c if is_in_words(c) => plain.push(c),
            _ if plain.ends_with(GONE) => {}
            _ => plain.push(GONE),
        }
    }
    // What was left out counts as one character, however much it was, and a line of its own does not join it.
    let plain = plain.replace(GONE, "_");
    let plain = plain.trim_start_matches(['.', ' ']).trim_end_matches(' ');
    let is_extension = |end: &str| (1..=EXTENSION_MAX).contains(&end.chars().count()) && end.chars().all(is_in_words);
    let (stem, extension) = match plain.rfind('.') {
        Some(dot) if dot > 0 && is_extension(&plain[dot + 1..]) => plain.split_at(dot),
        _ => (plain, ""),
    };
    let mut stem = if stem.chars().any(is_letter_or_digit) { stem } else { "upload" };
    while stem.chars().count() + extension.chars().count() > STORED_MAX || stem.len() + extension.len() > STORED_MAX_BYTES {
        stem = stem[..stem.floor_char_boundary(stem.len() - 1)].trim_end_matches(' ');
    }
    format!("{}{extension}", if stem.is_empty() { "upload" } else { stem })
}

/// In the place of characters that no name has, until all of them are known. No name has it.
const GONE: char = '\0';

fn is_letter_or_digit(c: char) -> bool {
    let category = CodePointMapData::<GeneralCategory>::new().get(c);
    GeneralCategoryGroup::Letter.contains(category) || category == GeneralCategory::DecimalNumber
}

fn is_in_words(c: char) -> bool {
    is_letter_or_digit(c) || GeneralCategoryGroup::Mark.contains(CodePointMapData::<GeneralCategory>::new().get(c))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_from_outside_gets_a_name_that_leads_nowhere() {
        for (name, stored) in [
            ("report.csv", "report.csv"),
            ("../../etc/passwd", "passwd"),
            ("C:\\Users\\ann\\Läufe 2026.xlsx", "Läufe 2026.xlsx"),
            ("folder/", "upload"),
            (".bashrc", "bashrc"),
            (". .hidden.txt", "hidden.txt"),
            ("a..b.tar.gz", "a..b.tar.gz"),
            ("  spaced name .txt  ", "spaced name .txt"),
            ("日本語の資料.xlsx", "日本語の資料.xlsx"),
            ("हिंदी फ़ाइल.txt", "हिंदी फ़ाइल.txt"),
            ("تقرير ٢٠٢٦.pdf", "تقرير ٢٠٢٦.pdf"),
            ("Cafe\u{301}.txt", "Café.txt"),
            ("a:b*c?\"<>|.txt", "a_b_c_.txt"),
            ("a_?.txt", "a__.txt"),
            ("invoice\u{202e}fdp.exe", "invoice_fdp.exe"),
            ("nul\0byte", "nul_byte"),
            ("😀 smile.png", "_ smile.png"),
            ("", "upload"),
            ("...", "upload"),
            ("???.csv", "upload.csv"),
            (".csv", "csv"),
        ] {
            assert_eq!(stored_name(name), stored, "{name:?}");
        }
        assert_eq!(stored_name(&format!("{}.json", "a".repeat(300))), format!("{}.json", "a".repeat(95)));
        assert_eq!(stored_name(&format!("x.{}", "e".repeat(200))), format!("x.{}", "e".repeat(98)));
        assert_eq!(stored_name(&format!("{}.txt", "語".repeat(150))), format!("{}.txt", "語".repeat(78)));
    }
}

//! What a given file is called, by whoever gave it.

use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use tilee_rules::text::{code_points, first, shown_name, units};

const NAMELESS: &str = "file";
const MOST: usize = 120;
/// What is no longer than this after the last dot, with it, is how the file ends, and stays when the name is cut.
const ENDING: usize = 12;
/// What a header has to write otherwise (RFC 8187).
const WRITTEN_OTHERWISE: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'.').remove(b'_').remove(b'~');

/// The name as it is kept and shown, from one that is written as in an address: without folders, on one line, nothing in it
/// that does not show, and not hidden by a dot.
pub(crate) fn cleaned(written: &str) -> String {
    let Ok(name) = percent_decode_str(written).decode_utf8() else { return NAMELESS.to_owned() };
    let last = name.split(['/', '\\']).rfind(|part| !part.is_empty()).unwrap_or_default();
    let shown = shown_name(last);
    let name = shown.trim_start_matches([' ', '.']);
    if name.is_empty() {
        return NAMELESS.to_owned();
    }
    let (stem, ending) = match name.rfind('.') {
        Some(dot) if units(&name[dot..]) <= ENDING => name.split_at(dot),
        _ => (name, ""),
    };
    format!("{}{ending}", first(stem, MOST - code_points(ending)))
}

/// The header that has a browser save a file under its name, and never show it (RFC 6266).
pub(crate) fn to_save(name: &str) -> String {
    let plain: String = name.chars().map(|c| if matches!(c, ' '..='~') && !matches!(c, '"' | '\\' | ';') { c } else { '_' }).collect();
    format!("attachment; filename=\"{plain}\"; filename*=UTF-8''{}", utf8_percent_encode(name, WRITTEN_OTHERWISE))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_one_that_can_be_shown_and_saved() {
        for (written, name) in [
            ("week.csv", "week.csv"),
            ("..%2Fdir%2Froute%202026.gpx", "route 2026.gpx"),
            ("C%3A%5Cplans%5C", "plans"),
            ("...hidden.txt", "hidden.txt"),
            ("%22a%E2%80%AE%22.pdf", "\"a\".pdf"),
            ("a%0D%0Ab", "a b"),
            ("", "file"),
            ("%2F%2F", "file"),
            (" . . ", "file"),
            ("%FF", "file"),
            ("50%", "50%"),
        ] {
            assert_eq!(cleaned(written), name, "{written}");
        }
        assert_eq!(cleaned(&format!("{}.csv", "x".repeat(1000))), format!("{}.csv", "x".repeat(116)));
        assert_eq!(cleaned(&format!("a.{}", "x".repeat(1000))), format!("a.{}", "x".repeat(118)));
        assert_eq!(cleaned(&"ü".repeat(121)), "ü".repeat(120));
    }

    #[test]
    fn a_header_holds_any_name() {
        assert_eq!(to_save("route 2026.gpx"), "attachment; filename=\"route 2026.gpx\"; filename*=UTF-8''route%202026.gpx");
        assert_eq!(to_save("Größe \"a;b\\'(1)*.pdf"), "attachment; filename=\"Gr__e _a_b_'(1)*.pdf\"; filename*=UTF-8''Gr%C3%B6%C3%9Fe%20%22a%3Bb%5C%27%281%29%2A.pdf");
    }
}

//! The text of a tile that gets a vector: its title and description, the words a person sees on it, and the
//! start of its scripts, in this order. Measured, that much finds the right tiles, and more of the code
//! matches wrong ones.

use aws_lc_rs::digest::{SHA256, digest};

use crate::page;

/// The version of the preparation. It is part of what a vector is stored under, so that every tile gets a
/// new one when it changes: change it with everything here and in `page` that changes a text.
pub const PREPARATION: &str = "p3";

/// About 800 tokens of the model (code takes about three characters for one, prose four). Well inside what
/// the service takes, and short enough that a search waits behind one for about a second at most.
const MOST: usize = 2400;
const TITLE: usize = 200;
const DESCRIPTION: usize = 2000;
/// What is read of a page.
const PAGE: usize = 1024 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub struct Prepared {
    /// As the model gets it.
    pub text: String,
    /// Another one for another text, and for another version of the preparation.
    pub hash: String,
}

/// Prepares a tile's text from what its `widget.json` says and its `index.html`, for whatever stands in them.
pub fn prepare(name: &str, title: &str, description: &str, page: &str) -> Prepared {
    let title = Some(one_line(title, TITLE)).filter(|title| !title.is_empty()).unwrap_or_else(|| name.to_owned());
    let (seen, code) = page::read(&page[..page.floor_char_boundary(PAGE)]);
    let mut lines = vec![one_line(description, DESCRIPTION), seen.join(" · ")];
    lines.extend(code);
    let text = document(&title, &whole_lines(&lines));
    let hash = digest(&SHA256, format!("{PREPARATION}\n{text}").as_bytes());
    Prepared { hash: hash.as_ref().iter().map(|byte| format!("{byte:02x}")).collect(), text }
}

/// A text with a title in the form that the model wants for one.
pub fn document(title: &str, text: &str) -> String {
    format!("title: {} | text: {text}", title.replace('|', "/"))
}

/// As many of the first lines as there is room for. The first is cut if it alone takes more.
fn whole_lines(lines: &[String]) -> String {
    let mut text = String::new();
    let mut room = MOST;
    for line in lines.iter().filter(|line| !line.is_empty()) {
        let length = line.chars().count() + usize::from(!text.is_empty());
        if length > room {
            if text.is_empty() {
                text = cut(line, MOST).to_owned();
            }
            break;
        }
        room -= length;
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(line);
    }
    text
}

/// The text with every run of white space and control characters as one space, cut to `most` characters.
pub fn one_line(text: &str, most: usize) -> String {
    let words = text.split(|c: char| c.is_whitespace() || c.is_control() || c == '\u{feff}').filter(|word| !word.is_empty());
    let mut line = String::new();
    for word in words {
        if !line.is_empty() {
            line.push(' ');
        }
        line.push_str(word);
    }
    line.truncate(cut(&line, most).len());
    line
}

/// The first `most` characters.
pub fn cut(text: &str, most: usize) -> &str {
    text.char_indices().nth(most).map_or(text, |(at, _)| &text[..at])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_first_what_the_tile_is_then_what_is_seen_then_its_code() {
        let page = "<!doctype html><head><style>body { color: red }</style></head>
            <h2>Next departures</h2><input placeholder=\"Search a station\">
            <script>// From the stop, every minute\nconst empty = 'No trains right now';</script>";
        let prepared = prepare("trains", " S-Bahn |\n departures ", "The next\ttrains", page);
        assert_eq!(
            prepared.text,
            "title: S-Bahn / departures | text: The next trains\n\
             No trains right now · Search a station · Next departures\n\
             // From the stop, every minute\nconst empty = 'No trains right now';"
        );
        // Without a title the name is one, and a site has no page.
        assert_eq!(prepare("site", " ", "Our dashboard", "").text, "title: site | text: Our dashboard");
        assert_eq!(prepare("site", "", "", "").text, "title: site | text: ");
    }

    #[test]
    fn is_cut_at_the_end_of_a_line() {
        let line = |i| format!("const value{i} = compute({i}); // ä step");
        let script = (0..2000).map(line).collect::<Vec<_>>().join("\n");
        let text = prepare("long", "", "", &format!("<script>{script}</script>")).text;
        let text = text.strip_prefix("title: long | text: ").unwrap();
        let lines: Vec<_> = text.lines().map(str::to_owned).collect();
        assert_eq!(lines, (0..lines.len()).map(line).collect::<Vec<_>>());
        assert!((MOST - 60..=MOST).contains(&text.chars().count()));
        assert_eq!(whole_lines(&["ä".repeat(MOST + 1), "b".to_owned()]), "ä".repeat(MOST));
        assert_eq!(whole_lines(&["a".repeat(MOST), "b".to_owned()]), "a".repeat(MOST));
    }

    #[test]
    fn the_hash_is_that_of_the_text() {
        let hash = |title, page| prepare("a", title, "", page).hash;
        assert_eq!(hash("A", "<p>Text</p>"), hash("A", "<style>p {}</style><p>Text</p>"));
        assert_ne!(hash("A", "<p>Text</p>"), hash("B", "<p>Text</p>"));
        assert_eq!(hash("A", "").len(), 64);
    }

    #[test]
    fn takes_whatever_stands_in_a_page() {
        let pieces = [
            "<",
            ">",
            "<script",
            "<script>",
            "</script>",
            "<style>",
            "</style >",
            "<!--",
            "-->",
            "<path",
            "'",
            "\"",
            "`",
            "\\",
            "${",
            "}",
            "&#xD800;",
            "&#0;",
            "&uuml;",
            "title=\"",
            "\n",
            "\r\n",
            " ",
            "\0",
            "\u{feff}",
            "ä",
            "😀",
            "two words",
            "data:a/b,",
            "1,",
            "'a', ",
        ];
        let mut state = 7_u64;
        let mut below = |most: usize| {
            state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            usize::try_from(state >> 33).unwrap() % most
        };
        for _ in 0..20_000 {
            let page: String = (0..below(24)).map(|_| pieces[below(pieces.len())]).collect();
            let prepared = prepare("a", &page, &page, &page);
            assert!(prepared.text.chars().count() <= MOST + TITLE + 20, "{page:?}");
        }
        // Read up to 1 MB of it, which may end inside a character.
        prepare("a", "", "", &"😀".repeat(PAGE / 4 + 1));
        prepare("a", "", "", &format!("a{}", "😀".repeat(PAGE / 4)));
    }
}

//! The SDK in a tile's document: the script that gives the tile its `board`.

use std::collections::BTreeMap;
use std::ops::Range;
use std::sync::LazyLock;

use serde::Serialize;
use tilee_rules::Language;
use tilee_rules::text::is_space;

use crate::{Tile, inside_a_script};

/// Where the settings of one document go in the script.
const SETTINGS: &str = "__BOARD_SDK_CONFIG__";

const SOURCE: &str = include_str!("sdk/widget-sdk.js");

/// The script before and after its settings. Every tile carries it, so it goes out without its comment lines, and
/// without what only a tile with pages, menus or windows of its own needs.
static SCRIPT: LazyLock<(String, String)> = LazyLock::new(|| around_settings(&without_pages(SOURCE)));

/// The same with everything, for a tile that names one of the [`PARTS`].
static SCRIPT_WITH_PAGES: LazyLock<(String, String)> = LazyLock::new(|| around_settings(SOURCE));

/// What a page has in it that uses the part of the script for pages, menus and windows: its classes, of which `t-menu`
/// is nothing without `t-app`, and `board.notice`. A page that has such a word for another reason gets the part too.
const PARTS: [&str; 7] = ["t-app", "t-tabs", "t-switch", "t-popup", "t-dialog", "t-actions", "notice"];

fn around_settings(script: &str) -> (String, String) {
    let script = without_comment_lines(script);
    let (before, after) = script.split_once(SETTINGS).expect("the SDK has a place for its settings");
    (before.to_owned(), after.to_owned())
}

/// The script without what stands between its lines `<pages>` and `</pages>`.
fn without_pages(script: &str) -> String {
    let mut is_of_pages = false;
    let kept = script.split_inclusive('\n').filter(|line| match line.trim() {
        "/* <pages> */" => {
            is_of_pages = true;
            false
        }
        "/* </pages> */" => {
            is_of_pages = false;
            false
        }
        _ => !is_of_pages,
    });
    kept.collect()
}

/// The script that a page needs.
fn script_for(page: &str) -> &'static (String, String) {
    if PARTS.iter().any(|part| page.contains(part)) { &SCRIPT_WITH_PAGES } else { &SCRIPT }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Settings<'a, Theme> {
    name: &'a str,
    /// Where the board is, whose messages alone the SDK takes.
    shell_origin: &'a str,
    theme: &'a Theme,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pictures: &'a BTreeMap<String, String>,
    /// The SDK reads the whole locale from the document's address.
    #[serde(skip_serializing_if = "Option::is_none")]
    lang: Option<Language>,
    /// So that the tile is drawn in the look at once.
    #[serde(skip_serializing_if = "str::is_empty")]
    look: &'a str,
}

/// What the SDK is told about a tile, as it stands in the script.
pub(super) fn settings<Theme: Serialize>(board_origin: &str, tile: &Tile<Theme>) -> String {
    let settings = Settings { name: tile.name, shell_origin: board_origin, theme: tile.theme, pictures: tile.pictures, lang: tile.language, look: tile.look };
    inside_a_script(&serde_json::to_string(&settings).expect("a theme is plain JSON"))
}

/// The page with the SDK where it runs before every other script: right after `<head>`, or before the first element
/// where a page has none.
pub(super) fn put_into(page: &str, settings: &str) -> String {
    let (before, after) = script_for(page);
    let (start, rest) = page.split_at(start(page));
    [start, "<script data-board-sdk>", before, settings, after, "</script>", rest].concat()
}

/// Where the first script of a page can stand. Comments are passed over, so that one with a script in it cannot
/// swallow the SDK.
fn start(page: &str) -> usize {
    let mut rest = page.strip_prefix('\u{feff}').unwrap_or(page);
    rest = after_prologue(rest);
    if is_open(rest, "<html") {
        rest = after_prologue(after(rest, ">"));
    }
    if is_open(rest, "<head") {
        rest = after(rest, ">");
    }
    page.len() - rest.len()
}

/// What follows white space, comments, a doctype and processing instructions.
fn after_prologue(page: &str) -> &str {
    let mut rest = page;
    loop {
        rest = rest.trim_start_matches(is_space);
        if let Some(comment) = rest.strip_prefix("<!--") {
            rest = after(comment, "-->");
        } else if rest.starts_with("<!") || rest.starts_with("<?") {
            rest = after(rest, ">");
        } else {
            return rest;
        }
    }
}

fn is_open(page: &str, tag: &str) -> bool {
    page.get(..tag.len()).is_some_and(|name| name.eq_ignore_ascii_case(tag)) && page[tag.len()..].starts_with(|c| c == '>' || c == '/' || is_space(c))
}

/// What follows the first `end`, or nothing.
fn after<'a>(text: &'a str, end: &str) -> &'a str {
    text.split_once(end).map_or("", |(_, rest)| rest)
}

/// A script without the comments that stand alone on their lines, and without these lines. A comment after code
/// stays. Strings, templates and regular expressions are read through, so what only looks like a comment in one
/// of them stays too.
fn without_comment_lines(script: &str) -> String {
    let mut reader = Reader { script: script.as_bytes(), at: 0, after_value: false, comments: Vec::new() };
    reader.code(false);
    let mut out = String::with_capacity(script.len());
    let mut kept = 0;
    for comment in reader.comments {
        let line = script[..comment.start].rfind('\n').map_or(0, |at| at + 1);
        let end = script[comment.end..].find('\n').map_or(script.len(), |at| comment.end + at + 1);
        let alone = [line..comment.start, comment.end..end].into_iter().all(|around| script[around].chars().all(is_space));
        // Two comments may stand on one line, of which the first is not alone.
        if alone && line >= kept {
            out.push_str(&script[kept..line]);
            kept = end;
        }
    }
    out.push_str(&script[kept..]);
    out
}

/// Reads JavaScript as far as it takes to tell a comment from what looks like one.
struct Reader<'a> {
    script: &'a [u8],
    at: usize,
    /// Whether what was read last ends a value, so that a `/` divides it and begins no regular expression.
    after_value: bool,
    comments: Vec<Range<usize>>,
}

/// Words that end no value.
const NO_VALUES: [&[u8]; 14] = [b"return", b"typeof", b"instanceof", b"in", b"of", b"new", b"delete", b"void", b"throw", b"case", b"do", b"else", b"yield", b"await"];

impl Reader<'_> {
    /// Reads to the end, or within a template to the `}` that closes its `${`.
    fn code(&mut self, in_template: bool) {
        let mut open = 0;
        while let Some(&b) = self.script.get(self.at) {
            let start = self.at;
            if self.is_at(b"//") {
                self.pass_until(b"\n");
                self.comments.push(start..self.at);
                continue;
            }
            if self.is_at(b"/*") {
                self.at += 2;
                self.pass_until(b"*/");
                self.at = (self.at + 2).min(self.script.len());
                self.comments.push(start..self.at);
                continue;
            }
            match b {
                b'"' | b'\'' => self.literal(b),
                b'/' if !self.after_value => self.literal(b),
                b'`' => self.template(),
                b if is_of_a_word(b) => {
                    self.at += self.script[start..].iter().take_while(|b| is_of_a_word(**b)).count();
                    self.after_value = !NO_VALUES.contains(&&self.script[start..self.at]);
                }
                b if b.is_ascii_whitespace() => self.at += 1,
                b => {
                    self.at += 1;
                    match b {
                        b'{' => open += 1,
                        b'}' if in_template && open == 0 => return,
                        b'}' => open -= 1,
                        _ => {}
                    }
                    self.after_value = !b"(,=:[!&|?{};+-*%<>~^".contains(&b);
                }
            }
        }
    }

    /// Reads a string or a regular expression, from the sign that opens it to the one that closes it, or to the
    /// end of the line.
    fn literal(&mut self, sign: u8) {
        let mut in_class = false;
        self.at += 1;
        while let Some(&b) = self.script.get(self.at).filter(|b| **b != b'\n') {
            self.at += if b == b'\\' { 2 } else { 1 };
            match b {
                b'[' => in_class = sign == b'/',
                b']' => in_class = false,
                b if b == sign && !in_class => break,
                _ => {}
            }
        }
        self.after_value = true;
    }

    fn template(&mut self) {
        self.at += 1;
        while let Some(&b) = self.script.get(self.at) {
            if self.is_at(b"${") {
                self.at += 2;
                self.after_value = false;
                self.code(true);
                continue;
            }
            self.at += if b == b'\\' { 2 } else { 1 };
            if b == b'`' {
                break;
            }
        }
        self.after_value = true;
    }

    fn is_at(&self, text: &[u8]) -> bool {
        self.script.get(self.at..).is_some_and(|rest| rest.starts_with(text))
    }

    /// Goes to the next `end`, or to the end of the script.
    fn pass_until(&mut self, end: &[u8]) {
        while self.at < self.script.len() && !self.is_at(end) {
            self.at += 1;
        }
    }
}

fn is_of_a_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'$')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with(page: &str) -> String {
        let (before, after) = &*SCRIPT;
        put_into(page, "{}").replace(&format!("<script data-board-sdk>{before}{{}}{after}</script>"), "|")
    }

    #[test]
    fn the_sdk_runs_before_every_script_of_a_page() {
        for (page, is) in [
            ("<!doctype html><html lang=en><head><script></script></head>", "<!doctype html><html lang=en><head>|<script></script></head>"),
            ("<!DOCTYPE html>\n<HTML>\n<HEAD >\n<title>", "<!DOCTYPE html>\n<HTML>\n<HEAD >|\n<title>"),
            ("\u{feff}<!-- <head><script> --><script></script>", "\u{feff}<!-- <head><script> -->|<script></script>"),
            ("<header><script></script></header>", "|<header><script></script></header>"),
            ("<!doctype html><html><!-- a --><p>é</p>", "<!doctype html><html><!-- a -->|<p>é</p>"),
            ("<!-- never closed <script></script>", "<!-- never closed <script></script>|"),
            ("", "|"),
        ] {
            assert_eq!(with(page), is);
        }
    }

    #[test]
    fn nothing_in_the_script_ends_its_element() {
        let (before, after) = &*SCRIPT_WITH_PAGES;
        let script = format!("{before}{after}").to_ascii_lowercase();
        assert!(!script.contains("</script") && !script.contains("<!--") && !script.contains(&SETTINGS.to_ascii_lowercase()));
        let pictures = BTreeMap::new();
        let tile = Tile { name: "</script><b>", page: "", language: None, theme: &"\u{2028}&", look: "", pictures: &pictures, lacks_scripts: false };
        assert_eq!(settings("https://board.example", &tile), r#"{"name":"\u003c/script\u003e\u003cb\u003e","shellOrigin":"https://board.example","theme":"\u2028\u0026"}"#);
    }

    /// A little over what it has. Every tile carries it, so to let it grow is a decision. The last one was for the blank form of an
    /// empty tile (t-blank), and took 250 bytes as it is sent.
    #[test]
    fn the_script_has_at_most_so_many_bytes() {
        let (before, after) = &*SCRIPT;
        let bytes = before.len() + SETTINGS.len() + after.len();
        assert!(bytes <= 63_300, "{bytes}");
    }

    /// And so is what the few with pages carry beside it.
    #[test]
    fn only_a_page_that_uses_them_gets_the_parts_for_pages() {
        let bytes = |page: &str| put_into(page, "{}").len() - page.len();
        let without = bytes("<p class=\"t-lead\">Hello</p>");
        for page in ["<div class=\"t-app\"></div>", "<div popover class='t-popup'></div>", "<script>board.notice('Saved');</script>", "<script>const { notice } = board;</script>"]
        {
            let more = bytes(page) - without;
            assert!((10_000..=18_500).contains(&more), "{page}: {more}");
        }
        let (before, after) = &*SCRIPT;
        let script = format!("{before}{after}");
        for part in ["pages>", "t-menu", "t-popup", "--t-raised", "onPage", "function openMenu", "leadsTo"] {
            assert!(!script.contains(part) && SOURCE.contains(part), "{part}");
        }
    }

    #[test]
    fn the_script_is_the_file_without_lines_of_comments() {
        let (before, after) = &*SCRIPT_WITH_PAGES;
        let script = format!("{before}{SETTINGS}{after}");
        let mut left = script.lines().peekable();
        let gone: Vec<_> = SOURCE.lines().filter(|line| left.next_if_eq(line).is_none()).map(str::trim).collect();
        assert_eq!(left.next(), None);
        let mut in_block = false;
        for line in &gone {
            let begins = line.starts_with("/*");
            assert!(in_block || begins || line.starts_with("//"), "{line}");
            in_block = (in_block || begins) && !line.ends_with("*/");
        }
        assert!(gone.len() > 200 && !in_block);
        // The lines of a template read like comments, and are the CSS that every tile gets.
        let css = |text: &str| text[text.find("var BASE_CSS = `").unwrap()..text.find("}`;").unwrap()].to_owned();
        assert_eq!(css(&script), css(SOURCE));
        assert!(css(SOURCE).lines().any(|line| line.trim_start().starts_with("/* A list that scrolls fades out")));
    }

    #[test]
    fn what_only_looks_like_a_comment_stays() {
        let script = r#"// gone
var a = "x // kept";
  /* gone,
     too */
var b = `line
// kept in the template ${ {c: 1}.c /* stays: after code */ }
/* kept */`;
var r = /\/\/ [/*]/g; // stays: after code
var d = 4 / 2; /** a block after code */
/* one */ /* and another on its line */
"#;
        let kept: Vec<_> = script.lines().filter(|line| !["// gone", "  /* gone,", "     too */"].contains(line)).collect();
        assert_eq!(without_comment_lines(script), kept.join("\n") + "\n");
    }
}

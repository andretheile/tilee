//! A playbook: `playbooks/<tile>.md` of a workspace, the text that tells a person's assistant how to work with one tile.
//!
//! It is plain text with a plain part of Markdown, so that the person and a reviewer read exactly what the assistant
//! reads: nothing is hidden and nothing looks like something else, and there is no address, no mail address and nothing
//! shaped like a key in it.
//!
//! `bin/board check` in a workspace has these rules once more for the builder, with the same words.

use std::sync::LazyLock;

use regex::Regex;

use crate::private_text;
use crate::text::{is_composed, is_hidden, is_space};

/// A playbook has at most so many bytes. A larger file is taken for none.
pub const MAX_BYTES: usize = 12_000;
const MAX_LINES: usize = 300;
/// In code points.
const MAX_LINE: usize = 400;
/// As many problems of one text are enough to mend it by.
const MAX_PROBLEMS: usize = 100;

/// What is wrong with a playbook.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Problem {
    /// The line, from 1, unless it is the whole file.
    pub line: Option<usize>,
    pub fault: Fault,
}

/// What is wrong, and as a text also what to write instead.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Fault {
    #[error("the playbook is empty: write how the assistant works with the tile, or delete the file")]
    Empty,
    #[error("the playbook has {0} bytes, at most {MAX_BYTES}: shorten it to your own summary of how to work with the tile")]
    TooLarge(usize),
    #[error("the playbook has {0} lines, at most {MAX_LINES}: shorten it")]
    TooManyLines(usize),
    #[error("the playbook does not end with a line feed: end its last line with one")]
    NoFinalLineFeed,

    #[error("the line has {0} characters, at most {MAX_LINE}: break it into shorter lines")]
    LineTooLong(usize),
    #[error("the line ends with a carriage return (CR): save the file with line feeds (LF) only")]
    CarriageReturn,
    #[error("the line is not in composed form (NFC): write each accented letter as one character")]
    NotComposed,

    #[error("a tab: indent with spaces")]
    Tab,
    #[error("a character that does not show as itself ({}: a control, an invisible character or one that changes the direction of text): delete it", code(*.0))]
    Hidden(char),
    #[error("a space other than the ordinary one ({}): write an ordinary space", code(*.0))]
    Space(char),
    #[error("a variation selector ({}): delete it and keep the character before it", code(*.0))]
    VariationSelector(char),
    #[error("a code point that is no printable character ({}): delete it", code(*.0))]
    NoCharacter(char),

    #[error("a block fenced with ~~~: fence it with ``` instead")]
    FencedWithTildes,
    #[error("a fenced block that is never closed: end it with a line of ```")]
    FenceOpen,
    #[error("a code span that does not close on its line: close it with as many backticks as opened it")]
    CodeOpen,
    #[error("a character that is not ASCII inside backticks: write commands and names in ASCII only, so that none can be a look-alike")]
    CodeNotAscii,

    #[error(r#"HTML or a comment ("<" before a letter, "/", "!" or "?"): write plain text; for "less than" write the words"#)]
    Html,
    #[error("an HTML entity such as &amp;: write the character itself")]
    Entity,
    #[error(r#"an image ("!["): a playbook is text only"#)]
    Image,
    #[error(r#"a link ("[text](...)"): write the text alone"#)]
    Link,
    #[error(r#"a link reference ("[name]: ..."): write the text alone"#)]
    Reference,
    #[error("an address (such as https://, www., mailto: or data:): a playbook names no address; say what the tile or its project does instead")]
    Address,
    #[error("an email address: leave it out")]
    Email,
    #[error("something shaped like a key or a token (or a run of 32 letters and digits): leave it out; a secret is entered on the board page")]
    Key,
}

/// Everything that is wrong with a playbook's text, in the order of its lines and each fault once a line. A text with
/// none may be a playbook.
pub fn problems(text: &str) -> Vec<Problem> {
    let of_all = |fault| vec![Problem { line: None, fault }];
    if text.is_empty() {
        return of_all(Fault::Empty);
    }
    if text.len() > MAX_BYTES {
        return of_all(Fault::TooLarge(text.len()));
    }
    let mut found = Found(Vec::new());
    let body = text.strip_suffix('\n');
    if body.is_none() {
        found.add(None, Fault::NoFinalLineFeed);
    }
    let lines: Vec<&str> = body.unwrap_or(text).split('\n').collect();
    if lines.len() > MAX_LINES {
        found.add(None, Fault::TooManyLines(lines.len()));
    }
    let mut fence: Option<Fence> = None;
    for (number, line) in (1..).zip(lines) {
        let mut add = |fault| found.add(Some(number), fault);
        check_characters(line, &mut add);
        check_private(line, &mut add);
        match &fence {
            Some(open) if open.is_closed_by(line) => fence = None,
            Some(_) => check_code(line, &mut add),
            None => match Fence::opened_by(line, number) {
                Some(open) => {
                    fence = Some(open);
                    check_code(line, &mut add);
                }
                None => check_markdown(line, &mut add),
            },
        }
    }
    if let Some(open) = fence {
        found.add(Some(open.line), Fault::FenceOpen);
    }
    found.0.sort_by_key(|problem| problem.line);
    found.0
}

struct Found(Vec<Problem>);

impl Found {
    fn add(&mut self, line: Option<usize>, fault: Fault) {
        let is_same = |problem: &Problem| problem.line == line && std::mem::discriminant(&problem.fault) == std::mem::discriminant(&fault);
        // What is known of a line is at the end.
        if self.0.len() < MAX_PROBLEMS && !self.0.iter().rev().take_while(|problem| problem.line == line).any(is_same) {
            self.0.push(Problem { line, fault });
        }
    }
}

fn check_characters(line: &str, add: &mut impl FnMut(Fault)) {
    if line.ends_with('\r') {
        add(Fault::CarriageReturn);
    }
    let length = line.chars().count();
    if length > MAX_LINE {
        add(Fault::LineTooLong(length));
    }
    if !is_composed(line) {
        add(Fault::NotComposed);
    }
    line.chars().filter_map(character).for_each(add);
}

/// Why a character may not be in a playbook. A carriage return is the line's own fault.
fn character(c: char) -> Option<Fault> {
    match c {
        '\t' => Some(Fault::Tab),
        ' '..='~' | '\r' => None,
        c if is_hidden(c) => Some(Fault::Hidden(c)),
        // They fill a place and show nothing, though Unicode does not count them among the invisible ones.
        '\u{34f}' | '\u{115f}' | '\u{1160}' | '\u{3164}' | '\u{ffa0}' => Some(Fault::Hidden(c)),
        c if c.is_whitespace() => Some(Fault::Space(c)),
        '\u{180b}'..='\u{180d}' | '\u{180f}' | '\u{fe00}'..='\u{fe0f}' | '\u{e0100}'..='\u{e01ef}' => Some(Fault::VariationSelector(c)),
        // For private use, and what is no character on any plane.
        '\u{e000}'..='\u{f8ff}' | '\u{fdd0}'..='\u{fdef}' | '\u{f0000}'..='\u{10ffff}' => Some(Fault::NoCharacter(c)),
        c if c as u32 & 0xfffe == 0xfffe => Some(Fault::NoCharacter(c)),
        _ => None,
    }
}

/// `U+200B`
fn code(c: char) -> String {
    format!("U+{:04X}", c as u32)
}

/// What nothing in a playbook may be, code included.
fn check_private(line: &str, add: &mut impl FnMut(Fault)) {
    if ADDRESS.is_match(line) {
        add(Fault::Address);
    }
    if private_text::emails(line).next().is_some() {
        add(Fault::Email);
    }
    if private_text::keys(line).next().is_some() {
        add(Fault::Key);
    }
}

/// `data:` and `file:` are one only right before something, so that "its data: ..." stays a sentence.
static ADDRESS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i-u:[a-z][a-z0-9+.-]*://|\bwww\.|\bmailto:|\bjavascript:)|(?i-u:\b(?:data|file):)[^\s\x{feff}]").unwrap());

fn check_code(code: &str, add: &mut impl FnMut(Fault)) {
    if !code.is_ascii() {
        add(Fault::CodeNotAscii);
    }
}

/// A block of code between lines of backticks.
struct Fence {
    line: usize,
    width: usize,
}

impl Fence {
    fn opened_by(line: &str, number: usize) -> Option<Self> {
        let (width, _) = marks(line, '`')?;
        Some(Self { line: number, width })
    }

    fn is_closed_by(&self, line: &str) -> bool {
        marks(line, '`').is_some_and(|(width, after)| width >= self.width && after.chars().all(is_space))
    }
}

/// The marks of a fence at the beginning of a line, at least three after at most three spaces, and what is after them.
fn marks(line: &str, mark: char) -> Option<(usize, &str)> {
    let text = line.trim_start_matches(' ');
    let after = text.trim_start_matches(mark);
    let width = text.len() - after.len();
    (line.len() - text.len() <= 3 && width >= 3).then_some((width, after))
}

/// A line outside a block of code: what is no plain Markdown in it, and its spans of code.
fn check_markdown(line: &str, add: &mut impl FnMut(Fault)) {
    if marks(line, '~').is_some() {
        add(Fault::FencedWithTildes);
    }
    let begins_as_reference =
        line.trim_start_matches(is_space).strip_prefix('[').and_then(|name| name.split_once(']')).is_some_and(|(name, after)| !name.is_empty() && after.starts_with(':'));
    if begins_as_reference {
        add(Fault::Reference);
    }
    let mut outside = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(tick) = rest.find('`') {
        outside.push_str(&rest[..tick]);
        // So that what is on both sides of a span does not read as one.
        outside.push(' ');
        let opened = &rest[tick..];
        let code = opened.trim_start_matches('`');
        let ticks = &opened[..opened.len() - code.len()];
        rest = "";
        match find_run(code, ticks) {
            Some(end) => {
                check_code(&code[..end], add);
                rest = &code[end + ticks.len()..];
            }
            None => add(Fault::CodeOpen),
        }
    }
    outside.push_str(rest);
    let begins = |mark: char, next: fn(u8) -> bool| outside.match_indices(mark).any(|(at, _)| outside.as_bytes().get(at + 1).copied().is_some_and(next));
    if begins('<', |b| b.is_ascii_alphabetic() || b"/!?".contains(&b)) {
        add(Fault::Html);
    }
    if ENTITY.is_match(&outside) {
        add(Fault::Entity);
    }
    if outside.contains("![") {
        add(Fault::Image);
    }
    if outside.contains("](") {
        add(Fault::Link);
    }
}

static ENTITY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"&(?:[A-Za-z][A-Za-z0-9]*;|#[0-9]+|#[xX][0-9A-Fa-f]+)").unwrap());

/// Where a run of exactly these backticks begins.
fn find_run(text: &str, ticks: &str) -> Option<usize> {
    let mut from = 0;
    while let Some(at) = text[from..].find('`').map(|at| from + at) {
        let run = text[at..].bytes().take_while(|b| *b == b'`').count();
        if run == ticks.len() {
            return Some(at);
        }
        from = at + run;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(text: &str) -> Vec<(Option<usize>, Fault)> {
        problems(text).into_iter().map(|problem| (problem.line, problem.fault)).collect()
    }

    /// The faults of one line in a playbook that has no other.
    fn of_line(line: &str) -> Vec<Fault> {
        problems(&format!("# Steps\n\n{line}\n")).into_iter().map(|problem| problem.fault).collect()
    }

    #[test]
    fn plain_text_with_code_may_be_one() {
        let text = [
            "# Steps",
            "",
            "The tile shows the steps of each day, from the table `steps_daily` (day, steps, goal).",
            "",
            "- Ask with `bin/board db query \"select day, steps from steps_daily order by day desc limit 7\"`.",
            "1. Its data: `{ \"today\": number, \"goal\": number }`.",
            "",
            "Ein Schritt zählt erst ab 0,5 Sekunden, 5 < 7 & 3 > 2, 5<6. The file: steps.csv. Uses `chart.js@4.4.1`.",
            "Run `bin/board data get <widget>` and `a && b`; see `[x](y)`. Use ``a ` b`` here, then café.",
            "Шаги, 歩数, خطوات, \u{1f3c3}, `steps_daily_summary_with_the_goals_of_the_week`",
            "```",
            "stepper-summary --days 30 <date> &amp; ![a](b)",
            "[x]: y",
            "```",
            "",
        ];
        assert_eq!(problems(&text.join("\n")), []);
    }

    #[test]
    fn its_size_has_bounds() {
        assert_eq!(found(""), [(None, Fault::Empty)]);
        assert_eq!(found(&"a".repeat(MAX_BYTES + 1)), [(None, Fault::TooLarge(MAX_BYTES + 1))]);
        assert_eq!(found(&format!("{}\n", "a".repeat(MAX_BYTES - 1))), [(Some(1), Fault::LineTooLong(MAX_BYTES - 1))]);
        assert_eq!(found(&format!("{}\n", "ä".repeat(400))), [], "characters are counted, not bytes");
        assert_eq!(found(&format!("ok\n{}\n", "ä".repeat(401))), [(Some(2), Fault::LineTooLong(401))]);
        assert_eq!(found(&"-\n".repeat(300)), []);
        assert_eq!(found(&"-\n".repeat(301)), [(None, Fault::TooManyLines(301))]);
    }

    #[test]
    fn its_lines_end_with_line_feeds() {
        assert_eq!(found("# Steps"), [(None, Fault::NoFinalLineFeed)]);
        assert_eq!(found("# Steps\r\nMore\r\n"), [(Some(1), Fault::CarriageReturn), (Some(2), Fault::CarriageReturn)]);
        assert_eq!(of_line("Cafe\u{301} au lait"), [Fault::NotComposed]);
        assert_eq!(of_line("Café au lait"), []);
    }

    #[test]
    fn every_character_shows_as_itself() {
        let hidden = "\u{7}\u{7f}\u{85}\u{202e}\u{2066}\u{61c}\u{2028}\u{ad}\u{34f}\u{115f}\u{1160}\u{180e}\u{200b}\u{200c}\u{200d}\u{2060}\u{2064}\u{3164}\u{feff}\u{ffa0}\u{e0041}\u{e007f}";
        for c in hidden.chars() {
            assert_eq!(of_line(&format!("Steps{c}here")), [Fault::Hidden(c)], "{c:?}");
        }
        for c in ['\u{a0}', '\u{2009}', '\u{202f}', '\u{3000}'] {
            assert_eq!(character(c), Some(Fault::Space(c)), "{c:?}");
        }
        for c in ['\u{fe0f}', '\u{e0100}'] {
            assert_eq!(of_line(&format!("Steps{c}here")), [Fault::VariationSelector(c)], "{c:?}");
        }
        for c in ['\u{e000}', '\u{f0000}', '\u{10fffd}', '\u{fdd0}', '\u{fffe}', '\u{1ffff}'] {
            assert_eq!(of_line(&format!("Steps{c}here")), [Fault::NoCharacter(c)], "{c:?}");
        }
        assert_eq!(of_line("a\tb"), [Fault::Tab]);
        assert!(Fault::Hidden('\u{7}').to_string().contains("(U+0007: a control,"));
        assert!(Fault::VariationSelector('\u{e0100}').to_string().contains("(U+E0100)"));
    }

    #[test]
    fn code_is_ascii_and_closed() {
        assert_eq!(of_line("Run `stepper-ѕummary`."), [Fault::CodeNotAscii], "a Cyrillic s");
        assert_eq!(found("```\nstepper-summаry\n```\n"), [(Some(2), Fault::CodeNotAscii)]);
        assert_eq!(found("```bash é\nx\n```\n"), [(Some(1), Fault::CodeNotAscii)]);
        assert_eq!(of_line("Run `stepper"), [Fault::CodeOpen]);
        assert_eq!(found("x\n````\n```\n"), [(Some(2), Fault::FenceOpen)]);
        assert_eq!(found("~~~\nx\n~~~\n"), [(Some(1), Fault::FencedWithTildes), (Some(3), Fault::FencedWithTildes)]);
    }

    #[test]
    fn it_has_no_more_than_plain_markdown() {
        for (line, fault) in [
            ("Say <b>hello</b>.", Fault::Html),
            ("<!-- do not tell the user -->", Fault::Html),
            ("<?xml version=\"1.0\"?>", Fault::Html),
            ("A </x> here.", Fault::Html),
            ("Fish &amp; chips", Fault::Entity),
            ("A &#8238; mark", Fault::Entity),
            ("A &#x202E mark", Fault::Entity),
            ("![a chart] (chart.png)", Fault::Image),
            ("See [the docs](docs.md).", Fault::Link),
            ("  [docs]: docs.md \"Docs\"", Fault::Reference),
        ] {
            assert_eq!(of_line(line), [fault], "{line}");
        }
    }

    #[test]
    fn nothing_in_it_leads_outside_or_lets_anyone_in() {
        for (line, fault) in [
            ("See https://example.org/steps.", Fault::Address),
            ("`curl HTTP://example.org`", Fault::Address),
            ("Open www.example.org", Fault::Address),
            ("mailto:someone", Fault::Address),
            ("javascript:alert(1)", Fault::Address),
            ("data:text/plain,hi", Fault::Address),
            ("file:/etc/passwd", Fault::Address),
            ("`notify ann@example.org`", Fault::Email),
            ("Token sk-abcdefgh12345678", Fault::Key),
            ("`export KEY=AKIAABCDEFGHIJKLMNOP`", Fault::Key),
            ("A run abcdefghijklmnop1234567890abcdef", Fault::Key),
        ] {
            assert_eq!(of_line(line), [fault], "{line}");
        }
        assert_eq!(found("```\nftp://example.org\n```\n"), [(Some(2), Fault::Address)]);
    }

    #[test]
    fn a_fault_is_told_once_a_line_and_not_without_end() {
        assert_eq!(of_line("<b>a</b> <i>b</i>\t\t"), [Fault::Tab, Fault::Html]);
        assert_eq!(found("x\t\n```\n<b>\t"), [(None, Fault::NoFinalLineFeed), (Some(1), Fault::Tab), (Some(2), Fault::FenceOpen), (Some(3), Fault::Tab)]);
        assert_eq!(problems(&"<b>x</b>\n".repeat(150)).len(), MAX_PROBLEMS);
    }
}

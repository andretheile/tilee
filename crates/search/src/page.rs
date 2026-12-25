//! Reads a page for what it is about: the words that a person sees on it, and the code of its scripts.
//! Styles, the markup, drawings, scripts from elsewhere, libraries that were copied in and inline data say
//! nothing of it and are left out.
//!
//! An agent wrote the page, or anybody, so the time to read it grows with its length and not faster: it is
//! read once from its start to its end, and the expressions that look for something take no longer for a text
//! made to keep them busy.

use std::collections::HashSet;
use std::sync::LazyLock;

use regex::{Captures, Regex};

use crate::text::{cut, one_line};

/// Characters of all that a person sees: a page that shows a long list must not push the code out.
const SEEN: usize = 1200;
/// Characters of one thing that a person sees.
const PIECE: usize = 300;
/// Characters of a line of code.
const LINE: usize = 240;
/// So many lines of literals in a row are data, and the first few of them say of what.
const DATA: usize = 8;
const DATA_SHOWN: usize = 3;

macro_rules! regex {
    ($name:ident, $pattern:expr) => {
        static $name: LazyLock<Regex> = LazyLock::new(|| Regex::new($pattern).expect("the expression is one"));
    };
}

regex!(END_OF_SCRIPT, r"(?i)</script\s*>");
regex!(END_OF_STYLE, r"(?i)</style\s*>");
regex!(SCRIPT_FROM_ELSEWHERE, r"(?i)\bsrc\s*=");
regex!(NO_CODE, r#"(?i)\btype\s*=\s*["']?(?:application/(?:ld\+)?json|importmap|text/template)"#);
// Attributes whose values a person reads.
regex!(LABEL, r#"(?i)\b(?:placeholder|aria-label|title|alt|label)\s*=\s*(?:"([^"]*)"|'([^']*)')"#);
regex!(ENTITY, r"(?i)&(?:#x([0-9a-f]{1,6})|#([0-9]{1,7})|([a-z]{2,8}));");
regex!(DATA_ADDRESS, r#"(?i)data:[a-z]+/[a-z0-9.+-]+(?:;[a-z0-9=.-]+)*,[^"'`)\s]*"#);
regex!(ENCODED, r"[A-Za-z0-9+/=_-]{80,}");
// A line that is nothing but brackets, commas, keys, and strings and other literals.
regex!(
    DATA_LINE,
    r#"(?x) ^ (?: [\s\[\]{}(),:;] | [A-Za-z_$][A-Za-z0-9_$]* \s* :
        | ( ' (?: [^'\\] | \\. )* ' | " (?: [^"\\] | \\. )* " | ` [^`$]* ` | -?[0-9][0-9.e+-]* | true | false | null ) )* $"#
);
regex!(STRING, r#"'((?:[^'\\\n]|\\.){0,200})'|"((?:[^"\\\n]|\\.){0,200})"|`([^`]{0,200})`"#);
regex!(INSERTED, r"\$\{[^}]*\}|\\n");
regex!(ESCAPED, r"\\(.)");
regex!(TWO_WORDS, r"\p{L}{2}[\s,.:!?…–-]*\s[\s,.:!?…–-]*\p{L}{2}");
regex!(CODE, r"[<>{}=;]|\(\)|^\s*[.#][\w-]|\b(?:var|const|function|return)\b");

/// What a person sees on the page (the sentences that its scripts show, its labels, its text), and the lines
/// of its scripts.
pub fn read(page: &str) -> (Vec<String>, Vec<String>) {
    let mut code = Vec::new();
    let mut sentences = Vec::new();
    let mut labels = Vec::new();
    let mut text = String::new();
    // No tag begins after the last `>`: there it is text, and comments.
    let last = page.rfind('>');
    let mut rest = 0;
    while let Some(open) = find(page, "<", rest) {
        text.push_str(&page[rest..open]);
        if page[open..].starts_with("<!--") {
            text.push(' ');
            rest = find(page, "-->", open + 4).map_or(page.len(), |end| end + 3);
            continue;
        }
        let Some(last) = last.filter(|last| *last > open) else {
            rest = find(page, "<!--", open).unwrap_or(page.len());
            text.push_str(&page[open..rest]);
            continue;
        };
        let close = find(page, ">", open).unwrap_or(last);
        let tag = &page[open..=close];
        rest = close + 1;
        if is(tag, "script") {
            let (body, after) = until(page, &END_OF_SCRIPT, rest);
            if !SCRIPT_FROM_ELSEWHERE.is_match(tag) && !NO_CODE.is_match(tag) {
                let lines = code_lines(body);
                sentences.extend(shown_by(&lines.join("\n")));
                code.extend(lines);
            }
            text.push(' ');
            rest = after;
        } else if is(tag, "style") {
            text.push(' ');
            rest = until(page, &END_OF_STYLE, rest).1;
        } else if ["path", "polygon", "polyline"].iter().any(|name| is(tag, name)) {
            text.push(' ');
        } else {
            labels.extend(LABEL.captures_iter(tag).map(|label| group(&label).to_owned()));
            text.push('\n');
        }
    }
    text.push_str(&page[rest..]);

    let mut known = HashSet::new();
    let mut length = 0;
    let pieces = sentences.iter().chain(&labels).map(String::as_str).chain(text.split('\n'));
    let seen = pieces.map(|piece| one_line(&without_entities(piece), PIECE)).filter(|piece| {
        let says_something = piece.chars().filter(|c| c.is_alphabetic()).nth(1).is_some();
        if !says_something || !known.insert(piece.clone()) {
            return false;
        }
        // With what stands between two of them. After the first without room there is none for any other.
        length += piece.chars().count() + 3;
        length <= SEEN
    });
    (seen.collect(), code)
}

fn find(page: &str, what: &str, from: usize) -> Option<usize> {
    page[from..].find(what).map(|at| from + at)
}

/// Whether the tag is one of this name.
fn is(tag: &str, name: &str) -> bool {
    let after = 1 + name.len();
    tag.get(1..after).is_some_and(|start| start.eq_ignore_ascii_case(name)) && !tag[after..].starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
}

/// What stands before the closing tag, and where the page goes on after it. Without one, it is all the rest.
fn until<'a>(page: &'a str, end: &Regex, from: usize) -> (&'a str, usize) {
    end.find_at(page, from).map_or((&page[from..], page.len()), |end| (&page[from..end.start()], end.end()))
}

/// The group of an expression with several that found something.
fn group<'a>(found: &Captures<'a>) -> &'a str {
    found.iter().skip(1).flatten().next().map_or("", |group| group.as_str())
}

fn without_entities(text: &str) -> String {
    let character = |found: &Captures| {
        let number = |group: usize, base| found.get(group).map(|number| u32::from_str_radix(number.as_str(), base));
        if let Some(number) = number(1, 16).or_else(|| number(2, 10)) {
            return number.ok().and_then(char::from_u32).unwrap_or(' ').to_string();
        }
        match &found[3] {
            "amp" => "&",
            "lt" => "<",
            "gt" => ">",
            "quot" => "\"",
            "apos" => "'",
            "nbsp" => " ",
            "middot" => "·",
            "ndash" => "–",
            "mdash" => "—",
            "hellip" => "…",
            "times" => "×",
            "euro" => "€",
            "deg" => "°",
            "auml" => "ä",
            "ouml" => "ö",
            "uuml" => "ü",
            "Auml" => "Ä",
            "Ouml" => "Ö",
            "Uuml" => "Ü",
            "szlig" => "ß",
            _ => &found[0],
        }
        .to_owned()
    };
    ENTITY.replace_all(text, character).into_owned()
}

/// The lines of a script that somebody wrote by hand.
fn code_lines(script: &str) -> Vec<String> {
    let mut lines = Vec::new();
    // How many lines of literals there have been in a row.
    let mut data = 0;
    let end_of_data = |lines: &mut Vec<String>, data: usize| {
        if data >= DATA {
            lines.truncate(lines.len() - data + DATA_SHOWN);
            lines.push("…".to_owned());
        }
    };
    for line in script.lines() {
        let length = line.chars().count();
        // Nobody writes a line that long, or one of hundreds of characters with almost no spaces.
        if length > 1000 || (length > 500 && line.matches(' ').count() < length / 20) {
            continue;
        }
        let line = DATA_ADDRESS.replace_all(line, "data:");
        let mut line = one_line(&ENCODED.replace_all(&line, "…"), LINE + 1);
        if line.is_empty() {
            continue;
        }
        if line.chars().count() > LINE {
            line.truncate(cut(&line, LINE).len());
            line.push('…');
        }
        if is_data(&line) {
            data += 1;
        } else {
            end_of_data(&mut lines, data);
            data = 0;
        }
        lines.push(line);
    }
    end_of_data(&mut lines, data);
    lines
}

/// Whether a line has literals, and nothing but what a list or an object of them has.
fn is_data(line: &str) -> bool {
    DATA_LINE.captures(line).is_some_and(|parts| parts.get(1).is_some())
}

/// The sentences that a script shows: its strings of two words or more that do not look like code, without
/// what is put into them.
fn shown_by(script: &str) -> Vec<String> {
    let strings = STRING.captures_iter(script).map(|string| {
        let string = INSERTED.replace_all(group(&string), " ");
        ESCAPED.replace_all(&string, "$1").into_owned()
    });
    strings.filter(|string| TWO_WORDS.is_match(string) && !CODE.is_match(string)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seen(page: &str) -> String {
        read(page).0.join(" · ")
    }

    fn code(script: &str) -> Vec<String> {
        read(&format!("<script>{script}</script>")).1
    }

    #[test]
    fn a_piece_that_begins_inside_another_belongs_to_it() {
        for (page, expected) in [
            // In a comment, a tag or a style, a script or a style is none.
            ("<p>Hello there</p><!-- <script>const old = 'Old code here';</script> -->", "Hello there"),
            ("<div data-x=\"<script>\">Text here</div><p>More text</p>", "\">Text here · More text"),
            ("<style>.a {} <script>const s = 'Styled away';</script></style><p>Shown text</p>", "Shown text"),
            ("<!-- <style> --><p>Visible text</p>", "Visible text"),
            ("<div title=\"<style>\">Visible text</div>", "\">Visible text"),
            // A tag ends at the first `>`, one of a comment inside it too.
            ("<input placeholder=\"Your name\" <!-- note --> title=\"Hint text\">", "Your name · title=\"Hint text\">"),
            ("<p>Shown words</p>< x <path d=\"M0 0\"> hidden words >", "Shown words · hidden words >"),
            // What is not closed goes to the end.
            ("Before<!-- left out <p>too</p>", "Before"),
            ("Before<style>left out", "Before"),
            ("Is 3 < 4, or not? <b", "Is 3 < 4, or not? <b"),
            ("<scripted>One tag</scripted>", "One tag"),
        ] {
            assert_eq!(seen(page), expected, "{page}");
        }
    }

    #[test]
    fn sees_what_a_person_reads_and_each_thing_once() {
        let page = "<h1>Müll &amp; Papier&nbsp;&#8211; &uuml;bermorgen &bogus; &#xD800;</h1><img ALT='A bin'><p>A bin</p><p>5 €</p>
            <script>show('Nothing to do', `Changed by ${name} today`, 'It\\'s your turn', 'word', 'a = b; c d', '.row .cell');</script>";
        assert_eq!(seen(page), "Nothing to do · Changed by today · It's your turn · A bin · Müll & Papier – übermorgen &bogus;");
        let long: String = (0..100).map(|i| format!("<li>Item number {i}</li>")).collect();
        let shown = seen(&long);
        assert!(shown.starts_with("Item number 0 · Item number 1 · ") && shown.chars().count() <= SEEN, "{shown}");
    }

    #[test]
    fn leaves_out_what_nobody_wrote_by_hand() {
        let encoded = "iVBORw0KGgoA1b2C3d4".repeat(20);
        assert_eq!(
            code(&format!(
                "/*! a library */\n!function(t,e){{{}}}(this);\nconst photo = \"data:image/png;base64,{encoded}\";\nconst key = '{}';",
                "a=t+e;".repeat(100),
                &encoded[..100]
            )),
            ["/*! a library */", "const photo = \"data:\";", "const key = '…';"]
        );
        for other in [
            "<script src=\"https://cdn.example/chart.js\">let a;</script>",
            "<script type=\"application/json\">{}</script>",
            "<style>p { color: red }</style>",
            "<path d=\"M0 0\"/>",
        ] {
            assert_eq!(read(other), (vec![], vec![]), "{other}");
        }
        assert_eq!(code(&"x ".repeat(300)), [format!("{}…", "x ".repeat(120))]);
    }

    #[test]
    fn keeps_the_first_lines_of_data() {
        let words: String = (0..60).map(|i| format!("  {{ es: 'palabra{i}', de: \"Wort\", n: [{i}, -1.5e3, true, null] }},\n")).collect();
        let lines = code(&format!("const DECK = [\n{words}];\nshow(DECK);"));
        assert_eq!(lines.len(), 7, "{lines:?}");
        assert!(lines[3].contains("palabra2"), "{lines:?}");
        assert_eq!(lines[4..], ["…", "];", "show(DECK);"]);
        // Fewer are not cut.
        assert_eq!(code("1,\n2,\n3,\n4,\n5,\nf();").len(), 6);
    }

    #[test]
    fn a_line_of_literals_is_one() {
        for line in ["1", "'a', \"b\\\"c\", `t`,", "[[1, 2], [-3.5e+2]],", "{ key: 'x', $k2 : null },", "\"key\": { \"a\": 1 },", "}, true];"] {
            assert!(is_data(line), "{line}");
        }
        for line in ["", "];", "x", "f('a')", "'open", "`${x}`", "a: b", "1x", "'a' + 1"] {
            assert!(!is_data(line), "{line}");
        }
    }
}

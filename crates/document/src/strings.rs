//! A page that holds its words in both languages: its strings block has them,
//! `<script type="application/json" data-board-strings>{"en":{…},"de":{…}}</script>`, and the page has places for
//! them. `{{t.<key>}}` stands for one string, escaped for HTML, and `/*STRINGS*/{}`, once and in a script, for all
//! strings of the language as an object.

use std::fmt;
use std::ops::Range;

use indexmap::IndexSet;
use serde_json::{Map, Value};
use tilee_rules::{Language, json, text};

use crate::inside_a_script;

const OPEN: &str = "{{t.";
const MARK: &str = "/*STRINGS*/";
const MARK_WITH_OBJECT: &str = "/*STRINGS*/{}";
/// How a key looks, as it is told to whoever writes a tile.
const KEY: &str = "/^[a-z][a-zA-Z0-9]*$/";

/// How many characters the strings that are put into one page may have together.
const FILLED_MOST: usize = 4_000_000;

/// The strings of one language, by their keys.
type Words = Map<String, Value>;

/// Something in a page that could not be put into words, and is shown as it stands.
#[derive(Debug, PartialEq, Eq)]
struct Problem {
    line: usize,
    message: String,
}

impl fmt::Display for Problem {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "line {}: {}", self.line, self.message)
    }
}

/// What of a page's words cannot be shown in one language or the other, each once.
pub fn page_problems(page: &str) -> Vec<String> {
    let mut told = IndexSet::new();
    for language in Language::ALL {
        told.extend(filled(page, language).1.iter().map(Problem::to_string));
    }
    told.into_iter().collect()
}

/// The page of a starter with the strings of its `strings.json` as its block, one key a line; or what is wrong
/// with either of the two.
pub fn with_strings(page: &str, strings: &str) -> Result<String, String> {
    let strings = json::parse(strings).map_err(|error| format!("strings.json is not valid JSON: {error}"))?;
    check(&strings, "strings.json")?;
    let (before, after) = page.split_at(page.rfind("</body>").unwrap_or(page.len()));
    let line = if after.is_empty() && !before.ends_with('\n') { "\n" } else { "" };
    let block = inside_a_script(&json::stringify_indented(&strings));
    let page = [before, line, "<script type=\"application/json\" data-board-strings>\n", &block, "\n</script>\n", after].concat();
    match page_problems(&page).first() {
        Some(problem) => Err(format!("index.html: {problem}")),
        None => Ok(page),
    }
}

/// A page in one of the languages: without its strings block, and with its places filled from it. What cannot be
/// filled stays as it is. A page without a block is as it was, places and all.
pub fn in_language(page: &str, language: Language) -> String {
    filled(page, language).0
}

/// The same, with what could not be filled.
fn filled(page: &str, language: Language) -> (String, Vec<Problem>) {
    regex!(BLOCK, r"<(?i-u:script\b)[^>]*\s(?i-u:data-board-strings)(?:[\s=/][^>]*)?>((?s:.*?))</(?i-u:script)\s*>");
    let blocks: Vec<_> = BLOCK.captures_iter(page).map(|block| (block.get_match().range(), block.get(1).map_or("", |json| json.as_str()))).collect();
    let Some((first, json)) = blocks.first() else { return (page.to_owned(), Vec::new()) };

    let lines = Lines::of(page);
    let mut problems = Vec::new();
    let mut tell = |at: usize, message: String| problems.push(Problem { line: lines.line(at), message });
    if let Some((second, _)) = blocks.get(1) {
        tell(second.start, "a page holds one strings block (data-board-strings); only the first is read".into());
    }
    let (words, fault) = words(json, language);
    if let Some(fault) = fault {
        tell(first.start, fault);
    }

    let found = Places::outside(Parts(blocks.iter().map(|(range, _)| (range.clone(), ())).collect()), page);
    for (at, fault) in found.faults {
        tell(at, fault);
    }
    let mut edits: Vec<_> = blocks.into_iter().map(|(range, _)| (range, String::new())).collect();
    let mut room = FILLED_MOST;
    for (range, key) in found.strings {
        let Some(string) = words.get(key).and_then(Value::as_str) else {
            tell(range.start, format!("{{{{t.{key}}}}} has no string in {language} in the strings block; it is shown as it is"));
            continue;
        };
        let string = escaped(string);
        let Some(left) = room.checked_sub(text::units(&string)) else {
            tell(
                range.start,
                format!("the strings of a page may be {FILLED_MOST} characters long together, each counted at every place it stands; from here on they are not put in"),
            );
            break;
        };
        room = left;
        edits.push((range, string));
    }
    if let Some(range) = found.all_strings {
        edits.push((range, inside_a_script(&json::stringify(&Value::Object(words)))));
    }
    edits.sort_unstable_by_key(|(range, _)| range.start);

    let mut out = String::with_capacity(page.len());
    let mut rest = 0;
    for (range, text) in edits {
        out.push_str(&page[rest..range.start]);
        out.push_str(&text);
        rest = range.end;
    }
    out.push_str(&page[rest..]);
    (out, problems)
}

/// The strings that a block has in one language, and what is wrong with the block. Of one that is not right, each
/// string that can be used still is.
fn words(json: &str, language: Language) -> (Words, Option<String>) {
    let mut strings = match json::parse(json) {
        Ok(strings) => strings,
        Err(error) => return (Words::new(), Some(format!("the strings block (data-board-strings) is not valid JSON: {error}"))),
    };
    let fault = check(&strings, "the strings block").err();
    let mut words = match strings.get_mut(language.as_str()).map(Value::take) {
        Some(Value::Object(words)) => words,
        _ => Words::new(),
    };
    if fault.is_some() {
        words.retain(|key, string| is_key(key) && string.as_str().is_some_and(|string| !has_place(string)));
    }
    (words, fault)
}

/// Checks strings: an object for each language, the same keys in both, and strings without places of their own.
fn check(strings: &Value, file: &str) -> Result<(), String> {
    let Some(strings) = strings.as_object() else { return Err(format!("{file} must be an object with \"en\" and \"de\"")) };
    if let Some((other, _)) = json::entries(strings).find(|(name, _)| Language::ALL.iter().all(|language| language.as_str() != *name)) {
        return Err(format!("{file} has a language \"{other}\"; only en and de are kept"));
    }
    let of = |language: Language| strings.get(language.as_str()).and_then(Value::as_object).ok_or_else(|| format!("{file} has no object for \"{language}\""));
    for language in Language::ALL {
        for (key, string) in json::entries(of(language)?) {
            if !is_key(key) {
                return Err(format!("{file}: \"{key}\" ({language}) is not a key: keys match {KEY}"));
            }
            let Some(string) = string.as_str() else { return Err(format!("{file}: \"{key}\" ({language}) must be a string")) };
            if has_place(string) {
                return Err(format!("{file}: \"{key}\" ({language}) contains \"{OPEN}\" or \"{MARK}\", which rendering would leave in the page"));
            }
        }
    }
    let [en, de] = Language::ALL;
    for (one, other) in [(en, de), (de, en)] {
        let others = of(other)?;
        if let Some(key) = of(one)?.keys().find(|key| !others.contains_key(*key)) {
            return Err(format!("{file}: \"{key}\" has a string in {one} but none in {other}"));
        }
    }
    Ok(())
}

fn is_key(text: &str) -> bool {
    text.starts_with(|c: char| c.is_ascii_lowercase()) && text.bytes().all(|b| b.is_ascii_alphanumeric())
}

fn has_place(string: &str) -> bool {
    string.contains(OPEN) || string.contains(MARK)
}

/// A string as HTML shows it, in text and in an attribute alike.
fn escaped(string: &str) -> String {
    let mut out = String::with_capacity(string.len());
    for c in string.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

/// The places of a page, and what looks like one and cannot be filled, each with where it is.
#[derive(Default)]
struct Places<'a> {
    /// Each for the string with this key.
    strings: Vec<(Range<usize>, &'a str)>,
    all_strings: Option<Range<usize>>,
    faults: Vec<(usize, String)>,
}

impl<'a> Places<'a> {
    fn outside(blocks: Parts<()>, page: &'a str) -> Self {
        let elements = plain_text(page);
        let mut found = Self::default();
        for (at, _) in page.match_indices(OPEN).filter(|(at, _)| blocks.around(*at).is_none()) {
            let Some(key) = up_to_the_end(&page[at + OPEN.len()..]) else {
                found.faults.push((at, format!("\"{}…\" is not closed with }}}}", text::first_units(&page[at..], 30))));
                continue;
            };
            if !is_key(key) {
                found.faults.push((at, format!("{{{{t.{key}}}}} is not a key: keys match {KEY}")));
            } else if let Some(element) = elements.around(at) {
                found.faults.push((at, format!("{{{{t.{key}}}}} is inside a <{element}>; there, use the strings object ({MARK_WITH_OBJECT})")));
            } else {
                found.strings.push((at..at + OPEN.len() + key.len() + 2, key));
            }
        }
        let mut marks = Vec::new();
        for (at, _) in page.match_indices(MARK).filter(|(at, _)| blocks.around(*at).is_none()) {
            if !page[at..].starts_with(MARK_WITH_OBJECT) {
                found.faults.push((at, format!("{MARK} must be followed directly by {{}}")));
            } else if elements.around(at) != Some("script") {
                found.faults.push((at, format!("{MARK_WITH_OBJECT} must be inside a <script>")));
            } else {
                marks.push(at);
            }
        }
        if let [first, others @ ..] = marks.as_slice() {
            found.all_strings = Some(*first..first + MARK_WITH_OBJECT.len());
            if let Some(second) = others.first() {
                found.faults.push((*second, format!("{MARK_WITH_OBJECT} may stand once in a page; it is there {} times", marks.len())));
            }
        }
        found
    }
}

/// The text up to the next `}}`, unless a `{{` comes before.
fn up_to_the_end(rest: &str) -> Option<&str> {
    let pair = rest.as_bytes().windows(2).position(|pair| pair == b"}}" || pair == b"{{")?;
    rest[pair..].starts_with("}}").then(|| &rest[..pair])
}

/// What is inside the scripts and styles of a page, where a string would have to be escaped in another way.
fn plain_text(page: &str) -> Parts<&'static str> {
    regex!(OPEN, r"<(?i-u:script|(style))(?-u:\b)[^>]*>");
    regex!(SCRIPT_ENDS, r"(?i-u)</script");
    regex!(STYLE_ENDS, r"(?i-u)</style");
    let mut found = Vec::new();
    let mut rest = 0;
    while let Some(open) = OPEN.captures_at(page, rest) {
        let start = open.get_match().end();
        let (element, ends) = if open.get(1).is_some() { ("style", &STYLE_ENDS) } else { ("script", &SCRIPT_ENDS) };
        rest = ends.find_at(page, start).map_or(page.len(), |end| end.start());
        found.push((start..rest, element));
    }
    Parts(found)
}

/// Parts of a page, in the order in which they stand, and what each is.
struct Parts<T>(Vec<(Range<usize>, T)>);

impl<T: Copy> Parts<T> {
    /// What the part is that a place lies in.
    fn around(&self, at: usize) -> Option<T> {
        let begun = self.0.partition_point(|(range, _)| range.start <= at);
        self.0[..begun].last().filter(|(range, _)| at < range.end).map(|(_, what)| *what)
    }
}

/// Tells on which line of a text a place is.
struct Lines(Vec<usize>);

impl Lines {
    fn of(text: &str) -> Self {
        Self(text.match_indices('\n').map(|(at, _)| at).collect())
    }

    fn line(&self, at: usize) -> usize {
        self.0.partition_point(|end| *end < at) + 1
    }
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use serde_json::json;

    use super::*;
    use Language::{De, En};

    fn block(strings: &Value) -> String {
        format!("<script type=\"application/json\" data-board-strings>{strings}</script>")
    }

    /// A page with a string `a` in it and nothing else, and what is told of it.
    fn told(page: &str) -> Vec<String> {
        filled(&format!("{page}{}", block(&json!({ "en": { "a": "A" }, "de": { "a": "Ä" } }))), En).1.iter().map(Problem::to_string).collect()
    }

    #[test]
    fn a_page_is_filled_in_one_language_and_loses_its_block() {
        let strings = block(&json!({ "en": { "hi": "Tom & \"Jerry\" <3", "tip": "it's" }, "de": { "hi": "Grüße", "tip": "<b>\u{2028}" } }));
        let page = format!("<h1 title=\"{{{{t.tip}}}}\">{{{{t.hi}}}}</h1>\n<script>const T = /*STRINGS*/{{}};</script>\n{strings}\n");
        let (en, problems) = filled(&page, En);
        assert_eq!(
            en,
            "<h1 title=\"it&#39;s\">Tom &amp; &quot;Jerry&quot; &lt;3</h1>\n<script>const T = {\"hi\":\"Tom \\u0026 \\\"Jerry\\\" \\u003c3\",\"tip\":\"it's\"};</script>\n\n"
        );
        assert_eq!(problems, []);
        let (de, _) = filled(&page, De);
        assert_eq!(de, "<h1 title=\"&lt;b&gt;\u{2028}\">Grüße</h1>\n<script>const T = {\"hi\":\"Grüße\",\"tip\":\"\\u003cb\\u003e\\u2028\"};</script>\n\n");
    }

    #[test]
    fn nothing_else_of_a_page_changes() {
        let page = "<p>{{ t.a }} {{x.a}} {t.a} /*STRING*/{} ${a}</p><script>const s = \"{{\";</script>";
        assert_eq!(filled(&format!("{page}{}", block(&json!({ "en": {}, "de": {} }))), De), (page.to_owned(), vec![]));
        let without_block = "<p>{{t.a}} {{t.b</p><script>/*STRINGS*/{}</script>";
        assert_eq!(filled(without_block, De), (without_block.to_owned(), vec![]));
    }

    #[test]
    fn what_cannot_be_filled_stays_and_is_told_with_its_line() {
        let strings = block(&json!({ "en": { "hi": "Hi" }, "de": { "hi": "Hallo" } }));
        let page = format!("<p>{{{{t.hi}}}}</p>\n<p>{{{{t.gone}}}}</p>\n<p>{{{{t.broken</p>\n<style>p::after {{ content: \"{{{{t.hi}}}}\" }}</style>\n{strings}");
        let (filled, problems) = filled(&page, De);
        assert_eq!(filled, "<p>Hallo</p>\n<p>{{t.gone}}</p>\n<p>{{t.broken</p>\n<style>p::after { content: \"{{t.hi}}\" }</style>\n");
        assert_eq!(
            problems.iter().map(Problem::to_string).collect::<Vec<_>>(),
            [
                "line 3: \"{{t.broken</p>\n<style>p::after…\" is not closed with }}",
                "line 4: {{t.hi}} is inside a <style>; there, use the strings object (/*STRINGS*/{})",
                "line 2: {{t.gone}} has no string in de in the strings block; it is shown as it is",
            ]
        );
    }

    #[test]
    fn a_place_that_is_none_is_told() {
        for key in ["Foo", "foo-bar", "1x", "a_b", ""] {
            assert_eq!(told(&format!("<p>{{{{t.{key}}}}}</p>")), [format!("line 1: {{{{t.{key}}}}} is not a key: keys match /^[a-z][a-zA-Z0-9]*$/")]);
        }
        for (page, fault) in [
            ("<p>{{t.a {{t.a}}</p>", "line 1: \"{{t.a {{t.a}}</p><script type=…\" is not closed with }}"),
            ("<SCRIPT>\nconst a = \"{{t.a}}\";</SCRIPT>", "line 2: {{t.a}} is inside a <script>; there, use the strings object (/*STRINGS*/{})"),
            ("<script>\"<style>\"</script>\n<p>/*STRINGS*/{}</p>", "line 2: /*STRINGS*/{} must be inside a <script>"),
            ("<script>const T = /*STRINGS*/ {};</script>", "line 1: /*STRINGS*/ must be followed directly by {}"),
            ("<script>/*STRINGS*/{};\n/*STRINGS*/{}</script>", "line 2: /*STRINGS*/{} may stand once in a page; it is there 2 times"),
        ] {
            assert_eq!(told(page), [fault], "{page}");
        }
    }

    #[test]
    fn what_is_right_of_a_block_is_used() {
        let lopsided = format!("<p>{{{{t.a}}}}{{{{t.b}}}}</p>{}", block(&json!({ "en": { "a": "A", "b": "B" }, "de": { "a": "Ä" } })));
        assert_eq!(filled(&lopsided, En).0, "<p>AB</p>");
        let (de, _) = filled(&lopsided, De);
        assert_eq!(de, "<p>Ä{{t.b}}</p>");
        assert_eq!(
            page_problems(&lopsided),
            ["line 1: the strings block: \"b\" has a string in en but none in de", "line 1: {{t.b}} has no string in de in the strings block; it is shown as it is"]
        );

        let (broken, problems) = filled("<p>{{t.a}}</p><script type=\"application/json\" data-board-strings>{nope</script>", En);
        assert_eq!(broken, "<p>{{t.a}}</p>");
        assert!(problems[0].message.starts_with("the strings block (data-board-strings) is not valid JSON: "));

        let once = |a: &str| block(&json!({ "en": { "a": a }, "de": { "a": a } }));
        let (twice, problems) = filled(&format!("<p>{{{{t.a}}}}</p>{}\n{}", once("A"), once("B")), En);
        assert_eq!(twice, "<p>A</p>\n");
        assert_eq!(problems, [Problem { line: 2, message: "a page holds one strings block (data-board-strings); only the first is read".into() }]);
    }

    #[test]
    fn strings_that_are_not_right_say_what_is_wrong() {
        let good = json!({ "a": "A" });
        for (strings, fault) in [
            (json!([]), "strings.json must be an object with \"en\" and \"de\""),
            (json!({ "en": good, "de": good, "fr": good }), "strings.json has a language \"fr\"; only en and de are kept"),
            (json!({ "en": good }), "strings.json has no object for \"de\""),
            (json!({ "en": { "Bad-key": "x" }, "de": good }), "strings.json: \"Bad-key\" (en) is not a key: keys match /^[a-z][a-zA-Z0-9]*$/"),
            (json!({ "en": { "a": 3 }, "de": good }), "strings.json: \"a\" (en) must be a string"),
            (json!({ "en": good, "de": { "a": "say {{t.b}}" } }), "strings.json: \"a\" (de) contains \"{{t.\" or \"/*STRINGS*/\", which rendering would leave in the page"),
            (json!({ "en": good, "de": { "a": "A", "c": "C" } }), "strings.json: \"c\" has a string in de but none in en"),
        ] {
            assert_eq!(with_strings("", &strings.to_string()).err().as_deref(), Some(fault));
        }
    }

    #[test]
    fn strings_go_into_a_page_before_its_end() {
        let with = |page: &str| with_strings(page, r#"{"en":{"a":"</script>"},"de":{"a":"Ä"}}"#).unwrap();
        let block =
            "<script type=\"application/json\" data-board-strings>\n{\n  \"en\": {\n    \"a\": \"\\u003c/script\\u003e\"\n  },\n  \"de\": {\n    \"a\": \"Ä\"\n  }\n}\n</script>\n";
        assert_eq!(with("<body><p>{{t.a}}</p></body>"), format!("<body><p>{{{{t.a}}}}</p>{block}</body>"));
        assert_eq!(with("<p>{{t.a}}</p>"), format!("<p>{{{{t.a}}}}</p>\n{block}"));
        assert_eq!(filled(&with("<p>{{t.a}}</p>\n"), De), ("<p>Ä</p>\n\n".to_owned(), vec![]));
    }

    #[test]
    fn a_page_is_filled_up_to_a_length() {
        let long = "x".repeat(1_500_000);
        let strings = block(&json!({ "en": { "a": long, "b": "B" }, "de": { "a": long, "b": "B" } }));
        let (page, problems) = filled(&format!("<p>{{{{t.a}}}}</p>\n<p>{{{{t.a}}}}</p>\n<p>{{{{t.a}}}}{{{{t.b}}}}</p>{strings}"), En);
        assert!(page == format!("<p>{long}</p>\n<p>{long}</p>\n<p>{{{{t.a}}}}{{{{t.b}}}}</p>"));
        assert_eq!(
            problems.iter().map(Problem::to_string).collect::<Vec<_>>(),
            ["line 3: the strings of a page may be 4000000 characters long together, each counted at every place it stands; from here on they are not put in"]
        );
    }

    #[test]
    fn a_page_made_to_take_long_does_not() {
        for page in [
            "{{t.gone}}\n".repeat(90_000),
            "{{t.".repeat(250_000),
            "<script>/*STRINGS*/".repeat(50_000),
            "<script data-board-strings>".repeat(40_000),
            "<script data-board-strings".repeat(40_000),
            "<style>{{t.a}}</style>".repeat(45_000),
        ] {
            let started = Instant::now();
            told(&page);
            assert!(started.elapsed() < Duration::from_secs(5), "{}", &page[..30]);
        }
    }
}

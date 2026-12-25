//! JSON as JavaScript reads and writes it. What older versions of Tilee wrote was made by `JSON.stringify`,
//! and hashes of such texts are kept (`from.hash` of a taken tile), so the same value has to give the same
//! text here: numbers are all of one kind (`1.0` is written `1`), and an object's keys that are whole numbers
//! come first, in their order.
//!
//! Two things JavaScript keeps are not kept: half of a character of two UTF-16 units, which a text cut in its
//! middle has and Rust's text may not, becomes U+FFFD; and what is nested 128 deep or deeper is no [`Value`]. What nobody
//! looks into, such as what a tile holds, stays a text then: see [`normal`].

use std::borrow::Cow;
use std::fmt::Write;
use std::marker::PhantomData;

use schemars::{JsonSchema, Schema, SchemaGenerator};
use serde::de::IgnoredAny;
use serde::{Deserialize, Deserializer};
use serde_json::{Map, Number, Value};

/// What is nested so deep is not read into a [`Value`].
const DEEPEST: usize = 128;

/// Reads what may be `null`, but has to be there. Its field is described as [`OrNull`].
pub fn said<'de, D: Deserializer<'de>, T: Deserialize<'de>>(from: D) -> Result<Option<T>, D::Error> {
    Option::deserialize(from)
}

/// How a field that [`said`] reads is described: `#[schemars(with = "OrNull<T>")]`. An `Option` could be left out.
pub struct OrNull<T>(PhantomData<T>);

impl<T: JsonSchema> JsonSchema for OrNull<T> {
    fn inline_schema() -> bool {
        true
    }

    fn schema_name() -> Cow<'static, str> {
        Option::<T>::schema_name()
    }

    fn json_schema(generator: &mut SchemaGenerator) -> Schema {
        Option::<T>::json_schema(generator)
    }
}

/// A JSON text read as `JSON.parse` does.
pub fn parse(text: &str) -> serde_json::Result<Value> {
    serde_json::from_str(&with_whole_characters(text))
}

/// A text as `JSON.stringify(JSON.parse(text))` writes it. One that is nested too deep for a [`Value`] only loses its
/// spaces.
pub fn normal(text: &str) -> serde_json::Result<String> {
    parse(text).map(|value| stringify(&value)).or_else(|error| {
        let (tight, depth) = without_spaces(&with_whole_characters(text));
        if depth >= DEEPEST && is_json(text) { Ok(tight) } else { Err(error) }
    })
}

/// Whether it is JSON, however deep it is nested.
pub fn is_json(text: &str) -> bool {
    serde_json::from_str::<IgnoredAny>(text).is_ok()
}

/// A value as `JSON.stringify(value)` writes it.
pub fn stringify(value: &Value) -> String {
    let mut out = String::new();
    write(&mut out, value, None);
    out
}

/// A value as `JSON.stringify(value, null, 2)` writes it.
pub fn stringify_indented(value: &Value) -> String {
    let mut out = String::new();
    write(&mut out, value, Some(0));
    out
}

/// The text of a file of a board that is to say this, or none when the file (`before`) says it already, perhaps in
/// another form: nothing is written only to make it look different.
///
/// It is made for people who read what changed: every field of the file on a line of its own, and every tile.
pub fn file_text(value: &Value, before: Option<&str>) -> Option<String> {
    let text = |value: &Value| {
        let mut out = String::new();
        write_lines(&mut out, value, 0);
        out + "\n"
    };
    let now = text(value);
    let same = before.and_then(|before| parse(before).ok()).is_some_and(|before| text(&before) == now);
    (!same).then_some(now)
}

/// Writes an object or a list on one line when all that is in it is plain, and otherwise each part on its own. The file
/// itself is never on one line.
fn write_lines(out: &mut String, value: &Value, depth: usize) {
    let plain = |value: &Value| !value.is_array() && !value.is_object();
    let (open, close, parts): (_, _, Vec<(String, &Value)>) = match value {
        Value::Array(list) => ("[", "]", list.iter().map(|part| (String::new(), part)).collect()),
        Value::Object(object) => ("{", "}", entries(object).map(|(key, part)| (quoted(key) + ": ", part)).collect()),
        _ => return out.push_str(&stringify(value)),
    };
    let one_line = parts.iter().all(|(_, part)| plain(part)) && (value.is_array() || depth > 0 || parts.is_empty());
    let space = if value.is_object() && !parts.is_empty() { " " } else { "" };
    let line = |depth: usize| format!("\n{}", "  ".repeat(depth));
    let (begin, between, end) = if one_line { (space.to_owned(), ", ".to_owned(), space.to_owned()) } else { (line(depth + 1), format!(",{}", line(depth + 1)), line(depth)) };
    out.push_str(open);
    out.push_str(&begin);
    for (at, (key, part)) in parts.into_iter().enumerate() {
        if at > 0 {
            out.push_str(&between);
        }
        out.push_str(&key);
        write_lines(out, part, depth + 1);
    }
    out.push_str(&end);
    out.push_str(close);
}

/// A text in quotation marks, as JSON writes it.
pub fn quoted(text: &str) -> String {
    stringify(&text.into())
}

/// A number as JavaScript writes it, in JSON and in a text.
pub fn number(number: f64) -> String {
    ryu_js::Buffer::new().format(number).to_owned()
}

/// The number of a value, when it is a whole one, however it is written (`1.0`, `1e3`). One beyond the range
/// of the type is the largest or the smallest there is, so that a comparison with a limit is right.
pub fn whole(value: &Value) -> Option<i64> {
    let number = value.as_number()?;
    number.as_i64().or_else(|| number.as_f64().filter(|n| n.fract() == 0.0).map(|n| n as i64))
}

/// Whether two values are the same; the order of an object's keys does not count, nor how a number is written.
pub fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        (Value::Array(a), Value::Array(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b)),
        (Value::Object(a), Value::Object(b)) => a.len() == b.len() && a.iter().all(|(key, a)| b.get(key).is_some_and(|b| same(a, b))),
        _ => a == b,
    }
}

/// What an object has, in the order in which JavaScript lists it: the keys that are whole numbers first and in
/// their order, then the others as they are written.
pub fn entries(object: &Map<String, Value>) -> impl Iterator<Item = (&String, &Value)> {
    let mut indexed: Vec<_> = object.iter().filter_map(|entry| Some((index(entry.0)?, entry))).collect();
    indexed.sort_unstable_by_key(|(index, _)| *index);
    indexed.into_iter().map(|(_, entry)| entry).chain(object.iter().filter(|(key, _)| index(key).is_none()))
}

/// Whether every object of JavaScript has something by this name (`constructor`): a page that looks one up in a
/// table would find that, so nobody gives such a name to anything.
pub(crate) fn is_inherited(name: &str) -> bool {
    matches!(
        name,
        "constructor"
            | "hasOwnProperty"
            | "isPrototypeOf"
            | "propertyIsEnumerable"
            | "toLocaleString"
            | "toString"
            | "valueOf"
            | "__defineGetter__"
            | "__defineSetter__"
            | "__lookupGetter__"
            | "__lookupSetter__"
            | "__proto__"
    )
}

/// The number that a key is, when JavaScript takes it for one: below 2^32 - 1, and written as it writes it.
fn index(key: &str) -> Option<u32> {
    let plain = key == "0" || (key.bytes().all(|b| b.is_ascii_digit()) && !key.starts_with('0'));
    key.parse().ok().filter(|index| plain && *index != u32::MAX)
}

fn write(out: &mut String, value: &Value, indent: Option<usize>) {
    match value {
        Value::Null | Value::Bool(_) | Value::String(_) => _ = write!(out, "{value}"),
        Value::Number(n) => out.push_str(&number(float(n))),
        Value::Array(list) => between(out, ['[', ']'], indent, list.iter(), write),
        Value::Object(object) => between(out, ['{', '}'], indent, entries(object), |out, (key, value), indent| {
            _ = write!(out, "{}:{}", Value::from(key.as_str()), if indent.is_some() { " " } else { "" });
            write(out, value, indent);
        }),
    }
}

/// The parts of a list or an object with commas between them, each on a line of its own where there is an indent.
fn between<T>(out: &mut String, [open, close]: [char; 2], indent: Option<usize>, parts: impl Iterator<Item = T>, part: impl Fn(&mut String, T, Option<usize>)) {
    let line = |out: &mut String, indent: Option<usize>| {
        if let Some(indent) = indent {
            out.push('\n');
            out.extend(std::iter::repeat_n(' ', indent));
        }
    };
    let inner = indent.map(|indent| indent + 2);
    out.push(open);
    let mut empty = true;
    for each in parts {
        if !empty {
            out.push(',');
        }
        empty = false;
        line(out, inner);
        part(out, each, inner);
    }
    if !empty {
        line(out, indent);
    }
    out.push(close);
}

/// A number as JavaScript has it, which has one kind for all.
fn float(number: &Number) -> f64 {
    number.as_f64().unwrap_or_default()
}

/// A JSON text without the spaces between its parts, and how deep it is nested.
fn without_spaces(json: &str) -> (String, usize) {
    let (mut is_text, mut is_escaped, mut depth, mut deepest) = (false, false, 0_usize, 0);
    let is_part = |&char: &char| {
        match char {
            _ if is_escaped => is_escaped = false,
            '\\' => is_escaped = true,
            '"' => is_text = !is_text,
            _ if is_text => {}
            ' ' | '\t' | '\n' | '\r' => return false,
            '[' | '{' => depth += 1,
            ']' | '}' => depth = depth.saturating_sub(1),
            _ => {}
        }
        deepest = deepest.max(depth);
        true
    };
    (json.chars().filter(is_part).collect(), deepest)
}

/// A JSON text in which half of a character (`\ud83d` without its other half) is a replacement character.
fn with_whole_characters(json: &str) -> Cow<'_, str> {
    if !json.contains("\\ud") && !json.contains("\\uD") {
        return json.into();
    }
    let unit = |at: usize| json.get(at..at + 6)?.strip_prefix("\\u").and_then(|hex| u16::from_str_radix(hex, 16).ok());
    let mut whole = String::with_capacity(json.len());
    let mut rest = 0;
    while let Some(found) = json[rest..].find('\\') {
        let at = rest + found;
        whole.push_str(&json[rest..at]);
        let (text, length) = match (unit(at), unit(at + 6)) {
            (Some(0xd800..=0xdbff), Some(0xdc00..=0xdfff)) => (&json[at..at + 12], 12),
            (Some(0xd800..=0xdfff), _) => ("\\ufffd", 6),
            // The backslash with what it escapes, which may be another one.
            _ => {
                let escaped = json[at + 1..].chars().next().map_or(0, char::len_utf8);
                (&json[at..at + 1 + escaped], 1 + escaped)
            }
        };
        whole.push_str(text);
        rest = at + length;
    }
    whole.push_str(&json[rest..]);
    whole.into()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn rewritten(text: &str) -> String {
        stringify(&parse(text).unwrap())
    }

    #[test]
    fn what_is_too_deep_for_a_value_is_kept_as_a_text() {
        let deep = |depth: usize, inner: &str| format!("{}{inner}{}", "[".repeat(depth), "]".repeat(depth));
        assert_eq!(normal(&deep(127, " 1.0 ")).unwrap(), deep(127, "1"));
        let inner = r#" { "a b" : "c\\" , "\"]" : [ 1.0,
	2 ], "\ud83d": "\ud83d\ude00" } "#;
        let kept = r#"{"a b":"c\\","\"]":[1.0,2],"\ufffd":"\ud83d\ude00"}"#;
        for depth in [128, 100_000] {
            assert!(parse(&deep(depth, inner)).is_err());
            assert!(normal(&deep(depth, inner)).unwrap() == deep(depth, kept), "{depth}");
            for broken in ["1 2", "nul", "\"", "[1,]", "[}"] {
                assert!(normal(&deep(depth, broken)).is_err(), "{broken}");
            }
            assert!(normal(&(deep(depth, "") + "]")).is_err());
        }
        // Not everything that is no value is too deep.
        assert!(is_json("1e999") && normal("1e999").is_err() && normal("").is_err());
    }

    #[test]
    fn a_file_has_a_line_for_each_thing_that_a_person_changes() {
        let value = json!({ "title": "T", "plain": { "a": 1, "b": null }, "tags": ["a", 1.0], "none": {}, "empty": [], "tiles": [{ "at": { "x": 1 }, "in": [[]] }] });
        let text = r#"{
  "title": "T",
  "plain": { "a": 1, "b": null },
  "tags": ["a", 1],
  "none": {},
  "empty": [],
  "tiles": [
    {
      "at": { "x": 1 },
      "in": [
        []
      ]
    }
  ]
}
"#;
        assert_eq!(file_text(&value, None).as_deref(), Some(text));
        for (value, text) in [(json!({ "a": 1 }), "{\n  \"a\": 1\n}\n"), (json!({}), "{}\n"), (json!([1, 2]), "[1, 2]\n"), (json!("x"), "\"x\"\n")] {
            assert_eq!(file_text(&value, None).as_deref(), Some(text));
        }
    }

    #[test]
    fn a_file_is_not_written_only_to_look_different() {
        let value = json!({ "a": 1, "b": [2] });
        for (before, same) in [("{\"a\":1.0,\"b\":[2]}", true), ("{\"b\":[2],\"a\":1}", false), ("{\"a\":1}", false), ("{", false)] {
            assert_eq!(file_text(&value, Some(before)).is_none(), same, "{before}");
        }
    }

    #[test]
    fn writes_numbers_as_javascript_does() {
        for (written, is) in [
            ("1.0", "1"),
            ("-0", "0"),
            ("0.10", "0.1"),
            ("1e3", "1000"),
            ("100000000000000000000", "100000000000000000000"),
            ("1e21", "1e+21"),
            ("0.000001", "0.000001"),
            ("1e-7", "1e-7"),
            ("9007199254740993", "9007199254740992"),
            ("18446744073709551615", "18446744073709552000"),
            ("5e-324", "5e-324"),
            ("2.2250738585072011e-308", "2.225073858507201e-308"),
            ("123456789012345678901234567890", "1.2345678901234568e+29"),
        ] {
            assert_eq!(rewritten(written), is, "{written}");
        }
    }

    #[test]
    fn writes_text_as_javascript_does() {
        assert_eq!(rewritten(r#""\u0041\/\b\u001F\u007f\u2028 \ud83e\udd5b""#), "\"A/\\b\\u001f\u{7f}\u{2028} 🥛\"");
    }

    #[test]
    fn lists_keys_as_javascript_does() {
        let text = r#"{"b":1,"10":2,"a":3,"9":4,"01":5,"4294967295":6,"4294967294":7,"b":8,"-1":9,"":0}"#;
        assert_eq!(rewritten(text), r#"{"9":4,"10":2,"4294967294":7,"b":8,"a":3,"01":5,"4294967295":6,"-1":9,"":0}"#);
    }

    #[test]
    fn indents_as_javascript_does() {
        let value = json!({ "a": [], "b": {}, "c": [1, { "d": null }], "e": "x" });
        assert_eq!(stringify_indented(&value), "{\n  \"a\": [],\n  \"b\": {},\n  \"c\": [\n    1,\n    {\n      \"d\": null\n    }\n  ],\n  \"e\": \"x\"\n}");
    }

    #[test]
    fn half_a_character_is_replaced() {
        let read = parse(r#"["\ud83d", "\ud83e\udd5b", "\udd5b\ud83e\udd5b\uD83E", "\\ud83d \"\ud83d\n", "\ud83dé"]"#).unwrap();
        assert_eq!(read, json!(["\u{fffd}", "🥛", "\u{fffd}🥛\u{fffd}", "\\ud83d \"\u{fffd}\n", "\u{fffd}é"]));
        for broken in [r#""\ud83"#, r#""\ud83d"#, r#""\ud83é""#, "\"\\", "\"\\ud83d\\"] {
            assert!(parse(broken).is_err(), "{broken}");
        }
    }

    #[test]
    fn two_values_are_the_same_however_they_are_written() {
        let same = |a: &str, b: &str| same(&parse(a).unwrap(), &parse(b).unwrap());
        assert!(same(r#"{"a":1,"b":[1.0]}"#, r#"{"b":[1],"a":1e0}"#));
        assert!(!same("[1,2]", "[2,1]") && !same(r#"{"a":null}"#, "{}") && !same("1", "\"1\""));
    }

    #[test]
    fn what_is_nested_too_deep_is_an_error() {
        assert!(parse(&"[".repeat(100_000)).is_err());
    }

    #[test]
    fn knows_a_whole_number_however_it_is_written() {
        let whole = |text: &str| whole(&parse(text).unwrap());
        assert_eq!([whole("1"), whole("1.0"), whole("-2e2"), whole("1.5"), whole("\"1\""), whole("null")], [Some(1), Some(1), Some(-200), None, None, None]);
        assert_eq!([whole("1e300"), whole("-1e300"), whole("18446744073709551615")], [Some(i64::MAX), Some(i64::MIN), Some(i64::MAX)]);
    }
}

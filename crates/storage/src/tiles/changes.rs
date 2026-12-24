//! What changed between two contents of a tile, as facts and not as sentences: for each list of things,
//! how many were added, removed, ticked, unticked or changed, and the names of the first few. What does
//! not fit these facts is `other`. `rules/data-changes.ts` has the same shape for the page, which makes
//! the sentence.
//!
//! A list is an array of objects that each have an `id` of their own, a text or a number, by which they
//! are matched. Lists are found at the top of the contents and in objects below it, not inside a list's
//! things: a change deeper in one is a change of it.
//!
//! The names are text that somebody typed, or a stranger's: one line, cut, without control or direction
//! characters (as `shortName` there does it for the rules of a board).

use std::borrow::Cow;

use indexmap::IndexMap;
use serde::Serialize;
use serde_json::{Map, Value};

/// This many names of one kind of change are told; the count says how many there are.
const NAMES: usize = 5;
/// A name's length at most, the "…" of a cut one included.
const NAME_LENGTH: usize = 40;
/// Of a very long name only this much is looked at, in UTF-16 units.
const NAME_READ: usize = 1000;
/// This many lists are told of; a change in a further one is `other`.
const LISTS: usize = 5;
/// Objects inside objects are looked into for lists this deep.
const DEPTH: usize = 3;
const NAME_KEYS: [&str; 4] = ["text", "title", "name", "label"];
/// The keys that say a thing is ticked, when they hold true or false.
const TICK_KEYS: [&str; 6] = ["done", "checked", "ticked", "packed", "bought", "completed"];

type Thing = Map<String, Value>;
/// A list's things by their ids, in its order.
type Things<'a> = IndexMap<Id<'a>, &'a Thing>;

#[derive(PartialEq, Eq, Hash)]
enum Id<'a> {
    Text(&'a str),
    /// A number's bits.
    Number(u64),
}

/// Things of one list that had the same done to them: how many, and the names of the first that have one.
#[derive(Debug, Default, Serialize)]
pub(super) struct Told {
    count: usize,
    names: Vec<String>,
}

#[derive(Debug, Default, Serialize)]
pub(super) struct List {
    /// The list's key in the contents; empty when the contents are the list.
    list: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    added: Option<Told>,
    #[serde(skip_serializing_if = "Option::is_none")]
    removed: Option<Told>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ticked: Option<Told>,
    #[serde(skip_serializing_if = "Option::is_none")]
    unticked: Option<Told>,
    #[serde(skip_serializing_if = "Option::is_none")]
    changed: Option<Told>,
}

#[derive(Debug, Default, Serialize)]
pub(super) struct Changes {
    lists: Vec<List>,
    /// Something changed that `lists` does not say.
    other: bool,
}

/// How much of a change is told: in `Full` before somebody says yes to it. A thing that was ticked and
/// changed in any other way then counts as changed too, and what a tile without contents gets as added.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum Detail {
    Brief,
    Full,
}

/// What changed from `before` to `after`, both JSON; `None` within when nothing did. An error when it
/// cannot be told, such as for contents nested too deep.
pub(super) fn changes(before: &str, after: &str, detail: Detail) -> serde_json::Result<Option<Changes>> {
    let (before, after) = (parse(before)?, parse(after)?);
    if same(&before, &after) {
        return Ok(None);
    }
    let mut changes = Changes::default();
    let nothing = Value::Object(Map::new());
    let start = if detail == Detail::Full && before.is_null() && after.is_object() { &nothing } else { &before };
    changes.look("", Some(start), Some(&after), 0, detail);
    // They are not the same, so nothing found is something these facts have no word for.
    changes.other |= changes.lists.is_empty();
    Ok(Some(changes))
}

impl Changes {
    fn look(&mut self, key: &str, was: Option<&Value>, is: Option<&Value>, depth: usize, detail: Detail) {
        if let (Some(was), Some(is)) = (was, is)
            && same(was, is)
        {
            return;
        }
        if [was, is].into_iter().flatten().any(Value::is_array) {
            match (things(was), things(is)) {
                (Some(was), Some(is)) => self.compare(key, &was, &is, detail),
                _ => self.other = true,
            }
            return;
        }
        match (was, is) {
            (Some(Value::Object(was)), Some(Value::Object(is))) if depth < DEPTH => {
                for (key, value) in was {
                    self.look(key, Some(value), is.get(key), depth + 1, detail);
                }
                for (key, value) in is.iter().filter(|(key, _)| !was.contains_key(*key)) {
                    self.look(key, None, Some(value), depth + 1, detail);
                }
            }
            _ => self.other = true,
        }
    }

    fn compare(&mut self, key: &str, was: &Things, is: &Things, detail: Detail) {
        let mut list = List { list: short(key), ..List::default() };
        for (id, thing) in is {
            let Some(before) = was.get(id) else {
                note(&mut list.added, thing);
                continue;
            };
            if same_things(before, thing) {
                continue;
            }
            let ticked = ticked(before, thing);
            match ticked {
                Some((_, true)) => note(&mut list.ticked, thing),
                Some((_, false)) => note(&mut list.unticked, thing),
                None => {}
            }
            // A thing that was ticked and got another name is both.
            let more = ticked.is_none_or(|(key, _)| name(before) != name(thing) || (detail == Detail::Full && differ_beside(key, before, thing)));
            if more {
                note(&mut list.changed, thing);
            }
        }
        for (_, thing) in was.iter().filter(|(id, _)| !is.contains_key(*id)) {
            note(&mut list.removed, thing);
        }
        let stayed = was.keys().filter(|id| is.contains_key(*id));
        let moved = !stayed.eq(is.keys().filter(|id| was.contains_key(*id)));
        let any = [&list.added, &list.removed, &list.ticked, &list.unticked, &list.changed].iter().any(|told| told.is_some());
        let told = any && self.lists.len() < LISTS;
        self.other |= moved || !told;
        if told {
            self.lists.push(list);
        }
    }
}

/// The things of a list; `None` when the value is no list of things with ids. No value is an empty list.
fn things(value: Option<&Value>) -> Option<Things<'_>> {
    let list = match value {
        None | Some(Value::Null) => return Some(Things::new()),
        Some(value) => value.as_array()?,
    };
    let mut things = Things::with_capacity(list.len());
    for thing in list {
        let thing = thing.as_object()?;
        let id = match thing.get("id")? {
            Value::String(id) => Id::Text(id),
            // Zero has two signs, and is one id.
            Value::Number(id) => Id::Number((id.as_f64()? + 0.0).to_bits()),
            _ => return None,
        };
        if things.insert(id, thing).is_some() {
            return None;
        }
    }
    Some(things)
}

/// The key by which a thing was ticked (true) or unticked (false).
fn ticked(before: &Thing, after: &Thing) -> Option<(&'static str, bool)> {
    let tick = |thing: &Thing, key| match thing.get(key) {
        None | Some(Value::Null) => Some(false),
        Some(value) => value.as_bool(),
    };
    TICK_KEYS.into_iter().find_map(|key| {
        let (was, is) = (tick(before, key)?, tick(after, key)?);
        (was != is).then_some((key, is))
    })
}

fn note(told: &mut Option<Told>, thing: &Thing) {
    let told = told.get_or_insert_default();
    told.count += 1;
    if told.names.len() < NAMES {
        told.names.extend(name(thing));
    }
}

/// What a thing is called; `None` when it has no name that can be shown.
fn name(thing: &Thing) -> Option<String> {
    NAME_KEYS.iter().filter_map(|key| thing.get(*key)?.as_str()).map(short).find(|name| !name.is_empty())
}

fn short(text: &str) -> String {
    let mut read = 0;
    let shown = text.chars().take_while(|c| {
        read += c.len_utf16();
        read <= NAME_READ
    });
    let shown: String = shown.map(|c| if hidden(c) { ' ' } else { c }).collect();
    let line = shown.split(' ').filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ");
    match line.char_indices().nth(NAME_LENGTH) {
        None => line,
        Some(_) => {
            let cut: String = line.chars().take(NAME_LENGTH - 1).collect();
            format!("{}…", cut.trim_end())
        }
    }
}

/// White space, control and direction characters, and what stands for a broken character.
fn hidden(c: char) -> bool {
    c.is_whitespace() || c.is_control() || matches!(c, '\u{61c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}' | '\u{fffd}')
}

/// Whether two values are the same; the order of an object's keys does not count, nor how a number is
/// written.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        (Value::Array(a), Value::Array(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b)),
        (Value::Object(a), Value::Object(b)) => same_things(a, b),
        _ => a == b,
    }
}

fn same_things(a: &Thing, b: &Thing) -> bool {
    a.len() == b.len() && a.iter().all(|(key, a)| b.get(key).is_some_and(|b| same(a, b)))
}

/// Whether two things differ in anything but `key`.
fn differ_beside(key: &str, a: &Thing, b: &Thing) -> bool {
    let others = |thing: &Thing| thing.keys().filter(|other| *other != key).count();
    others(a) != others(b) || a.iter().any(|(other, a)| other != key && !b.get(other).is_some_and(|b| same(a, b)))
}

fn parse(json: &str) -> serde_json::Result<Value> {
    serde_json::from_str(&whole(json))
}

/// JSON may hold half of a character of two UTF-16 units, as a text that a page cut in its middle does,
/// and Rust's text may not: such a half becomes a replacement character.
fn whole(json: &str) -> Cow<'_, str> {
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

    fn told(before: &Value, after: &Value, detail: Detail) -> Value {
        json!(changes(&before.to_string(), &after.to_string(), detail).unwrap())
    }

    fn brief(before: Value, after: Value) -> Value {
        told(&before, &after, Detail::Brief)
    }

    fn full(before: Value, after: Value) -> Value {
        told(&before, &after, Detail::Full)
    }

    fn milk() -> Value {
        json!({ "id": "a", "text": "Milk", "done": false })
    }

    fn flour() -> Value {
        json!({ "id": "b", "text": "Flour", "done": false })
    }

    #[test]
    fn names_what_was_added_and_removed() {
        assert_eq!(
            brief(json!({ "items": [flour()] }), json!({ "items": [milk()] })),
            json!({ "lists": [{ "list": "items", "added": { "count": 1, "names": ["Milk"] }, "removed": { "count": 1, "names": ["Flour"] } }], "other": false })
        );
    }

    #[test]
    fn tells_ticked_unticked_and_changed_apart() {
        let before = json!({ "items": [
            { "id": 1, "text": "Milk", "done": false }, { "id": 2, "text": "Flour", "done": true }, { "id": 3, "title": "Eggs" }, { "id": "d", "text": "Tea", "packed": false },
        ] });
        let after = json!({ "items": [
            { "id": 1, "text": "Milk", "done": true }, { "id": 2, "text": "Flour", "done": false }, { "id": 3, "title": "Six eggs" }, { "id": "d", "text": "Green tea", "packed": true },
        ] });
        assert_eq!(
            brief(before, after),
            json!({ "lists": [{
                "list": "items",
                "ticked": { "count": 2, "names": ["Milk", "Green tea"] },
                "unticked": { "count": 1, "names": ["Flour"] },
                "changed": { "count": 2, "names": ["Six eggs", "Green tea"] },
            }], "other": false })
        );
    }

    #[test]
    fn a_change_inside_a_thing_is_a_change_of_it_and_no_tick() {
        let chore = |done: Value| json!({ "chores": [{ "id": "c", "name": "Bathroom", "done": done }] });
        assert_eq!(
            brief(chore(json!([])), chore(json!([{ "period": "2026-12-21", "by": "alex" }]))),
            json!({ "lists": [{ "list": "chores", "changed": { "count": 1, "names": ["Bathroom"] } }], "other": false })
        );
    }

    #[test]
    fn finds_lists_below_the_top_the_contents_themselves_and_new_ones() {
        assert_eq!(
            brief(json!({ "week": { "mon": [milk()] } }), json!({ "week": { "mon": [milk(), flour()] } })),
            json!({ "lists": [{ "list": "mon", "added": { "count": 1, "names": ["Flour"] } }], "other": false })
        );
        assert_eq!(brief(json!([milk()]), json!([])), json!({ "lists": [{ "list": "", "removed": { "count": 1, "names": ["Milk"] } }], "other": false }));
        assert_eq!(brief(json!({}), json!({ "items": [milk()] })), json!({ "lists": [{ "list": "items", "added": { "count": 1, "names": ["Milk"] } }], "other": false }));
        // Deeper than it looks.
        assert_eq!(brief(json!({ "a": { "b": { "c": { "d": [] } } } }), json!({ "a": { "b": { "c": { "d": [milk()] } } } })), json!({ "lists": [], "other": true }));
    }

    #[test]
    fn counts_all_and_names_five() {
        let many: Vec<_> = (0..12).map(|n| json!({ "id": n, "label": format!("Thing {n}") })).collect();
        assert_eq!(
            brief(json!({ "many": [] }), json!({ "many": many }))["lists"][0]["added"],
            json!({ "count": 12, "names": ["Thing 0", "Thing 1", "Thing 2", "Thing 3", "Thing 4"] })
        );
        assert_eq!(brief(json!([]), json!([{ "id": 1, "amount": 5 }, { "id": 2, "text": " \n " }]))["lists"][0]["added"], json!({ "count": 2, "names": [] }));
    }

    #[test]
    fn what_no_list_says_is_something_else() {
        for (what, before, after) in [
            ("a plain value", json!({ "title": "A" }), json!({ "title": "B" })),
            ("a list of texts", json!({ "tags": ["a"] }), json!({ "tags": ["b"] })),
            ("things without ids", json!({ "rows": [{ "v": 1 }] }), json!({ "rows": [{ "v": 2 }] })),
            ("two things with one id", json!([milk(), milk()]), json!([milk()])),
            ("one id written in two ways", json!([{ "id": 1 }, { "id": 1.0, "v": 1 }]), json!([])),
            ("only the order", json!([milk(), flour()]), json!([flour(), milk()])),
            ("contents of another kind", json!([milk()]), json!("text")),
            ("an empty list that was not there", json!({}), json!({ "items": [] })),
        ] {
            assert_eq!(brief(before, after), json!({ "lists": [], "other": true }), "{what}");
        }
        assert_eq!(
            brief(json!({ "items": [milk()], "sort": "name" }), json!({ "items": [], "sort": "aisle" })),
            json!({ "lists": [{ "list": "items", "removed": { "count": 1, "names": ["Milk"] } }], "other": true })
        );
    }

    #[test]
    fn further_lists_are_something_else_so_that_a_summary_stays_small() {
        let lists = |things: Value| Value::Object((0..30).map(|n| (format!("l{n}"), things.clone())).collect());
        let told = brief(lists(json!([])), lists(json!([{ "id": 1, "text": "x" }])));
        assert_eq!((told["lists"].as_array().unwrap().len(), &told["other"]), (LISTS, &json!(true)));
    }

    #[test]
    fn a_yes_before_it_happens_is_told_in_full() {
        let (before, after) = (json!([{ "id": "a", "text": "Milk", "amount": 1 }]), json!([{ "id": "a", "text": "Milk", "amount": 900, "done": true }]));
        let milk_alone = json!({ "count": 1, "names": ["Milk"] });
        assert_eq!(brief(before.clone(), after.clone())["lists"], json!([{ "list": "", "ticked": milk_alone }]));
        assert_eq!(full(before, after)["lists"], json!([{ "list": "", "ticked": milk_alone, "changed": milk_alone }]));
        assert_eq!(full(json!([milk()]), json!([{ "done": true, "id": "a", "text": "Milk" }]))["lists"], json!([{ "list": "", "ticked": milk_alone }]));

        // What a tile without contents gets is added to it.
        assert_eq!(full(json!(null), json!({ "items": [milk()] })), json!({ "lists": [{ "list": "items", "added": milk_alone }], "other": false }));
        assert_eq!(full(json!(null), json!({ "items": [milk()], "title": "A" })), json!({ "lists": [{ "list": "items", "added": milk_alone }], "other": true }));
        for nothing_to_say in [json!({}), json!([]), json!("text"), json!(7)] {
            assert_eq!(full(json!(null), nothing_to_say), json!({ "lists": [], "other": true }));
        }
    }

    #[test]
    fn the_order_of_keys_and_how_a_number_is_written_change_nothing() {
        for (before, after) in [("null", "null"), (r#"{"a":1,"b":[1.0]}"#, r#"{"b":[1],"a":1e0}"#), (r#"{"a":"\u0041"}"#, r#"{"a":"A"}"#)] {
            assert!(changes(before, after, Detail::Full).unwrap().is_none(), "{before} {after}");
        }
    }

    #[test]
    fn what_is_nested_too_deep_cannot_be_told() {
        let deep = format!("{}{}", "[".repeat(100_000), "]".repeat(100_000));
        assert!(changes("{}", &deep, Detail::Brief).is_err());
    }

    #[test]
    fn names_are_as_the_rules_have_them() {
        let cases = parse(include_str!("../../../../docs/test-vectors/names.json")).unwrap();
        for case in cases["names"].as_array().unwrap() {
            assert_eq!(short(case[0].as_str().unwrap()), case[1], "{case}");
        }
        let named = |thing: Value| name(thing.as_object().unwrap());
        assert_eq!(named(json!({ "label": "Label", "name": "Name", "title": " ", "text": 7 })), Some("Name".into()));
        assert_eq!(named(json!({ "amount": 5 })), None);
    }

    #[test]
    fn half_characters_are_read_and_escapes_stay_what_they_were() {
        for (json, read) in [
            (r#""\ud83d""#, "\u{fffd}"),
            (r#""\ude00\ud83d\ude00\uD83D""#, "\u{fffd}😀\u{fffd}"),
            (r#""\\ud83d \"\ud83d\n""#, "\\ud83d \"\u{fffd}\n"),
            (r#""\ud83dé""#, "\u{fffd}é"),
        ] {
            assert_eq!(parse(json).unwrap(), read, "{json}");
        }
        for broken in [r#""\ud8"#, r#""\ud83"#, "\"\\ud83d\\", r#""\ud83é""#] {
            assert!(parse(broken).is_err(), "{broken}");
        }
    }
}

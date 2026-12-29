//! What a tool takes. It is said once, as the JSON Schema that an app reads, and whatever the app sends is held against that.

use regex::Regex;
use serde_json::{Map, Value, json};
use tilee_rules::clock;
use tilee_rules::json::{same, whole};
use tilee_rules::text::units;

/// An object that has these fields and no other.
pub(super) fn object<const N: usize>(needed: &[&str], fields: [(&str, Value); N]) -> Value {
    let fields: Map<_, _> = fields.into_iter().map(|(name, field)| (name.to_owned(), field)).collect();
    let mut object = json!({ "type": "object", "properties": fields, "additionalProperties": false });
    if !needed.is_empty() {
        object["required"] = needed.into();
    }
    object
}

/// A schema with a word about what it is for.
pub(super) fn about(schema: Value, what: &str) -> Value {
    let Value::Object(mut schema) = schema else { return schema };
    schema.insert("description".into(), what.into());
    schema.into()
}

/// What is wrong with `value`, and where in it.
pub(super) fn check(schema: &Value, value: &Value) -> Result<(), String> {
    let mut path = Vec::new();
    fits(schema, value, &mut path).map_err(|what| if path.is_empty() { what } else { format!("{}: {what}", path.join(".")) })
}

/// Only what the tools' schemas have is known here.
fn fits(schema: &Value, value: &Value, path: &mut Vec<String>) -> Result<(), String> {
    let Value::Object(schema) = schema else { return Ok(()) };
    for (rule, wants) in schema {
        let says = |what: &str| Err(format!("{what} {wants}"));
        let is_over = |length: usize| wants.as_u64().is_none_or(|most| length as u64 > most);
        let is_under = |length: usize| wants.as_u64().is_none_or(|least| (length as u64) < least);
        match (rule.as_str(), value) {
            ("description", _) => {}
            ("const", _) if !same(wants, value) => return says("it is"),
            ("enum", _) if !wants.as_array().is_some_and(|known| known.contains(value)) => return says("it is one of"),
            ("type", _) => {
                let mut types = wants.as_array().map_or(std::slice::from_ref(wants), Vec::as_slice).iter().filter_map(Value::as_str);
                if !types.any(|name| is(name, value)) {
                    return says("its type is");
                }
            }
            ("oneOf", _) => {
                let mut schemas = wants.as_array().into_iter().flatten();
                if !schemas.any(|schema| fits(schema, value, &mut path.clone()).is_ok()) {
                    return says("it fits none of");
                }
            }
            ("minimum", Value::Number(_)) if value.as_f64() < wants.as_f64() => return says("it is at least"),
            ("maximum", Value::Number(_)) if value.as_f64() > wants.as_f64() => return says("it is at most"),
            ("minLength", Value::String(text)) if is_under(units(text)) => return says("its characters are at least"),
            ("maxLength", Value::String(text)) if is_over(units(text)) => return says("its characters are at most"),
            ("pattern", Value::String(text)) if !matches(wants, text) => return says("it is written as"),
            ("format", Value::String(text)) if clock::moment(text).is_none() => return Err("it is a date and time with its offset, such as 2026-12-24T18:00:00+01:00".into()),
            ("minItems", Value::Array(items)) if is_under(items.len()) => return says("it has at least so many items:"),
            ("maxItems", Value::Array(items)) if is_over(items.len()) => return says("it has at most so many items:"),
            ("items", Value::Array(items)) => {
                for (at, item) in items.iter().enumerate() {
                    within(wants, item, at.to_string(), path)?;
                }
            }
            ("required", Value::Object(fields)) => {
                let missing = wants.as_array().into_iter().flatten().filter_map(Value::as_str).find(|name| !fields.contains_key(*name));
                if let Some(missing) = missing {
                    return Err(format!("it needs {missing}"));
                }
            }
            ("properties", Value::Object(fields)) => {
                for (name, field) in fields {
                    let schema = wants.get(name).ok_or_else(|| format!("it has no {name:.40}"))?;
                    within(schema, field, name.clone(), path)?;
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn within(schema: &Value, value: &Value, name: String, path: &mut Vec<String>) -> Result<(), String> {
    path.push(name);
    fits(schema, value, path)?;
    path.pop();
    Ok(())
}

fn is(name: &str, value: &Value) -> bool {
    match value {
        Value::Null => name == "null",
        Value::Bool(_) => name == "boolean",
        Value::Number(_) => name == "integer" && whole(value).is_some(),
        Value::String(_) => name == "string",
        Value::Array(_) => name == "array",
        Value::Object(_) => name == "object",
    }
}

fn matches(pattern: &Value, text: &str) -> bool {
    pattern.as_str().and_then(|pattern| Regex::new(pattern).ok()).is_some_and(|pattern| pattern.is_match(text))
}

#[cfg(test)]
mod tests {
    use super::super::ALL;
    use super::*;

    const UNTIL: &str = "2026-12-24T18:00:00+01:00";

    fn says(name: &str, takes: &Value) -> Result<(), String> {
        check(&ALL.iter().find(|tool| tool.name == name).unwrap().takes, takes)
    }

    /// A routine that is right but for these fields.
    fn routine(fields: Value) -> Value {
        let mut routine = json!({ "title": "M", "prompt": "p", "schedule": { "kind": "every", "minutes": 15 } });
        for (name, field) in fields.as_object().unwrap() {
            routine[name] = field.clone();
        }
        routine
    }

    fn daily(fields: Value) -> Value {
        let mut schedule = json!({ "kind": "daily", "times": ["07:00"] });
        for (name, field) in fields.as_object().unwrap() {
            schedule[name] = field.clone();
        }
        routine(json!({ "schedule": schedule }))
    }

    #[test]
    fn a_tool_takes_what_its_schema_says() {
        let good = [
            ("list_tiles", json!({})),
            ("read_tile_data", json!({ "tile": "todo" })),
            ("read_tile_data", json!({ "tile": "@bob/shop", "pointer": "/a", "offset": 0, "limit": 200 })),
            ("change_tile_data", json!({ "tile": "todo", "changes": [{ "op": "add", "path": "/items/-", "value": { "a": 1 } }, { "op": "remove", "path": "/b" }], "base": null })),
            ("write_tile_data", json!({ "tile": "todo", "data": { "a": [1, null] }, "base": null })),
            ("write_tile_data", json!({ "tile": "todo", "data": null, "base": "2026-01-01T00:00:00.000Z" })),
            ("read_today", json!({})),
            ("set_today_entry", json!({ "tile": "todo", "reason": "", "until": "2026-12-24T18:00:00.000Z" })),
            ("set_today_entry", json!({ "tile": "@bob/shop", "reason": "r", "until": UNTIL, "first": true })),
            ("remove_today_entry", json!({ "tile": "todo" })),
            ("set_today_note", json!({ "text": "Rain", "until": UNTIL })),
            ("remove_today_note", json!({})),
            ("list_routines", json!({})),
            ("propose_routine", daily(json!({ "times": ["07:00", "23:59"] }))),
            ("propose_routine", routine(json!({ "tile": "todo", "wants_write": ["notes"], "quiet": true }))),
            ("ask_assistant", json!({ "message": "hi" })),
            ("ask_assistant", json!({ "message": "hi", "key": "abcdefgh", "wait_seconds": 55 })),
            ("get_assistant_reply", json!({ "run": "run_abcdefgh" })),
            ("get_assistant_reply", json!({ "run": "run_abcdefgh", "wait_seconds": 0 })),
        ];
        for (name, takes) in &good {
            assert_eq!(says(name, takes), Ok(()), "{name} {takes}");
        }
        assert!(ALL.iter().all(|tool| good.iter().any(|(name, _)| *name == tool.name)));
    }

    #[test]
    fn it_says_what_is_wrong_and_where() {
        let wrong = [
            ("list_tiles", json!({ "x": 1 }), "it has no x"),
            ("read_tile_data", json!({ "tile": "todo", "limit": 201 }), "limit: it is at most 200"),
            ("read_tile_data", json!({ "tile": "todo", "offset": -1 }), "offset: it is at least 0"),
            ("read_tile_data", json!({ "tile": "todo", "offset": 1.5 }), "offset: its type is \"integer\""),
            ("read_tile_data", json!({ "tile": "todo", "pointer": "x".repeat(501) }), "pointer: its characters are at most 500"),
            ("read_tile_data", json!({}), "it needs tile"),
            ("read_tile_data", json!([]), "its type is \"object\""),
            ("write_tile_data", json!({ "tile": "todo", "data": 1 }), "it needs base"),
            ("change_tile_data", json!({ "tile": "todo", "changes": [{ "op": "add", "path": "/a", "value": 1 }] }), "it needs base"),
            ("change_tile_data", json!({ "tile": "todo", "changes": [], "base": null }), "changes: it has at least so many items: 1"),
            (
                "change_tile_data",
                json!({ "tile": "todo", "changes": [{ "op": "remove", "path": "/a" }, { "op": "move", "path": "/a" }], "base": null }),
                "changes.1.op: it is one of [\"add\",\"remove\",\"replace\",\"test\"]",
            ),
            ("change_tile_data", json!({ "tile": "todo", "changes": [{ "op": "remove", "path": "/a", "from": "/b" }], "base": null }), "changes.0: it has no from"),
            ("set_today_entry", json!({ "tile": "todo", "reason": "r".repeat(81), "until": UNTIL }), "reason: its characters are at most 80"),
            ("set_today_entry", json!({ "tile": "todo", "reason": "r", "until": UNTIL, "first": "yes" }), "first: its type is \"boolean\""),
            ("set_today_entry", json!({ "tile": "todo", "reason": "r", "until": "tomorrow" }), "until: it is a date and time with its offset, such as 2026-12-24T18:00:00+01:00"),
            ("set_today_note", json!({ "text": "", "until": UNTIL }), "text: its characters are at least 1"),
            ("ask_assistant", json!({ "message": "x".repeat(8001) }), "message: its characters are at most 8000"),
            ("ask_assistant", json!({ "message": "hi", "wait_seconds": 56 }), "wait_seconds: it is at most 55"),
        ];
        for (name, takes, what) in &wrong {
            assert_eq!(says(name, takes).unwrap_err(), *what, "{name} {takes:.80}");
        }
    }

    #[test]
    fn it_takes_nothing_else() {
        let wrong = [
            ("read_tile_data", json!({ "tile": "Todo" })),
            ("write_tile_data", json!({ "tile": "todo", "data": 1, "base": 5 })),
            ("write_tile_data", json!({ "tile": "@x", "data": 1, "base": null })),
            ("set_today_entry", json!({ "tile": "todo", "reason": "r" })),
            ("remove_today_entry", json!({ "tile": "" })),
            ("set_today_note", json!({ "text": "x".repeat(121), "until": UNTIL })),
            ("propose_routine", routine(json!({ "schedule": { "kind": "every", "minutes": 14 } }))),
            ("propose_routine", routine(json!({ "schedule": { "kind": "monthly" } }))),
            ("propose_routine", daily(json!({ "times": ["24:00"] }))),
            ("propose_routine", daily(json!({ "times": [] }))),
            ("propose_routine", daily(json!({ "days": ["someday"] }))),
            ("propose_routine", daily(json!({ "minutes": 15 }))),
            ("propose_routine", routine(json!({ "title": "x".repeat(61) }))),
            ("propose_routine", routine(json!({ "tile": "@bob/shop" }))),
            ("propose_routine", routine(json!({ "approved": true }))),
            ("ask_assistant", json!({ "message": "" })),
            ("ask_assistant", json!({ "message": "hi", "key": "short" })),
            ("ask_assistant", json!({ "message": "hi", "wait_seconds": 1.5 })),
            ("get_assistant_reply", json!({ "run": "abc" })),
        ];
        for (name, takes) in &wrong {
            assert!(says(name, takes).is_err(), "{name} {takes:.80}");
        }
    }

    /// A word that [`fits`] does not know would hold nothing back.
    #[test]
    fn every_word_of_the_schemas_is_known() {
        const KNOWN: [&str; 16] = [
            "additionalProperties",
            "const",
            "description",
            "enum",
            "format",
            "items",
            "maxItems",
            "maxLength",
            "maximum",
            "minItems",
            "minLength",
            "minimum",
            "oneOf",
            "pattern",
            "required",
            "type",
        ];
        fn look(schema: &Value) {
            for (word, value) in schema.as_object().into_iter().flatten() {
                match word.as_str() {
                    "properties" => value.as_object().unwrap().values().for_each(look),
                    "oneOf" => value.as_array().unwrap().iter().for_each(look),
                    "items" => look(value),
                    "additionalProperties" => assert_eq!(value, false),
                    "format" => assert_eq!(value, "date-time"),
                    "pattern" => assert!(Regex::new(value.as_str().unwrap()).is_ok(), "{value}"),
                    word => assert!(KNOWN.contains(&word), "{word}"),
                }
            }
        }
        ALL.iter().for_each(|tool| look(&tool.takes));
    }
}

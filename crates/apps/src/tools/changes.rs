//! Changes to parts of what a tile holds, written as in JSON Patch (RFC 6902), which language models know.
//!
//! Its `move` and `copy` are not taken: an app says the same with the others, and with copies of copies a short message could
//! make the data as large as it likes.

use serde::Deserialize;
use serde_json::Value;
use tilee_rules::json::same;

use super::text::{leads_nowhere, part};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub(super) enum Change {
    Add {
        path: String,
        value: Value,
    },
    Replace {
        path: String,
        value: Value,
    },
    Remove {
        path: String,
    },
    /// Changes nothing, and lets nothing be changed where there is something else.
    Test {
        path: String,
        value: Value,
    },
}

/// The data after these changes, each made to what the one before it left; or which of them cannot be made, and why.
pub(super) fn changed(mut data: Value, changes: Vec<Change>) -> Result<Value, String> {
    for (at, change) in changes.into_iter().enumerate() {
        change.make(&mut data).map_err(|why| format!("changes.{at}: {why}"))?;
    }
    Ok(data)
}

impl Change {
    fn make(self, data: &mut Value) -> Result<(), String> {
        match self {
            Self::Add { path, value } => {
                let Some((within, name)) = path.rsplit_once('/') else {
                    *place(data, &path)? = value;
                    return Ok(());
                };
                match place(data, within)? {
                    Value::Object(fields) => {
                        fields.insert(unescaped(name), value);
                    }
                    Value::Array(items) if name == "-" => items.push(value),
                    Value::Array(items) if index(name).is_some_and(|at| at <= items.len()) => items.insert(index(name).unwrap_or_default(), value),
                    other => return Err(leads_nowhere(&path, within, other)),
                }
            }
            Self::Replace { path, value } => *place(data, &path)? = value,
            Self::Remove { path } => {
                part(data, &path)?;
                let Some((within, name)) = path.rsplit_once('/') else { return Err("the whole data can be replaced, but not removed".into()) };
                match place(data, within)? {
                    // The others stay in their order.
                    Value::Object(fields) => _ = fields.shift_remove(&unescaped(name)),
                    Value::Array(items) => _ = index(name).map(|at| items.remove(at)),
                    _ => {}
                }
            }
            Self::Test { path, value } => {
                if !same(part(data, &path)?, &value) {
                    return Err(format!("{path} holds something else; read that part again"));
                }
            }
        }
        Ok(())
    }
}

/// The part that a pointer leads to, to be changed.
fn place<'a>(data: &'a mut Value, pointer: &str) -> Result<&'a mut Value, String> {
    part(data, pointer)?;
    data.pointer_mut(pointer).ok_or_else(String::new)
}

/// The last step of a pointer as the field's name that it is.
fn unescaped(name: &str) -> String {
    name.replace("~1", "/").replace("~0", "~")
}

/// The last step of a pointer as an item's place, which has one way to be written.
fn index(name: &str) -> Option<usize> {
    name.parse().ok().filter(|at: &usize| at.to_string() == name)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn after(data: &Value, changes: Value) -> Result<Value, String> {
        changed(data.clone(), serde_json::from_value(changes).unwrap())
    }

    #[test]
    fn parts_are_added_replaced_and_removed_and_the_rest_stays() {
        let data = json!({ "z": 1.5, "items": [{ "id": "a" }, { "id": "b" }], "a/b": { "m~n": null }, "k": "text" });
        let made = after(
            &data,
            json!([
                { "op": "add", "path": "/items/-", "value": { "id": "d" } },
                { "op": "add", "path": "/items/2", "value": { "id": "c" } },
                { "op": "add", "path": "/items/0/done", "value": true },
                { "op": "replace", "path": "/items/1/id", "value": "B" },
                { "op": "add", "path": "/a~1b/m~0n", "value": [0] },
                { "op": "add", "path": "/a~1b/~01", "value": 1 },
                { "op": "remove", "path": "/z" },
            ]),
        );
        let wanted = json!({ "items": [{ "id": "a", "done": true }, { "id": "B" }, { "id": "c" }, { "id": "d" }], "a/b": { "m~n": [0], "~1": 1 }, "k": "text" });
        // As a text, since the order of the fields has to stay too.
        assert_eq!(made.unwrap().to_string(), wanted.to_string());
        assert_eq!(after(&json!([1, 2, 3]), json!([{ "op": "remove", "path": "/0" }, { "op": "remove", "path": "/1" }])), Ok(json!([2])));
        assert_eq!(after(&json!([]), json!([{ "op": "add", "path": "/0", "value": 1 }])), Ok(json!([1])));
    }

    #[test]
    fn the_whole_is_a_part_too() {
        let whole = |op: &str| json!([{ "op": op, "path": "", "value": { "items": [] } }, { "op": "add", "path": "/items/-", "value": 1 }]);
        assert_eq!(after(&Value::Null, whole("add")), Ok(json!({ "items": [1] })));
        assert_eq!(after(&json!([5]), whole("replace")), Ok(json!({ "items": [1] })));
        assert_eq!(after(&json!([5]), json!([{ "op": "remove", "path": "" }])), Err("changes.0: the whole data can be replaced, but not removed".into()));
    }

    #[test]
    fn a_test_holds_the_changes_back_where_there_is_something_else() {
        let data = json!({ "items": [{ "id": 1, "of": { "a": 1, "b": 2 } }] });
        let test = |path: &str, value: Value| after(&data, json!([{ "op": "test", "path": path, "value": value }, { "op": "remove", "path": "/items/0" }]));
        // Neither the order of the fields counts nor how a number is written.
        assert_eq!(test("/items/0/of", json!({ "b": 2.0, "a": 1 })), Ok(json!({ "items": [] })));
        assert_eq!(test("/items/0/id", 2.into()), Err("changes.0: /items/0/id holds something else; read that part again".into()));
        assert!(test("/items/1/id", 1.into()).is_err());
    }

    #[test]
    fn what_cannot_be_changed_is_said_with_how_far_the_path_leads() {
        let data = json!({ "items": [1, 2], "name": "x" });
        let list = "/items is {\"type\":\"array\",\"chars\":5,\"length\":2}";
        for (change, why) in [
            (json!({ "op": "add", "path": "/items/3", "value": 0 }), format!("/items/3 leads nowhere: {list}")),
            (json!({ "op": "add", "path": "/items/01", "value": 0 }), format!("/items/01 leads nowhere: {list}")),
            (json!({ "op": "add", "path": "/items/+1", "value": 0 }), format!("/items/+1 leads nowhere: {list}")),
            (json!({ "op": "replace", "path": "/items/-", "value": 0 }), format!("/items/- leads nowhere: {list}")),
            (json!({ "op": "remove", "path": "/items/2" }), format!("/items/2 leads nowhere: {list}")),
            (json!({ "op": "add", "path": "/none/a", "value": 0 }), "/none leads nowhere: the data is {\"type\":\"object\",\"chars\":26,\"keys\":2}".into()),
            (json!({ "op": "add", "path": "/name/a", "value": 0 }), "/name/a leads nowhere: /name is {\"type\":\"string\",\"chars\":3,\"length\":1}".into()),
            (json!({ "op": "add", "path": "name", "value": 0 }), "a pointer is empty for the whole data, or starts with \"/\", such as /items/0/title".into()),
        ] {
            let changes = json!([{ "op": "add", "path": "/new", "value": 0 }, { "op": "remove", "path": "/new" }, change]);
            assert_eq!(after(&data, changes), Err(format!("changes.2: {why}")), "{change}");
        }
    }

    #[test]
    fn a_change_needs_what_it_is_about() {
        for change in [json!({ "op": "add", "path": "/a" }), json!({ "op": "test", "path": "/a" }), json!({ "op": "copy", "path": "/a", "from": "/b" }), json!({ "op": "remove" })]
        {
            assert!(serde_json::from_value::<Change>(change.clone()).is_err(), "{change}");
        }
        assert!(serde_json::from_value::<Change>(json!({ "op": "add", "path": "/a", "value": null })).is_ok());
    }
}

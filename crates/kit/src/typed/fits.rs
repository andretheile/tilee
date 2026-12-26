//! Whether an answer is what its route says that it is, for the tests of those that are put together by hand.

use std::collections::BTreeSet;

use serde_json::{Map, Value};

use super::{Call, Form};

/// Why this is not what the call says it gives.
pub(crate) fn answer(Call { says, .. }: &Call, given: &Value) -> Result<(), String> {
    let mut form = Form::default();
    says(&mut form);
    let types = form.types.written.take_definitions(true);
    form.answer.map_or(Ok(()), |schema| Types(&types).fits(schema.as_value(), given))
}

struct Types<'a>(&'a Map<String, Value>);

impl Types<'_> {
    fn fits(&self, schema: &Value, given: &Value) -> Result<(), String> {
        let known = self.names(schema, given)?;
        let unknown = given.as_object().and_then(|fields| fields.keys().find(|name| !known.as_ref().is_none_or(|known| known.contains(*name))));
        unknown.map_or(Ok(()), |name| Err(format!("nobody says that there is `{name}` in {given}")))
    }

    /// The fields that the schema knows of what was given, or `None` where it may have any.
    fn names(&self, schema: &Value, given: &Value) -> Result<Option<BTreeSet<String>>, String> {
        let mut known = Some(BTreeSet::new());
        let mut knows = |more: Option<BTreeSet<String>>| match (&mut known, more) {
            (Some(known), Some(more)) => known.extend(more),
            (known, _) => *known = None,
        };
        if schema == &Value::Bool(true) || schema.as_object().is_some_and(|schema| schema.keys().all(|key| key == "description" || key == "default")) {
            return Ok(None);
        }
        let wrong = |what: &str| Err(format!("{given} is not {what}"));
        if let Some(name) = schema["$ref"].as_str() {
            let name = name.trim_start_matches("#/$defs/");
            knows(self.names(&self.0[name], given).map_err(|why| format!("{name}: {why}"))?);
        }
        if schema.get("const").is_some_and(|word| word != given) || schema["enum"].as_array().is_some_and(|words| !words.contains(given)) {
            return wrong(&schema.to_string());
        }
        let kinds = match &schema["type"] {
            Value::Array(kinds) => kinds.iter().filter_map(Value::as_str).collect(),
            kind => Vec::from_iter(kind.as_str()),
        };
        if !kinds.is_empty() && !kinds.iter().any(|kind| is(kind, given)) {
            return wrong(&kinds.join(" or "));
        }
        for one_of in ["oneOf", "anyOf"].into_iter().filter_map(|key| schema[key].as_array()) {
            let mut fitting = one_of.iter().map(|one| self.names(one, given)).collect::<Vec<_>>();
            // Of several, the one that knows the most of it.
            fitting.sort_by_key(|names| names.as_ref().map_or(0, |names| names.as_ref().map_or(usize::MAX, |names| names.len() + 1)));
            knows(fitting.pop().unwrap_or(Ok(None))?);
        }
        match given {
            Value::Object(fields) => {
                if let Some(name) = schema["required"].as_array().into_iter().flatten().filter_map(Value::as_str).find(|name| !fields.contains_key(*name)) {
                    return Err(format!("there is no `{name}` in {given}"));
                }
                for (name, field) in fields {
                    let says = schema["properties"].get(name).or_else(|| schema.get("additionalProperties").filter(|each| !each.is_boolean()));
                    if let Some(says) = says {
                        self.fits(says, field).map_err(|why| format!("{name}: {why}"))?;
                        knows(Some([name.clone()].into()));
                    }
                }
                // It says of itself that there may be more.
                if schema["additionalProperties"] == true {
                    knows(None);
                }
            }
            Value::Array(list) => {
                let each = schema["prefixItems"].as_array().map(|each| each.iter().collect::<Vec<_>>());
                for (at, one) in list.iter().enumerate() {
                    let says = each.as_ref().and_then(|each| each.get(at).copied()).or_else(|| schema.get("items"));
                    says.map_or(Ok(()), |says| self.fits(says, one)).map_err(|why| format!("{at}: {why}"))?;
                }
            }
            _ => {}
        }
        Ok(known)
    }
}

fn is(kind: &str, given: &Value) -> bool {
    match kind {
        "null" => given.is_null(),
        "boolean" => given.is_boolean(),
        "integer" => given.is_i64() || given.is_u64(),
        "number" => given.is_number(),
        "string" => given.is_string(),
        "array" => given.is_array(),
        "object" => given.is_object(),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use axum::Json;
    use axum::extract::Path;
    use schemars::JsonSchema;
    use serde::Serialize;
    use serde_json::json;

    use crate::typed::get;
    use crate::{Answer, Routes, Who};

    #[derive(Serialize, JsonSchema)]
    #[serde(tag = "state", rename_all = "lowercase")]
    enum State {
        Open,
        Done { at: String },
    }

    #[derive(Serialize, JsonSchema)]
    struct Event {
        #[serde(flatten)]
        facts: Facts,
        at: u32,
    }

    /// The others are not said.
    #[derive(Serialize, JsonSchema)]
    #[schemars(extend("additionalProperties" = true))]
    struct Facts {
        kind: String,
    }

    async fn event() -> Json<Event> {
        Json(Event { facts: Facts { kind: "told".to_owned() }, at: 1 })
    }

    #[derive(Serialize, JsonSchema)]
    struct Task {
        id: u32,
        note: Option<String>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        parts: Vec<Self>,
        #[serde(flatten)]
        state: State,
    }

    async fn task(_: Path<String>) -> Answer<Json<Task>> {
        let part = Task { id: 2, note: None, parts: Vec::new(), state: State::Open };
        Ok(Json(Task { id: 1, note: None, parts: vec![part], state: State::Done { at: "noon".to_owned() } }))
    }

    #[test]
    fn an_answer_is_what_its_route_says() {
        let routes = Routes::new().at("/api/tasks/{id}", Who::PERSON, get(task));
        let is = |given| routes.gives("GET", "/api/tasks/1?all=1", &given);
        let part = json!({ "id": 2, "note": "x", "state": "open" });
        assert_eq!(is(json!({ "id": 1, "note": null, "state": "done", "at": "noon", "parts": [part] })), Ok(()));
        for wrong in [
            json!({ "id": 1, "state": "open" }),
            json!({ "id": "1", "note": null, "state": "open" }),
            json!({ "id": 1, "note": null, "state": "gone" }),
            json!({ "id": 1, "note": null, "state": "open", "at": "noon" }),
            json!({ "id": 1, "note": null, "state": "done" }),
            json!({ "id": 1, "note": null, "state": "open", "parts": [{ "id": 2 }] }),
            json!(null),
        ] {
            assert!(is(wrong.clone()).is_err(), "{wrong}");
        }
        // One may say that there is more than it says.
        let routes = Routes::new().at("/api/event", Who::PERSON, get(event));
        assert_eq!(routes.gives("GET", "/api/event", &json!({ "kind": "gone", "at": 1, "by": "anna" })), Ok(()));
        assert!(routes.gives("GET", "/api/event", &json!({ "kind": "gone", "by": "anna" })).is_err());
        // Of these nobody says anything.
        for (method, path) in [("POST", "/api/tasks/1"), ("GET", "/api/tasks"), ("GET", "/api/tasks/1/2")] {
            assert_eq!(routes.gives(method, path, &json!(null)), Ok(()));
        }
    }
}

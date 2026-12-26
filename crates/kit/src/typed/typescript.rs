//! What routes take and give, written as TypeScript.

use std::collections::BTreeMap;
use std::fmt::Write as _;

use schemars::generate::SchemaSettings;
use serde_json::{Map, Value};

use super::{Call, Form, Types};

const BEGINS: &str = "// What the page may ask of the hub, written from the hub's own routes (crates/kit/src/typed). Do not change it here:
// `pnpm api:types` writes it anew, and a test of the hub fails while it is not as its routes are.
";

impl Default for Types {
    fn default() -> Self {
        let settings = SchemaSettings::draft2020_12;
        Self { read: settings().for_deserialize().into_generator(), written: settings().for_serialize().into_generator() }
    }
}

/// The types of these calls, each at its path, and all types that they name.
pub(crate) fn written<'a>(calls: impl Iterator<Item = (&'a str, &'a Call)>) -> String {
    let mut form = Form::default();
    let mut routes = BTreeMap::new();
    for (path, Call { method, says }) in calls {
        says(&mut form);
        let parts = [("query", form.query.take()), ("body", form.body.take()), ("answer", form.answer.take())];
        let parts: Vec<_> = parts.into_iter().filter_map(|(part, schema)| Some(format!("{part}: {}", type_of(schema?.as_value())))).collect();
        // A path that ends in what may hold a "/" is written like any other: the page writes that one as "%2F".
        routes.insert((path.replace("{*", "{"), *method), parts.join("; "));
    }

    let mut types = BTreeMap::new();
    for (name, schema) in form.types.read.take_definitions(true).into_iter().chain(form.types.written.take_definitions(true)) {
        let text = format!("{}export type {name} = {};\n", about(&schema), type_of(&schema));
        let before = types.insert(name.clone(), text.clone());
        assert!(before.is_none_or(|before| before == text), "{name} is read in another form than it is written in: that takes two types with a name each");
    }
    let types: String = types.into_values().map(|text| format!("\n{text}")).collect();
    let routes: String = routes.into_iter().map(|((path, method), parts)| format!("  '{} {path}': {{ {parts} }};\n", method.to_uppercase())).collect();
    // A union that has a line for each starts on a line of its own.
    format!("{BEGINS}{types}\nexport interface Routes {{\n{routes}}}\n").replace(" \n", "\n")
}

/// What the type or the field says of itself in Rust.
fn about(schema: &Value) -> String {
    let text = schema["description"].as_str().unwrap_or_default();
    if text.is_empty() { String::new() } else { format!("/** {} */\n", text.replace("[`", "`").replace("`]", "`").replace('\n', " ")) }
}

fn type_of(schema: &Value) -> String {
    let nothing = Map::new();
    let schema = schema.as_object().unwrap_or(&nothing);
    let one_of = ["oneOf", "anyOf"].into_iter().find_map(|key| schema.get(key)?.as_array());
    let one_of = one_of.map(|some| any_of(some));
    if let Some(name) = schema.get("$ref").and_then(name_in) {
        // Beside its name stands what an enum says of which it is.
        let beside = schema.get("properties").and_then(Value::as_object).map(|fields| object(fields, schema.get("required")));
        beside.map_or(name.to_owned(), |beside| format!("{beside} & {name}"))
    } else if let Some(word) = schema.get("const") {
        literal(word)
    } else if let Some(words) = schema.get("enum").and_then(Value::as_array) {
        words.iter().map(literal).collect::<Vec<_>>().join(" | ")
    } else if let Some(fields) = schema.get("properties").and_then(Value::as_object) {
        let fields = object(fields, schema.get("required"));
        or_null(schema, one_of.map_or(fields.clone(), |one_of| format!("{fields} & ({one_of})")))
    } else if let Some(one_of) = one_of {
        one_of
    } else if let Some(each) = schema.get("items") {
        or_null(schema, format!("Array<{}>", type_of(each)))
    } else if let Some(each) = schema.get("prefixItems").and_then(Value::as_array) {
        or_null(schema, format!("[{}]", each.iter().map(type_of).collect::<Vec<_>>().join(", ")))
    } else {
        match schema.get("type") {
            Some(Value::Array(kinds)) => kinds.iter().map(|kind| plain(kind, schema)).collect::<Vec<_>>().join(" | "),
            Some(kind) => plain(kind, schema),
            None => {
                assert!(schema.keys().all(|key| key == "description" || key == "default"), "nobody has said yet how this is written in TypeScript: {schema:?}");
                "unknown".to_owned()
            }
        }
    }
}

/// A line for each where one of them says something of itself.
fn any_of(some: &[Value]) -> String {
    let says = |one: &Value| if one["properties"].is_object() { about(one) } else { String::new() };
    if some.iter().all(|one| says(one).is_empty()) {
        return some.iter().map(type_of).collect::<Vec<_>>().join(" | ");
    }
    some.iter().map(|one| format!("\n{}| {}", says(one), type_of(one))).collect()
}

/// The name of the type that a schema is of, as its `$ref` has it.
pub(super) fn name_in(is: &Value) -> Option<&str> {
    is.as_str()?.strip_prefix("#/$defs/")
}

/// This, or null where the schema has that among its kinds.
fn or_null(schema: &Map<String, Value>, is: String) -> String {
    let may_be_null = schema.get("type").and_then(Value::as_array).is_some_and(|kinds| kinds.iter().any(|kind| kind == "null"));
    if may_be_null { is + " | null" } else { is }
}

/// A field that may be left out is left out, and is never null, unless it says that null says something else
/// (`#[schemars(extend("null" = true))]`).
fn object(fields: &Map<String, Value>, required: Option<&Value>) -> String {
    let required = required.and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
    let mut text = String::from("{\n");
    for (name, field) in fields {
        let (mut mark, mut is) = ("", type_of(field));
        if !required.iter().any(|must| must == name) {
            mark = "?";
            if field["null"] != true {
                is.truncate(is.trim_end_matches(" | null").len());
            }
        }
        let line = format!("{}{name}{mark}: {is};", about(field));
        _ = writeln!(text, "  {}", line.replace('\n', "\n  "));
    }
    text + "}"
}

fn plain(kind: &Value, schema: &Map<String, Value>) -> String {
    match (kind.as_str().unwrap_or_default(), schema.get("additionalProperties")) {
        ("integer" | "number", _) => "number".to_owned(),
        ("object", None) => "Record<string, never>".to_owned(),
        ("object", Some(each)) => format!("Record<string, {}>", type_of(each)),
        (kind, _) => kind.to_owned(),
    }
}

fn literal(word: &Value) -> String {
    word.as_str().map_or_else(|| word.to_string(), |word| format!("'{word}'"))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::type_of;

    #[test]
    fn a_list_that_may_be_null_says_so() {
        let each = json!({ "$ref": "#/$defs/Note" });
        assert_eq!(type_of(&json!({ "type": "array", "items": each })), "Array<Note>");
        assert_eq!(type_of(&json!({ "type": ["array", "null"], "items": each })), "Array<Note> | null");
    }

    #[test]
    fn an_object_or_a_pair_that_may_be_null_says_so() {
        let fields = json!({ "url": { "type": "string" } });
        assert_eq!(type_of(&json!({ "type": ["object", "null"], "properties": fields, "required": ["url"] })), "{\n  url: string;\n} | null");
        let pair = json!([{ "type": "string" }, { "type": ["number", "null"] }]);
        assert_eq!(type_of(&json!({ "type": "array", "prefixItems": pair, "minItems": 2, "maxItems": 2 })), "[string, number | null]");
    }

    #[test]
    fn what_stands_beside_a_name_is_said_too() {
        let fields = json!({ "step": { "const": "link" } });
        assert_eq!(type_of(&json!({ "type": "object", "properties": fields, "required": ["step"], "$ref": "#/$defs/Link" })), "{\n  step: 'link';\n} & Link");
    }
}

//! What a tile gives for the `$1`, `$2` and so on of its query. Nothing else of what a page sends reaches a workspace.

use serde_json::Value;
use tilee_rules::clock;
use tilee_rules::manifest::Parameter;
use tilee_rules::text::units;

/// How long a text may be, in UTF-16 units.
const TEXT: usize = 1000;

/// Says what is wrong when there are not exactly as many values as the query has parameters, each of its kind or null.
pub(super) fn check(kinds: &[Parameter], values: &[Value]) -> Result<(), String> {
    if values.len() != kinds.len() {
        let names: Vec<_> = kinds.iter().map(ToString::to_string).collect();
        let (s, names) = (if kinds.len() == 1 { "" } else { "s" }, if names.is_empty() { String::new() } else { format!(" ({})", names.join(", ")) });
        return Err(format!("this query takes {} parameter{s}{names}, not {}", kinds.len(), values.len()));
    }
    for (at, (kind, value)) in kinds.iter().zip(values).enumerate() {
        if let Some(what) = fault(*kind, value) {
            return Err(format!("${} ({kind}) {what}", at + 1));
        }
    }
    Ok(())
}

fn fault(kind: Parameter, value: &Value) -> Option<&'static str> {
    match (kind, value) {
        (_, Value::Null) | (Parameter::Number, Value::Number(_)) | (Parameter::Boolean, Value::Bool(_)) => None,
        (Parameter::Text, Value::String(text)) if units(text) > TEXT => Some("has more than 1000 characters"),
        (Parameter::Text, Value::String(text)) if text.contains('\0') => Some("must not contain a NUL character"),
        (Parameter::Text, Value::String(_)) => None,
        (Parameter::Date, Value::String(date)) if clock::day(date).is_some() || clock::moment(date).is_some() => None,
        (Parameter::Text, _) => Some("must be a text"),
        (Parameter::Number, _) => Some("must be a finite number"),
        (Parameter::Boolean, _) => Some("must be true or false"),
        (Parameter::Date, _) => Some("must be a date such as \"2026-11-27\" or a date and time with its time zone, such as \"2026-11-27T07:00:00Z\""),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn each_value_is_of_its_kind_or_null() {
        let kinds = [Parameter::Text, Parameter::Number, Parameter::Date, Parameter::Boolean];
        let says = |values: Value| check(&kinds, values.as_array().unwrap()).err().unwrap_or_default();
        for good in [json!(["", 1.5, "2026-02-28", true]), json!([null, null, null, null]), json!(["x".repeat(1000), -1, "2026-11-27T07:00:00+01:00", false])] {
            assert_eq!(says(good), "");
        }
        assert_eq!(says(json!(["a", 1])), "this query takes 4 parameters (text, number, date, boolean), not 2");
        assert_eq!(
            (check(&[], &[json!(1)]), check(&kinds[..1], &[])),
            (Err("this query takes 0 parameters, not 1".into()), Err("this query takes 1 parameter (text), not 0".into()))
        );
        for (at, bad, what) in [
            (0, json!(1), "$1 (text) must be a text"),
            (0, json!("🥛".repeat(501)), "$1 (text) has more than 1000 characters"),
            (0, json!("a\0"), "$1 (text) must not contain a NUL character"),
            (1, json!("1"), "$2 (number) must be a finite number"),
            (2, json!("2026-02-30"), "$3 (date) must be a date such as"),
            (2, json!("2026-11-27T07:00:00"), "$3 (date) must be a date such as"),
            (3, json!(1), "$4 (boolean) must be true or false"),
        ] {
            let mut values = json!([null, null, null, null]);
            values[at] = bad;
            let said = says(values);
            assert!(said.starts_with(what), "{said}");
        }
    }
}

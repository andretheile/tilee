//! The fields of a JSON file that somebody writes by hand or by an agent, and what is said of one that is not right: what
//! the field must be, for the one who has to mend it.

use schemars::JsonSchema;
use serde::{Serialize, Serializer};
use serde_json::{Map, Value};

use crate::json;

/// The one version there is of a file's format.
#[derive(Clone, Copy, Debug, PartialEq, JsonSchema)]
#[schemars(inline, with = "u8", extend("const" = 1))]
pub(crate) struct Version;

impl Serialize for Version {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_u8(1)
    }
}

/// A whole number from `min` to `max`.
pub(crate) fn whole(value: Option<&Value>, min: u32, max: u32) -> Result<u32, String> {
    let value = some(value)?;
    if !value.is_number() {
        return Err("must be a number".into());
    }
    match json::whole(value) {
        None => Err("must be an integer".into()),
        Some(number) if number < min.into() => Err(format!("must be at least {min}")),
        Some(number) => u32::try_from(number).ok().filter(|number| *number <= max).ok_or_else(|| format!("must be at most {max}")),
    }
}

/// A text; `what` says which, where another value stands.
pub(crate) fn text<'a>(value: Option<&'a Value>, what: &str) -> Result<&'a str, String> {
    some(value)?.as_str().ok_or_else(|| format!("must be {what}"))
}

pub(crate) fn object(value: Option<&Value>) -> Result<&Map<String, Value>, String> {
    some(value)?.as_object().ok_or_else(|| "must be an object".into())
}

/// A field that is there and right; what is wrong with it goes to the others.
pub(crate) fn keep<T>(faults: &mut Vec<String>, field: &str, read: Option<Result<T, String>>) -> Option<T> {
    read?.map_err(|what| faults.push(format!("{field} {what}"))).ok()
}

/// `"a", "b" or "c"`.
pub(crate) fn one_of(words: impl IntoIterator<Item: std::fmt::Display>) -> String {
    let mut words: Vec<_> = words.into_iter().map(|word| format!("\"{word}\"")).collect();
    let last = words.pop().unwrap_or_default();
    if words.is_empty() { last } else { format!("{} or {last}", words.join(", ")) }
}

fn some(value: Option<&Value>) -> Result<&Value, String> {
    value.ok_or_else(|| "is required".into())
}

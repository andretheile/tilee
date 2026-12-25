//! What the server says of a value, as text, written as JSON.
//!
//! A number stays one where a page reads the same number from it, and is a text otherwise. A moment is written as the
//! board writes every moment. What a tile cannot show, such as bytes, is nothing.

use tilee_rules::db_answer::{VALUE_DEPTH, depth};

/// The server's numbers of the types that are not simply their text.
mod kinds {
    pub const BOOL: u32 = 16;
    pub const BYTEA: u32 = 17;
    pub const INT8: u32 = 20;
    pub const INT2: u32 = 21;
    pub const INT4: u32 = 23;
    pub const OID: u32 = 26;
    pub const JSON: u32 = 114;
    pub const FLOAT4: u32 = 700;
    pub const FLOAT8: u32 = 701;
    pub const TIMESTAMP: u32 = 1114;
    pub const TIMESTAMPTZ: u32 = 1184;
    pub const NUMERIC: u32 = 1700;
    pub const JSONB: u32 = 3802;
}
use kinds::*;

/// The largest whole number that a page still tells from its neighbours.
const EXACT: u64 = (1 << 53) - 1;
/// Every decimal number of so many digits comes back from a page as it was.
const DIGITS: usize = 15;

/// Appends a value of this type to some JSON.
pub fn write(json: &mut String, kind: u32, value: Option<&str>) {
    let Some(text) = value else { return json.push_str("null") };
    let is_as_it_is = match kind {
        BYTEA => return json.push_str("null"),
        BOOL => return json.push_str(if text == "t" { "true" } else { "false" }),
        INT2 | INT4 | INT8 | OID => text.trim_start_matches('-').parse().is_ok_and(|number: u64| number <= EXACT),
        // Not a number, or endless.
        FLOAT4 | FLOAT8 => text.bytes().all(|byte| byte.is_ascii_digit() || b"+-.e".contains(&byte)),
        NUMERIC => is_short(text),
        JSON | JSONB => depth(text) <= VALUE_DEPTH,
        TIMESTAMP | TIMESTAMPTZ => return quote(json, moment(text, kind == TIMESTAMPTZ).as_deref().unwrap_or(text)),
        _ => false,
    };
    if is_as_it_is { json.push_str(text) } else { quote(json, text) }
}

fn quote(json: &mut String, text: &str) {
    json.push_str(&serde_json::Value::from(text).to_string());
}

fn is_short(number: &str) -> bool {
    let (whole, part) = number.trim_start_matches('-').split_once('.').unwrap_or((number.trim_start_matches('-'), ""));
    let digits = format!("{}{}", whole, part.trim_end_matches('0'));
    let digits = digits.trim_start_matches('0');
    digits.len() <= DIGITS && digits.bytes().all(|byte| byte.is_ascii_digit())
}

/// `2026-11-16 07:00:00.5+00` as `2026-11-16T07:00:00.5Z`. The session is in UTC. Nothing for one before our era, or for
/// `infinity`.
fn moment(text: &str, has_zone: bool) -> Option<String> {
    let (day, time) = text.split_once(' ')?;
    let time = if has_zone { time.strip_suffix("+00")? } else { time };
    let is_time = time.bytes().all(|byte| byte.is_ascii_digit() || b":.".contains(&byte));
    is_time.then(|| format!("{day}T{time}{}", if has_zone { "Z" } else { "" }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_value_is_what_a_page_can_read() {
        let nested = |deep: usize| format!("{}{}", "[".repeat(deep), "]".repeat(deep));
        let (deep, too_deep) = (nested(VALUE_DEPTH), nested(VALUE_DEPTH + 1));
        let quoted = format!("\"{too_deep}\"");
        for (kind, text, json) in [
            (BOOL, "t", "true"),
            (BOOL, "f", "false"),
            (BYTEA, "\\x00", "null"),
            (INT4, "-7", "-7"),
            (INT8, "9007199254740991", "9007199254740991"),
            (INT8, "-9007199254740993", "\"-9007199254740993\""),
            (FLOAT8, "1e+21", "1e+21"),
            (FLOAT4, "-0.5", "-0.5"),
            (FLOAT8, "NaN", "\"NaN\""),
            (FLOAT8, "-Infinity", "\"-Infinity\""),
            (NUMERIC, "42.50", "42.50"),
            (NUMERIC, "0.00012345678901234500", "0.00012345678901234500"),
            (NUMERIC, "1234567890.123456", "\"1234567890.123456\""),
            (NUMERIC, "-12345678901234567", "\"-12345678901234567\""),
            (NUMERIC, "NaN", "\"NaN\""),
            (TIMESTAMP, "2026-11-16 07:00:00.5", "\"2026-11-16T07:00:00.5\""),
            (TIMESTAMPTZ, "2026-11-16 07:00:00+00", "\"2026-11-16T07:00:00Z\""),
            (TIMESTAMPTZ, "infinity", "\"infinity\""),
            (TIMESTAMPTZ, "0044-03-15 12:00:00+00 BC", "\"0044-03-15 12:00:00+00 BC\""),
            (JSON, r#"{"a": "[[" }"#, r#"{"a": "[[" }"#),
            (JSONB, &deep, &deep),
            (JSONB, &too_deep, &quoted),
            (25, "a \"b\"\n", r#""a \"b\"\n""#),
            (1082, "2026-11-16", "\"2026-11-16\""),
        ] {
            let mut said = String::new();
            write(&mut said, kind, Some(text));
            assert_eq!(said, json);
            assert!(serde_json::from_str::<serde_json::Value>(&said).is_ok(), "{said}");
        }
        let mut said = String::new();
        write(&mut said, INT4, None);
        assert_eq!(said, "null");
    }
}

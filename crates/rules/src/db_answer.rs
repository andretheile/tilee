//! What an answer of a workspace's database may have, by which the workspace makes it and the server reads it.

/// The most columns of a query.
pub const COLUMNS: usize = 500;
/// How deep a value may be nested, such as that of a column of JSON.
pub const VALUE_DEPTH: usize = 32;
/// How long the name of a type may be, in UTF-16 units.
pub const KIND_MAX: usize = 64;

/// How deep lists and objects are nested in a JSON text.
pub fn depth(json: &str) -> usize {
    let (mut depth, mut deepest, mut in_text) = (0_usize, 0, false);
    let mut bytes = json.bytes();
    while let Some(byte) = bytes.next() {
        match byte {
            b'\\' if in_text => _ = bytes.next(),
            b'"' => in_text = !in_text,
            _ if in_text => {}
            b'[' | b'{' => {
                depth += 1;
                deepest = deepest.max(depth);
            }
            b']' | b'}' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    deepest
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_in_a_text_nests_nothing() {
        for (json, deep) in [("7", 0), ("[]", 1), (r#"{"a[[": ["\"[", {}]}"#, 3), ("[[],[[]]]", 3), ("]]", 0)] {
            assert_eq!(depth(json), deep, "{json}");
        }
    }
}

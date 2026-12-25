//! What a caller takes and what it holds already: `Accept-Encoding` and `If-None-Match`.

use axum::http::{HeaderMap, HeaderName};

/// The encodings answers are sent in, the best first.
pub(crate) const ENCODINGS: [&str; 3] = ["zstd", "br", "gzip"];

/// All values of a header, as one list.
pub fn text(headers: &HeaderMap, name: &HeaderName) -> String {
    headers.get_all(name).iter().filter_map(|value| value.to_str().ok()).collect::<Vec<_>>().join(",")
}

/// The encodings an `Accept-Encoding` takes (RFC 9110, 12.5.3), the one with the most weight first, and
/// among equals the first of ours.
pub(crate) fn wanted_encodings(accepts: &str) -> Vec<&'static str> {
    let weights: Vec<(String, f32)> = accepts
        .split(',')
        .map(|part| {
            let mut words = part.split(';').map(str::trim);
            let name = words.next().unwrap_or_default().to_ascii_lowercase();
            let weight = words.find_map(|word| word.split_once('=').filter(|(key, _)| key.trim().eq_ignore_ascii_case("q"))).map(|(_, value)| value.trim().parse());
            (if name == "x-gzip" { "gzip".into() } else { name }, weight.and_then(Result::ok).unwrap_or(1.0))
        })
        .collect();
    let weight = |name: &str| weights.iter().rfind(|(named, _)| named == name).map(|(_, weight)| *weight);
    let mut wanted: Vec<_> = ENCODINGS.map(|name| (name, weight(name).or_else(|| weight("*")).unwrap_or(0.0))).into();
    wanted.retain(|(_, weight)| *weight > 0.0);
    wanted.sort_by(|(_, one), (_, other)| other.total_cmp(one));
    wanted.into_iter().map(|(name, _)| name).collect()
}

/// The ETag of a version in an encoding: a version sent in two of them is two things to a cache.
pub fn etag(version: &str, encoding: Option<&str>) -> String {
    encoding.map_or_else(|| format!("\"{version}\""), |encoding| format!("\"{version}-{encoding}\""))
}

/// The versions an `If-None-Match` names, each with its ETag as it stands there: the encoding does not matter,
/// since whoever holds a version in one of them holds the version.
pub fn versions(held: &str) -> impl Iterator<Item = (&str, &str)> {
    held.split(',').filter_map(|one| {
        let tag = one.trim().trim_start_matches("W/");
        let named = tag.strip_prefix('"')?.strip_suffix('"')?;
        Some((named.rsplit_once('-').filter(|(_, last)| ENCODINGS.contains(last)).map_or(named, |(version, _)| version), tag))
    })
}

/// Whether an `If-None-Match` names `etag` (RFC 9110, 13.1.2).
pub fn holds(held: &str, etag: &str) -> bool {
    held.trim() == "*" || held.split(',').any(|one| one.trim().trim_start_matches("W/") == etag)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_encoding_with_the_most_weight_comes_first() {
        for (accepts, wanted) in [
            ("gzip, deflate, br, zstd", "zstd br gzip"),
            ("br, gzip", "br gzip"),
            ("gzip;q=1.0, br;q=0.5", "gzip br"),
            ("zstd;q=0, *", "br gzip"),
            ("x-gzip", "gzip"),
            ("br ; Q = 0.1, gzip;q=0.2", "gzip br"),
            ("identity", ""),
            ("*;q=0", ""),
            ("", ""),
        ] {
            assert_eq!(wanted_encodings(accepts).join(" "), wanted, "{accepts}");
        }
    }

    #[test]
    fn a_version_the_caller_holds_is_known() {
        for held in ["\"a\"", "W/\"a\"", "\"b\", \"a\"", "*"] {
            assert!(holds(held, "\"a\""), "{held}");
        }
        assert!(!holds("\"b\"", "\"a\"") && !holds("", "\"a\""));
    }

    #[test]
    fn a_version_is_named_in_any_encoding() {
        let named: Vec<_> = versions(r#""a-br", W/"b", "c-d-gzip","e-other", *, x"#).collect();
        assert_eq!(named, [("a", "\"a-br\""), ("b", "\"b\""), ("c-d", "\"c-d-gzip\""), ("e-other", "\"e-other\"")]);
        assert_eq!(versions("").count(), 0);
    }
}

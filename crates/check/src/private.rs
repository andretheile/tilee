//! What of a tile's files nobody else may read: an email address, something like a key or a token, and what the
//! tile's owner wrote into it.

use std::borrow::Cow;
use std::collections::BTreeSet;

use aho_corasick::{AhoCorasick, AhoCorasickKind};
use serde_json::Value;
use tilee_rules::taken::File;
use tilee_rules::{private_text, say, text};

use crate::problem::{MOST, Problem, Reason};
use crate::reading::{Reading, folded};

/// A text of the owner's data counts from this length on. A shorter one stands in any page.
const DATA_LEAST: usize = 12;

/// Every line of the files that holds something private, in the order of the files. `data` is what the tile's
/// owner has in it; `null` when nobody's data is to be looked for. A text is found however it is written: with
/// entities, with the escapes of a script, a style sheet or JSON, and in any case.
pub fn private_lines(files: &[File], data: &Value) -> Vec<Problem> {
    let own = OwnTexts::of(data);
    let mut problems = Vec::new();
    for file in files {
        let written = Reading::written(&file.content);
        let mut found = BTreeSet::new();
        for reading in [written.resolved(), Some(written)].into_iter().flatten() {
            found.extend(private_text::emails(&reading.text).take(MOST).map(|at| (reading.line(at), Reason::Email)));
            found.extend(private_text::keys(&without_known_runs(file, &reading.text)).map(|at| (reading.line(at), Reason::LooksLikeKey)));
            if let Some(own) = &own {
                let reading = reading.folded();
                found.extend(own.find(&reading.text).map(|at| (reading.line(at), Reason::OwnerData)));
            }
        }
        problems.extend(found.into_iter().map(|(line, reason)| {
            let sentence = match reason {
                Reason::Email => say!("library.problem.email"),
                Reason::LooksLikeKey => say!("library.problem.looks_like_key"),
                _ => say!("library.problem.owner_data"),
            };
            Problem::new(&file.path, line, reason, sentence)
        }));
    }
    problems
}

/// The texts that somebody has in a tile, to be looked for all at once.
struct OwnTexts(AhoCorasick);

impl OwnTexts {
    fn of(data: &Value) -> Option<Self> {
        let mut texts = Vec::new();
        let mut left = vec![data];
        while let Some(value) = left.pop() {
            match value {
                Value::String(text) if text::units(text) >= DATA_LEAST => texts.push(text.chars().map(folded).collect::<String>()),
                Value::Array(items) => left.extend(items),
                Value::Object(fields) => left.extend(fields.values()),
                _ => {}
            }
        }
        // A text that begins with another one is found where that one is. Without such texts a place in the data
        // is the beginning of one at most, so what the search is made of grows with the data alone.
        texts.sort_unstable();
        texts.dedup_by(|text, shorter| text.starts_with(shorter.as_str()));
        if texts.is_empty() {
            return None;
        }
        let search = AhoCorasick::builder().kind(Some(AhoCorasickKind::NoncontiguousNFA)).build(texts);
        Some(Self(search.expect("a tile's data is far smaller than what a search can be made of")))
    }

    /// Where such a text begins in a text whose case is folded.
    fn find<'a>(&'a self, text: &'a str) -> impl Iterator<Item = usize> + 'a {
        self.0.find_iter(text).take(MOST).map(|found| found.start())
    }
}

regex!(PICTURE, r"(?i-u)data:(?:image|font)/[a-z0-9.+-]+(?:;[a-z0-9=.+-]+)*;base64,[a-z0-9+/=]*");
regex!(SCRIPT_TAG, r"(?i)<script(?-u:\b)[^<>\n]*>");
regex!(INTEGRITY, r#"(?i)(?-u:\b)integrity\s*=\s*(?:"[^"\n>]*"|'[^'\n>]*')"#);

/// The text with spaces in the place of the long runs of letters and digits that a tile has for good: a picture
/// or a font in base64, and in its page the hash of a script, which stands in the script's tag on one line.
fn without_known_runs<'a>(file: &File, text: &'a str) -> Cow<'a, str> {
    let blank = |found: &regex::Captures| " ".repeat(found[0].len());
    let without_pictures = PICTURE.replace_all(text, blank);
    if file.path != "index.html" {
        return without_pictures;
    }
    SCRIPT_TAG.replace_all(&without_pictures, |tag: &regex::Captures| INTEGRITY.replace_all(&tag[0], blank).into_owned()).into_owned().into()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const TOKEN: &str = "ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";

    fn found(path: &str, content: &str, data: Value) -> Vec<(usize, Reason)> {
        let file = File { path: path.into(), content: content.into() };
        private_lines(&[file], &data).into_iter().map(|problem| (problem.line.unwrap(), problem.reason)).collect()
    }

    #[test]
    fn finds_an_address_however_it_is_written() {
        for page in [
            "<p>alex@example.org</p>",
            "<p>alex&#64example.org</p>",
            "<p>alex&#x40mail.example.org</p>",
            "<p>alex&amp;#64;example.org</p>",
            "<p>alex＠example.org</p>",
            r#"<style>p::after{content:"alex\40 example.org"}</style>"#,
            r#"<style>p::after{content:"alex\000040example.org"}</style>"#,
            r#"<script>p.innerHTML = "alex\u0026#64;example.org";</script>"#,
            r#"<script>p.innerHTML = "alex\x26commat;example.org";</script>"#,
        ] {
            assert_eq!(found("index.html", &format!("<p>\n\n{page}"), Value::Null), [(3, Reason::Email)], "{page}");
        }
    }

    #[test]
    fn finds_a_key_in_every_file_and_leaves_pictures_and_hashes_alone() {
        let hidden: String = TOKEN.bytes().map(|b| format!("\\x{b:x}")).collect();
        assert_eq!(found("refresh.mjs", &format!("//\nconst key = '{hidden}';"), Value::Null), [(2, Reason::LooksLikeKey)]);

        let hash = format!("integrity=\"sha384-{}\"", "aB3".repeat(21));
        for (path, content, is_key) in [
            ("index.html", format!("<script src=x {hash}></script>"), false),
            ("index.html", format!("<link rel=x {hash}>"), true),
            ("index.html", format!("<script src=x\n{hash}></script>"), true),
            ("refresh.mjs", format!("<script src=x {hash}></script>"), true),
            ("index.html", format!("<script src=x data-key={TOKEN} {hash}></script>"), true),
            ("index.html", format!("<img src=\"data:image/png;base64,{}==\">", "aB3+".repeat(400)), false),
            ("index.html", format!("<img src=\"data:image/png;base64,aB3-{TOKEN}\">"), true),
        ] {
            assert_eq!(!found(path, &content, Value::Null).is_empty(), is_key, "{path}: {content}");
        }
    }

    #[test]
    fn finds_the_owners_texts_in_any_case_and_with_entities_and_escapes() {
        let data = json!({ "name": "Annabelle Schmidt-Rossi", "list": [{ "note": "Tom & Jerry's flat", "path": r"C:\Users\anna\Documents" }], "street": "Hauptstraße 12", "family": "Familie\u{a0}Rossi", "couple": "Ida und Jo Rossi", "short": "Berlin", "n": 1 });
        for page in [
            "<p>ANNABELLE SCHMIDT-ROSSI</p>",
            "<p>Annabelle&#32Schmidt-Rossi</p>",
            "<p>Tom &amp; Jerry&#39;s flat</p>",
            r#"<script>p.innerHTML = "Tom \u0026amp; Jerry\u0026#39;s flat"</script>"#,
            "<p>Familie&nbsp;Rossi</p>",
            "<p>Familie Rossi</p>",
            "<p>Ida&#160;und&nbsp;Jo Rossi</p>",
            r"<p>C:\Users\anna\Documents</p>",
            r#"<script>const path = "C:\\Users\\anna\\Documents";</script>"#,
            r#"<script>const street = "HAUPTSTRA\u00dfe 12";</script>"#,
        ] {
            assert_eq!(found("index.html", &format!("Berlin\n{page}\n"), data.clone()), [(2, Reason::OwnerData)], "{page}");
        }
        assert_eq!(found("index.html", "Annabelle Schmidt, Berlin", data), []);
    }

    #[test]
    fn tells_every_line_once_and_what_is_wrong_with_it() {
        let data = json!(["my own long text", "my own long text and more"]);
        let content = "a@example.org b@example.org my own long text and more\n\nmy own long text";
        assert_eq!(found("example.json", content, data), [(1, Reason::Email), (1, Reason::OwnerData), (3, Reason::OwnerData)]);
        let problem = &private_lines(&[File { path: "example.json".into(), content: content.into() }], &Value::Null)[0];
        assert_eq!(
            serde_json::to_value(problem).unwrap(),
            json!({ "file": "example.json", "line": 1, "reason": "email", "message": "This line contains an e-mail address.", "messageSaid": { "code": "library.problem.email" } })
        );
    }

    /// What takes a second here would keep a server busy. The texts are the largest there may be: a megabyte of
    /// data, and half a megabyte of files.
    #[test]
    fn takes_little_time_whatever_the_texts_are() {
        let letters = |n: usize| -> String { (0..n).map(|i| char::from(b'a' + (i * i / 7 % 3) as u8)).collect() };
        let nested: Vec<String> = (12..1400).map(|n| "a".repeat(n)).collect();
        let inside: Vec<String> = (12..1400).map(|n| format!("{}b", "a".repeat(n))).collect();
        let many: Vec<String> = letters(1_000_000).as_bytes().chunks(12).map(|chunk| String::from_utf8_lossy(chunk).into()).collect();
        for (data, content) in [
            (json!(nested), "a".repeat(500_000)),
            (json!(inside), "a".repeat(500_000)),
            (json!(["ab".repeat(500_000), "ba".repeat(6)]), "ab".repeat(250_000)),
            (json!([format!("{}c", "ab".repeat(499_000)), "bababababababababa"]), "ab".repeat(250_000)),
            (json!(many), letters(500_000)),
            (Value::Null, "&#x41;".repeat(80_000)),
            (Value::Null, "a@".repeat(250_000)),
            (Value::Null, "<script integrity='".repeat(26_000)),
            (Value::Null, "data:image/a;base64;a".repeat(23_000)),
        ] {
            let started = std::time::Instant::now();
            found("index.html", &content, data);
            assert!(started.elapsed().as_secs() < 5, "{} took {:?}", &content[..20], started.elapsed());
        }
    }
}

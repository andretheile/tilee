//! What a text that others read may not hold: an email address, and a string shaped like a key or a token.
//! A copy for the library is searched for them, and a playbook.

use std::sync::LazyLock;

use regex::Regex;

/// Where each email address starts in a text, in order: a local part, `@`, a domain with a top level of
/// letters, not followed by a `/` (`npm/x@1.2.3-beta.ab/dist`). It is searched as far as it is asked for.
pub fn emails(text: &str) -> impl Iterator<Item = usize> {
    let bytes = text.as_bytes();
    // Found from each `@` outwards, at most 64 characters to the left and 253 to the right, so that a long run
    // of letters cannot make it slow.
    text.match_indices('@').filter_map(move |(at, _)| {
        let local = bytes[..at].iter().rev().take(64).take_while(|c| c.is_ascii_alphanumeric() || b"._%+-".contains(c)).count();
        let run = bytes[at + 1..].iter().take(253).take_while(|c| c.is_ascii_alphanumeric() || b".-".contains(c)).count();
        // A full stop at the end is the sentence's, not the domain's.
        let domain = text[at + 1..at + 1 + run].trim_end_matches(['.', '-']);
        let after = bytes.get(at + 1 + domain.len());
        (local > 0 && is_domain(domain) && after != Some(&b'/')).then_some(at - local)
    })
}

/// Where something shaped like a key or a token starts in a text: first the known shapes, one after another,
/// then the long runs of letters and digits. One key may be found twice.
pub fn keys(text: &str) -> impl Iterator<Item = usize> {
    let shaped = SHAPES.iter().flat_map(move |shape| shape.find_iter(text));
    let is_token = |run: &regex::Match| run.as_str().bytes().any(|c| c.is_ascii_digit()) && run.as_str().bytes().any(|c| c.is_ascii_alphabetic());
    shaped.chain(LONG_RUN.find_iter(text).filter(is_token)).map(|found| found.start())
}

/// Whether a short text that a program said, such as a version or a sentence about a login, may tell something of the
/// account: it has an email address in it, or something shaped like a key or a token. Such a text is shown to nobody.
pub fn looks_private(text: &str) -> bool {
    ADDRESS.is_match(text) || keys(text).next().is_some()
}

/// What may be an email address, of letters in any script: what is on both sides of an `@`, up to a space or
/// the end of a line. Wider than `emails`, which leaves out what is ordinary in code.
static ADDRESS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^ \t-\r@]+@[^ \t-\r@]+\.[A-Za-z]{2,}").unwrap());

/// A domain with a top level of letters; a package's version on a CDN (`chart.js@4.4.1`) has none.
fn is_domain(text: &str) -> bool {
    let Some((names, top)) = text.rsplit_once('.') else { return false };
    names.split('.').all(|name| !name.is_empty()) && (2..=24).contains(&top.len()) && top.bytes().all(|c| c.is_ascii_alphabetic())
}

/// Shapes of keys and tokens that are not ordinary code.
static SHAPES: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    let shapes = [
        r"\b(?:sk|rk|pk)-[A-Za-z0-9_-]{8,}",
        r"\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}",
        r"\bgh[pousr]_[A-Za-z0-9]{30,}",
        r"\bgithub_pat_[A-Za-z0-9_]{20,}",
        r"\bxox[abposr]-[A-Za-z0-9-]{10,}",
        r"\bAKIA[0-9A-Z]{16}\b",
        r"\bAIza[0-9A-Za-z_-]{35}",
        r"-----BEGIN [A-Z ]*PRIVATE KEY-----",
        r"\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}",
        r"\bBearer[\s\x{feff}--\x{85}]+[A-Za-z0-9._~+/-]{20,}",
    ];
    // A word is of ASCII's letters here: a key right after an `ä` is a key.
    shapes.map(|shape| Regex::new(&shape.replace(r"\b", r"(?-u:\b)")).unwrap()).into()
});

/// A long run of letters and digits; it is a token when it has both.
static LONG_RUN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[A-Za-z0-9_\-+=]{32,}").unwrap());

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_addresses_and_leaves_packages() {
        let text = "Ask ä.alex@example.org. Or mia%x@mail.example.co, not a@b, x@1.2.3, chart.js@4.4.1, npm/x@1.2.3-beta.ab/dist or @example.org";
        let found: Vec<_> = emails(text).map(|at| &text[at..at + 5]).collect();
        assert_eq!(found, [".alex", "mia%x"]);
        assert_eq!(emails("a@example..org a@.example.org a@example.org-- a@example.o").collect::<Vec<_>>(), [30]);
        assert_eq!(emails(&format!("{}@example.org", "a".repeat(100))).collect::<Vec<_>>(), [36]);
        assert_eq!(emails(&"a@".repeat(100_000)).count(), 0);
    }

    #[test]
    fn what_a_program_says_may_be_private() {
        for private in ["signed in as änna@exämple.org", "a@b.co", "sk-12345678", "token a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6"] {
            assert!(looks_private(private), "{private}");
        }
        for not in ["2.1.0 (Claude Code)", "npm i chart.js@4.4.1", "a @ b.co", "a@b", "openrouter/anthropic/claude-sonnet-4", &"a".repeat(40)] {
            assert!(!looks_private(not), "{not}");
        }
    }

    #[test]
    fn knows_the_shapes_of_keys() {
        let letters = "abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz";
        for key in [
            "äsk-12345678".to_owned(),
            "pk_live_1234567890".into(),
            format!("ghp_{letters}"),
            format!("github_pat_{letters}"),
            "xoxb-1234567890".into(),
            "AKIAABCDEFGHIJKLMNOP".into(),
            format!("AIza{}", &letters[..35]),
            "-----BEGIN RSA PRIVATE KEY-----".into(),
            "eyJabcdefgh.eyJabcdefgh".into(),
            format!("Bearer  {letters}"),
            format!("x = {}1", &letters[..31]),
        ] {
            assert!(keys(&key).next().is_some(), "{key}");
        }
        for text in ["task-12345678", "Bearer of news", "AKIAABCDEFGHIJKLMNOPQ", letters, "12345678901234567890123456789012", "a1"] {
            assert!(keys(text).next().is_none(), "{text}");
        }
        assert_eq!(keys(&format!("{letters}1 AKIAABCDEFGHIJKLMNOP")).collect::<Vec<_>>(), [54, 0]);
    }
}

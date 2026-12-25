//! What a script that was fetched names in turn.

use std::sync::LazyLock;

use regex::Regex;
use tilee_net::Url;

use crate::address::ScriptPath;

/// How many parts are taken of one script. What it names beyond is not followed, and whoever made a tile with it
/// is told: 200 would let one script and its parts name 40,000 more.
pub(crate) const PARTS_MOST: usize = 50;

/// `import … from`, `export … from` and `import "…"`; then `import("…")`.
static IMPORTS: [LazyLock<Regex>; 2] = [
    LazyLock::new(|| Regex::new(r#"(?-u:\b)(?:from|import)\s*(?:"([^"'\\\n]{1,512})"|'([^"'\\\n]{1,512})')"#).expect("the expression is one")),
    LazyLock::new(|| Regex::new(r#"(?-u:\b)import\s*\(\s*(?:"([^"'`\\\n$]{1,512})"|'([^"'`\\\n$]{1,512})'|`([^"'`\\\n$]{1,512})`)\s*\)"#).expect("the expression is one")),
];

/// The modules that a script imports at its own host.
#[derive(Debug, PartialEq, Eq)]
pub struct Parts {
    pub paths: Vec<ScriptPath>,
    /// Whether it names more than were taken.
    pub more: bool,
}

impl Parts {
    /// What the script that was fetched at `path` imports by a literal, at an absolute path of its host (jsDelivr's
    /// modules name their parts `/npm/<package>@<version>/+esm`) or relative to itself (`./part.js`, `../x.js`), each
    /// resolved as a browser does it, and only where the hub serves it. A word in a comment or a string counts too, and
    /// every such part is bounded like any other. A byte that is no UTF-8 reads as U+FFFD, which no path holds.
    pub fn of(bytes: &[u8], path: &ScriptPath) -> Self {
        let mut paths = Vec::new();
        let base = Url::parse(&path.address()).expect("a script's address is one");
        let script = String::from_utf8_lossy(bytes);
        let names = IMPORTS.iter().flat_map(|imports| imports.captures_iter(&script)).filter_map(|import| import.iter().skip(1).flatten().next().map(|name| name.as_str()));
        for name in names {
            let part = if name.starts_with('/') && !name.starts_with("//") {
                ScriptPath::read(name).ok()
            } else if name.starts_with("./") || name.starts_with("../") {
                base.join(name).ok().and_then(|address| ScriptPath::read(address.path()).ok())
            } else {
                None
            };
            let Some(part) = part.filter(|part| part.host() == path.host() && part != path && !paths.contains(part)) else { continue };
            if paths.len() == PARTS_MOST {
                return Self { paths, more: true };
            }
            paths.push(part);
        }
        Self { paths, more: false }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parts(script: &str, path: &str) -> Parts {
        Parts::of(script.as_bytes(), &ScriptPath::read(path).unwrap())
    }

    fn paths(script: &str, path: &str) -> Vec<String> {
        parts(script, path).paths.iter().map(|part| part.path().to_string()).collect()
    }

    #[test]
    fn takes_the_modules_at_its_host_as_a_browser_resolves_them_and_nothing_else() {
        let script = r#"import{a}from"/npm/d3-array@3.2.4/+esm";
            export * from '/npm/d3-axis@3.0.0/+esm';
            import './part.js';
            import("../lib/other.mjs");
            import x from 'https://evil.example/x.js';
            import y from '/npm/d3-color@3/+esm';
            import z from '//cdn.jsdelivr.net/npm/q@1.0.0/q.js';
            import w from '/w/alice/todo/';
            import v from '/npm/x@1.0.0/x.js?q';
            import t from './d3.js';"#;
        assert_eq!(paths(script, "/npm/d3@7.9.0/dist/d3.js"), ["/npm/d3-array@3.2.4/+esm", "/npm/d3-axis@3.0.0/+esm", "/npm/d3@7.9.0/dist/part.js", "/npm/d3@7.9.0/lib/other.mjs"]);
        assert_eq!(paths("import a from '/ajax/libs/x/1.0.0/x.js';", "/npm/d3@7.9.0/+esm"), [] as [&str; 0]);
    }

    #[test]
    fn takes_so_many_and_says_that_there_are_more() {
        let many = |count: usize| (0..count).map(|i| format!("import\"/npm/p{i}@1.0.0/+esm\";")).collect::<String>();
        for (count, more) in [(1, false), (PARTS_MOST, false), (PARTS_MOST + 1, true), (300, true)] {
            let found = parts(&many(count), "/npm/d3@7.9.0/+esm");
            assert_eq!((found.paths.len(), found.more), (count.min(PARTS_MOST), more));
        }
    }
}

//! What a page names at the two code hosts.

use std::collections::HashSet;

use tilee_document::code_hosts;
use tilee_rules::text;

use crate::address::{Fault, PATH_MOST, ScriptPath};

/// How many addresses of one page are looked at, and at how many places it is looked for them.
const ADDRESSES_MOST: usize = 64;
const PLACES_MOST: usize = 1000;
/// How much of an address is told, in UTF-16 units.
const TOLD_MOST: usize = 200;

/// An address at one of the hosts, as a page names it.
#[derive(Debug, PartialEq, Eq)]
pub struct Named {
    /// As it is written, to be shown: without characters that hide or turn text, and not all of a long one.
    pub address: String,
    /// The script there, or why the hub does not serve what is there.
    pub script: Result<ScriptPath, Fault>,
}

/// Every address at a host that a page names, once and in their order, whatever it stands in: an attribute, a script
/// (an import, a string), a style, a comment, plain text. A host alone, as where a page only prepares the connection
/// to it, is none.
pub fn addresses(page: &str) -> Vec<Named> {
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    for named in code_hosts(page).take(PLACES_MOST) {
        let (path, next) = path(&page[named.end..]);
        let query = matches!(next, Some('?' | '#'));
        if matches!(path, "" | "/") || !seen.insert((named.host, path, query)) {
            continue;
        }
        if found.len() == ADDRESSES_MOST {
            break;
        }
        let script = match ScriptPath::read(path) {
            _ if path.ends_with('$') && next == Some('{') => Err(Fault::Built),
            _ if query => Err(Fault::Query),
            // A path of one host at the other is an address of neither (`https://cdnjs.cloudflare.com/npm/…`).
            Ok(script) if script.host() != named.host => Err(Fault::Form),
            read => read,
        };
        let end = named.end + path.len() + usize::from(query);
        let address: String = page[named.start..end].chars().filter(|c| !text::is_control_or_bidi(*c)).collect();
        found.push(Named { address: text::first_units(&address, TOLD_MOST).to_owned(), script });
    }
    found
}

/// The path at the beginning of a text, and the character that ended it: a quote, a space, markup, or a sign
/// that no path has. One that is longer than any that is served is cut, but is still too long.
fn path(rest: &str) -> (&str, Option<char>) {
    let mut units = 0;
    for (at, c) in rest.char_indices() {
        let ends = matches!(c, '"' | '\'' | '`' | '<' | '>' | '\\' | '^' | '{' | '}' | '|' | '(' | ')' | '[' | ']' | ',' | ';' | '?' | '#') || text::is_space(c);
        if ends || units > PATH_MOST {
            return (&rest[..at], ends.then_some(c));
        }
        units += c.len_utf16();
    }
    (rest, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scripts(page: &str) -> Vec<Result<String, Fault>> {
        addresses(page).into_iter().map(|named| named.script.map(|script| script.path().to_string())).collect()
    }

    #[test]
    fn finds_an_address_in_whatever_it_stands_and_however_it_is_written() {
        let page = r#"
            <link rel="preconnect" href="https://cdn.jsdelivr.net">
            <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js" integrity="sha384-abc" crossorigin="anonymous"></script>
            <script src=//cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js></script>
            <script type=module>import * as d3 from 'HTTPS://CDN.JSDELIVR.NET/npm/d3@7.9.0/+esm';</script>
            <!-- http://cdn.jsdelivr.net/npm/lodash@4.17.21/lodash.min.js, and http://cdn.jsdelivr.net/npm/lodash@4.17.21/lodash.min.js -->"#;
        let found = ["/npm/chart.js@4.4.1/dist/chart.umd.min.js", "/ajax/libs/three.js/r128/three.min.js", "/npm/d3@7.9.0/+esm", "/npm/lodash@4.17.21/lodash.min.js"];
        assert_eq!(scripts(page), found.map(|path| Ok(path.to_owned())));
        assert_eq!(addresses(page)[2].address, "HTTPS://CDN.JSDELIVR.NET/npm/d3@7.9.0/+esm");
    }

    #[test]
    fn says_why_it_serves_no_faulty_address() {
        let long = format!("'https://cdn.jsdelivr.net/npm/x@1.0.0/{}.js'", "a".repeat(600));
        for (text, fault) in [
            ("\"https://cdn.jsdelivr.net/npm/chart.js\"", Fault::Version),
            ("\"https://cdn.jsdelivr.net/npm/x@1.0.0/x.js?v=2\"", Fault::Query),
            ("\"https://cdnjs.cloudflare.com/npm/x@1.0.0/x.js\"", Fault::Form),
            ("`https://cdn.jsdelivr.net/npm/${name}@1.0.0/x.js`", Fault::Built),
            ("\"https://cdn.jsdelivr.net/npm/x@1.0.0/x.css\"", Fault::Kind),
            (&long, Fault::Form),
        ] {
            assert_eq!(scripts(text), [Err(fault)], "{text}");
            assert!(text::units(&addresses(text)[0].address) <= TOLD_MOST);
        }
        assert_eq!(addresses("'https://cdn.jsdelivr.net/npm/x\u{202e}@1.0.0/x.js?a=b'")[0].address, "https://cdn.jsdelivr.net/npm/x@1.0.0/x.js?");
    }

    #[test]
    fn looks_at_so_many_places_and_so_many_addresses() {
        let many: String = (0..100).map(|i| format!("\"https://cdn.jsdelivr.net/npm/p{i}@1.0.0/x.js\"\n")).collect();
        assert_eq!(scripts(&many).len(), ADDRESSES_MOST);
        let late = "\"https://cdn.jsdelivr.net/npm/a@1.0.0/a.js\" ".repeat(PLACES_MOST) + "\"https://cdn.jsdelivr.net/npm/b@1.0.0/b.js\"";
        assert_eq!(scripts(&late).len(), 1);
    }
}

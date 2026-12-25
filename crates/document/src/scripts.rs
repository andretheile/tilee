//! What a tile's page names at the two code hosts, and where the hub serves it instead. A tile names a script
//! by its full address at `cdn.jsdelivr.net` or `cdnjs.cloudflare.com`, as it always has. The hub serves such a
//! script from the tiles' origin at the same path, so that the absolute paths by which a module of jsDelivr
//! names its parts (`/npm/d3-array@3.2.4/+esm`) are found at the hub unchanged, and it puts its own address in
//! the place of the host's wherever the page names one.
//!
//! `/npm/…` and `/gh/…` of the tiles' origin are jsDelivr's paths and `/ajax/libs/…` is cdnjs's, each exactly as
//! the host has it. They do not overlap, and nothing else of the tiles' origin lies under them. A site's own
//! host name is answered with that site before anything of the tiles' origin, so there are no scripts at it.

use tilee_rules::text;

/// The paths of the tiles' origin that are a host's.
const PATHS: [&str; 3] = ["/npm/", "/gh/", "/ajax/libs/"];

/// One of the two hosts of code that a tile may load scripts from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum CodeHost {
    Jsdelivr,
    Cdnjs,
}

impl CodeHost {
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Jsdelivr => "cdn.jsdelivr.net",
            Self::Cdnjs => "cdnjs.cloudflare.com",
        }
    }

    /// The one that [`HOST`] found.
    fn found(name: &str) -> Self {
        if name.eq_ignore_ascii_case(Self::Jsdelivr.name()) { Self::Jsdelivr } else { Self::Cdnjs }
    }
}

/// Where a tile's scripts come from (the setting `TILE_LIBRARIES`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ScriptsFrom {
    /// From the hub, at the tiles' origin (`hub`).
    #[default]
    Hub,
    /// From the code hosts, which the browser then asks itself (`direct`).
    CodeHosts,
}

/// The sources that a document's policy names in `script-src` beside `'unsafe-inline'`: the only places that its
/// scripts may come from. A source with a path that ends in `/` allows that path and what lies under it, and
/// nothing under these paths ever answers with a redirect, after which a browser would compare the origin alone.
pub(crate) fn sources(tiles_origin: &str, from: ScriptsFrom) -> String {
    match from {
        ScriptsFrom::Hub => PATHS.map(|path| format!("{tiles_origin}{path}")).join(" "),
        ScriptsFrom::CodeHosts => format!("https://{} https://{}", CodeHost::Jsdelivr.name(), CodeHost::Cdnjs.name()),
    }
}

regex!(HOST, r"(?i-u)cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com");

/// The page as a tile's frame gets it: where the hub serves the scripts, the tiles' origin stands in the place
/// of a host's wherever the page names one, and every other byte is as it was.
pub(crate) fn with_own_address(page: String, tiles_origin: &str, from: ScriptsFrom) -> String {
    if from == ScriptsFrom::CodeHosts || !HOST.is_match(&page) {
        return page;
    }
    let mut out = String::with_capacity(page.len());
    let mut rest = 0;
    for named in code_hosts(&page) {
        out.push_str(&page[rest..named.start]);
        out.push_str(tiles_origin);
        rest = named.end;
    }
    out.push_str(&page[rest..]);
    out
}

/// A place where a page names a code host, from the scheme to the end of the name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NamedHost {
    pub host: CodeHost,
    pub start: usize,
    pub end: usize,
}

/// Where a page names a code host, whatever it stands in: `https://`, `http://` or `//` and the name of one of the
/// two, in any case of letters and standing whole. It is not part of a longer scheme or word, and what follows is its
/// path or a character that cannot go on with a host's name: not a letter, a digit, a port's `:` or a name's `@`. `//`
/// counts only where an address begins with it: after a quote, `=`, `(` or a space. So
/// `https://cdn.jsdelivr.net.example`, `https://cdn.jsdelivr.net:443/`, `https://cdn.jsdelivr.net@example.org/`
/// and `xhttps://…` name no host, and the page's policy refuses whatever they would load.
pub fn code_hosts(page: &str) -> impl Iterator<Item = NamedHost> {
    HOST.find_iter(page).filter_map(|name| {
        let goes_on = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '~' | '%' | ':' | '@' | '-');
        if page[name.end()..].starts_with(goes_on) {
            return None;
        }
        let before = page[..name.start()].strip_suffix("//")?;
        let start = match ["https:", "http:"].iter().find_map(|scheme| without_suffix(before, scheme)) {
            Some(before) if !before.ends_with(|c: char| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-')) => before.len(),
            Some(_) => return None,
            None if before.is_empty() || before.ends_with(|c| matches!(c, '"' | '\'' | '`' | '=' | '(') || text::is_space(c)) => before.len(),
            None => return None,
        };
        Some(NamedHost { host: CodeHost::found(name.as_str()), start, end: name.end() })
    })
}

/// A code host whose name stands in a page without `//` right before it. Most likely an address begins there that
/// the page puts together while it runs (`"https://" + "cdn.jsdelivr.net/…"`), which the hub cannot replace and
/// the page's policy refuses. A name in pieces (`"cdn.jsdelivr" + ".net"`) is not found, and refused as well.
#[must_use]
pub fn loose_code_host(page: &str) -> Option<CodeHost> {
    let part_of_a_word = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '~' | '%' | '@' | '-');
    let is_loose = |before: &str| !before.ends_with(part_of_a_word) && !before.ends_with("//");
    HOST.find_iter(page).find(|name| is_loose(&page[..name.start()])).map(|name| CodeHost::found(name.as_str()))
}

/// A text without `suffix` at its end, which may be written in any case of letters.
fn without_suffix<'a>(text: &'a str, suffix: &str) -> Option<&'a str> {
    let at = text.len().checked_sub(suffix.len())?;
    text.get(at..)?.eq_ignore_ascii_case(suffix).then(|| &text[..at])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_the_hubs(page: &str) -> String {
        with_own_address(page.to_owned(), "https://tiles.example", ScriptsFrom::Hub)
    }

    #[test]
    fn puts_its_own_address_in_the_place_of_the_hosts_and_changes_nothing_else() {
        for (page, is) in [
            (r#"<link rel="preconnect" href="https://cdn.jsdelivr.net">"#, r#"<link rel="preconnect" href="https://tiles.example">"#),
            (
                r#"<script src="https://cdn.jsdelivr.net/npm/a@1.0.0/a.js" integrity="sha384-abc">"#,
                r#"<script src="https://tiles.example/npm/a@1.0.0/a.js" integrity="sha384-abc">"#,
            ),
            ("<script src=//cdnjs.cloudflare.com/ajax/libs/x/1.0.0/x.js>", "<script src=https://tiles.example/ajax/libs/x/1.0.0/x.js>"),
            ("import * as d3 from 'HTTPS://CDN.JSDELIVR.NET/npm/d3@7.9.0/+esm';", "import * as d3 from 'https://tiles.example/npm/d3@7.9.0/+esm';"),
            ("é http://cdn.jsdelivr.net/npm/a@1.0.0/a.js\n//cdn.jsdelivr.net/b.js", "é https://tiles.example/npm/a@1.0.0/a.js\nhttps://tiles.example/b.js"),
            ("//cdn.jsdelivr.net", "https://tiles.example"),
        ] {
            assert_eq!(with_the_hubs(page), is);
            assert_eq!(with_own_address(page.to_owned(), "https://tiles.example", ScriptsFrom::CodeHosts), page);
        }
    }

    #[test]
    fn finds_a_host_in_an_address_that_the_page_puts_together() {
        for (page, host) in [
            (r#"const u = "https://" + "CDN.jsdelivr.net/npm/x@1.0.0/x.js";"#, Some(CodeHost::Jsdelivr)),
            (r#"<script src="https://cdnjs.cloudflare.com/ajax/libs/x/1.0.0/x.js"></script>"#, None),
            ("<p>no host here, and evil-cdn.jsdelivr.net is another one</p>", None),
        ] {
            assert_eq!(loose_code_host(page), host, "{page}");
        }
    }

    #[test]
    fn a_name_that_only_looks_like_a_host_is_none() {
        for page in [
            "https://cdn.jsdelivr.net.example/npm/x@1.0.0/x.js",
            "https://cdn.jsdelivr.net:443/npm/x@1.0.0/x.js",
            "https://cdn.jsdelivr.net@evil.example/npm/x@1.0.0/x.js",
            "xhttps://cdn.jsdelivr.net/npm/x@1.0.0/x.js",
            "https://evil-cdn.jsdelivr.net/npm/x@1.0.0/x.js",
            "a//cdn.jsdelivr.net/npm/x@1.0.0/x.js",
            "ftp://cdn.jsdelivr.net/npm/x@1.0.0/x.js",
            "\"https://\" + \"cdn.jsdelivr.net/npm/x@1.0.0/x.js\"",
            "<p>nothing of a host</p>",
        ] {
            assert_eq!(with_the_hubs(page), page);
        }
    }
}

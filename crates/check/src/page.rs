//! What a tile's page may not do when everybody gets it: load anything but scripts from the two code hosts, open
//! a connection, use the browser's storage, load code while it runs, or go to another address. A script that it
//! loads names one exact version and carries its hash, so that what was judged is what runs.
//!
//! The whole page is read as it is written. A word in a comment counts too, so that nothing hides behind what a
//! reader takes for a comment (`"//"; fetch(…)` on one line). Code that names what it uses another way
//! (`location["href"]`, a name made at run time) is not seen; the page's policy refuses it when it runs.

use std::collections::BTreeSet;
use std::sync::LazyLock;

use regex::Regex;
use tilee_rules::{say, text};

use crate::html::{Tag, is_space, tags};
use crate::problem::{Lines, Problem, Reason};

/// The first so many faults of a page are told: enough to mend it by.
const FAULTS_TOLD: usize = 40;

/// The faults of a page, each once for a line, by their lines.
pub(crate) fn page_faults(page: &str) -> Vec<Problem> {
    let mut found = BTreeSet::new();
    let lines = Lines::of(page);
    let mut add = |at: usize, fault: Fault| {
        found.insert((lines.line(at), fault));
    };
    for (names, fault) in &*FORBIDDEN {
        for name in names.find_iter(page) {
            // `location.href == x` only compares.
            if !(name.as_str().ends_with('=') && page[name.end()..].starts_with('=')) {
                add(name.start(), fault.clone());
            }
        }
    }
    for name in LOCATION.find_iter(page) {
        // After a word (`const location =`), a `$` or a dot (`place.location =`) it is not the frame's own.
        let before = page[..name.start()].trim_end_matches(is_space);
        let is_other = before.ends_with(|c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '$' | '.'));
        if !is_other && !page[name.end()..].starts_with('=') {
            add(name.start(), Fault::Navigates);
        }
    }
    for url in CSS_URL.find_iter(page) {
        let address = page[url.end()..].trim_start_matches(is_space);
        let address = address.strip_prefix(['"', '\'']).unwrap_or(address).trim_start_matches(is_space);
        if !address.starts_with("data:") && !address.starts_with('#') {
            add(url.start(), Fault::Remote);
        }
    }
    for (at, tag) in tags(page) {
        for fault in of_tag(&tag) {
            add(at, fault);
        }
    }
    found.into_iter().take(FAULTS_TOLD).map(|(line, fault)| Problem::new("index.html", line, Reason::Page, fault.sentence())).collect()
}

/// What a page does that it may not, with what the sentence about it names.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Fault {
    Code,
    Connects,
    Imports,
    Navigates,
    Remote,
    ScriptSource { host: String },
    Storage,
    Unhashed { address: String },
    Unpinned { address: String },
}

impl Fault {
    fn sentence(self) -> tilee_rules::said::Sentence {
        match self {
            Self::Code => say!("gallery.problem.page.code"),
            Self::Connects => say!("gallery.problem.page.connects"),
            Self::Imports => say!("gallery.problem.page.imports"),
            Self::Navigates => say!("gallery.problem.page.navigates"),
            Self::Remote => say!("gallery.problem.page.remote"),
            Self::ScriptSource { host } => say!("gallery.problem.page.script_source", host = host),
            Self::Storage => say!("gallery.problem.page.storage"),
            Self::Unhashed { address } => say!("gallery.problem.page.unhashed", address = address),
            Self::Unpinned { address } => say!("gallery.problem.page.unpinned", address = address),
        }
    }
}

/// An expression for names in code: `\b` is where a word of JavaScript begins or ends, and `\s` any space of it.
fn names(pattern: &str) -> Regex {
    Regex::new(&pattern.replace(r"\b", r"(?-u:\b)").replace(r"\s", r"[\s\x{feff}]")).expect("the expression is one")
}

/// Names of what a page may not use.
static FORBIDDEN: LazyLock<[(Regex, Fault); 6]> = LazyLock::new(|| {
    [
        (names(r"\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|\bsendBeacon\b|\bRTCPeerConnection\b|\bRTCDataChannel\b|\bWebTransport\b"), Fault::Connects),
        (names(r"\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|\bdocument\s*\.\s*cookie\b|\bcookieStore\b|\bcaches\s*\."), Fault::Storage),
        (names(r"\bimport\s*\(|\bimportScripts\b|\bnew\s+(?:Shared)?Worker\b|\bserviceWorker\b|\baudioWorklet\b|\bpaintWorklet\b"), Fault::Code),
        (
            names(
                r"\blocation\s*\.\s*(?:href\s*=|assign\b|replace\b|reload\b)|\b(?:window|document|self|top|parent|globalThis|frames)\s*\.\s*location\s*=|\bwindow\s*\.\s*open\s*\(|\bnavigation\s*\.\s*navigate\b",
            ),
            Fault::Navigates,
        ),
        (names(r"@import\b"), Fault::Remote),
        (names(r#"\b(?:from|import)\s*["']\s*(?:https?:)?//"#), Fault::Imports),
    ]
});
/// The frame's own address set by its bare name.
static LOCATION: LazyLock<Regex> = LazyLock::new(|| names(r"\blocation\s*="));
/// An address in a style sheet; a picture in it as a `data:` address and a `#name` of the page are fine.
static CSS_URL: LazyLock<Regex> = LazyLock::new(|| names(r"\burl\("));

/// Elements that load another document, a style sheet or a font, whatever their attributes say.
const LOADS_DOCUMENT: [&str; 9] = ["link", "iframe", "frame", "frameset", "object", "embed", "portal", "applet", "base"];
/// Attributes that load what they name, on every element but a link, whose address opens in a new tab.
const LOADS: [&str; 13] = ["src", "srcset", "href", "xlink:href", "poster", "data", "background", "lowsrc", "dynsrc", "longdesc", "manifest", "icon", "imagesrcset"];

fn of_tag(tag: &Tag) -> Vec<Fault> {
    let is = |attribute, values: &[&str]| tag.attribute(attribute).is_some_and(|value| values.iter().any(|one| value.eq_ignore_ascii_case(one)));
    let name = tag.name.as_str();
    if LOADS_DOCUMENT.contains(&name) {
        return vec![Fault::Remote];
    }
    let mut faults = Vec::new();
    if (name == "meta" && is("http-equiv", &["refresh"])) || is("target", &["_self", "_top", "_parent"]) {
        faults.push(Fault::Navigates);
    }
    match name {
        "script" => faults.extend(tag.attribute("src").and_then(|src| of_script(src, tag))),
        "a" | "area" | "form" => {}
        _ if tag.attributes().any(|(name, value)| LOADS.contains(&name) && !is_inline(value)) => faults.push(Fault::Remote),
        _ => {}
    }
    faults
}

/// Whether the address in an attribute is of something in the page itself, or of nothing.
fn is_inline(address: &str) -> bool {
    let begins = |with: &str| address.get(..with.len()).is_some_and(|start| start.eq_ignore_ascii_case(with));
    address.is_empty() || begins("data:") || begins("blob:") || begins("#")
}

regex!(HOST, r"\A(?:[A-Za-z][A-Za-z0-9+.-]*:)?//([^/?#\s]+)");

/// What is wrong with a script that comes from elsewhere.
fn of_script(src: &str, tag: &Tag) -> Option<Fault> {
    let shown = |text: &str, most| {
        let text = text.replace(text::is_control_or_bidi, "");
        if text.is_empty() { "?".to_owned() } else { text::first_units(&text, most).to_owned() }
    };
    if !["https://cdn.jsdelivr.net/", "https://cdnjs.cloudflare.com/"].iter().any(|host| src.starts_with(host)) {
        let host = HOST.captures(src).map_or(src, |found| found.get(1).map_or(src, |host| host.as_str()));
        return Some(Fault::ScriptSource { host: shown(host, 80) });
    }
    if !PINNED.is_match(src) {
        return Some(Fault::Unpinned { address: shown(src, 160) });
    }
    let mut hashes = tag.attribute("integrity").unwrap_or_default().split_whitespace().peekable();
    let is_hashed = hashes.peek().is_some() && hashes.all(|hash| STRONG_HASH.is_match(hash));
    let is_anonymous = tag.attribute("crossorigin").is_some_and(|value| value.is_empty() || value.eq_ignore_ascii_case("anonymous"));
    (!(is_hashed && is_anonymous)).then(|| Fault::Unhashed { address: shown(src, 160) })
}

// The addresses that name one exact version for good. jsDelivr has a package of npm at a release of three
// numbers, and a repository of GitHub at a whole commit (a tag can move); cdnjs has a library at a version.
regex!(
    PINNED,
    r"(?x)\Ahttps://(?:
        cdn\.jsdelivr\.net/npm/(?:@[A-Za-z0-9][A-Za-z0-9._-]*/)?[A-Za-z0-9][A-Za-z0-9._-]*@[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?(?:/[^?\#]*)?
        |cdn\.jsdelivr\.net/gh/[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9._-]+@[0-9A-Fa-f]{40}/[^?\#]+
        |cdnjs\.cloudflare\.com/ajax/libs/[A-Za-z0-9._-]+/[0-9]+(?:\.[0-9]+){1,3}(?:[-+][0-9A-Za-z.-]+)?/[^?\#]+
    )\z"
);
// A hash of `integrity` that nobody can make another script for: SHA-384 or SHA-512, in base64.
regex!(STRONG_HASH, r"\A(?:sha384-[A-Za-z0-9+/]{64}|sha512-[A-Za-z0-9+/]{86}==)\z");

#[cfg(test)]
mod tests {
    use super::*;

    fn faults(page: &str) -> Vec<(usize, &'static str)> {
        let code = |problem: Problem| {
            let code = problem.said.unwrap().code;
            ["code", "connects", "imports", "navigates", "remote", "script_source", "storage", "unhashed", "unpinned"]
                .into_iter()
                .find(|name| code.ends_with(&format!(".{name}")))
                .unwrap()
        };
        page_faults(page).into_iter().map(|problem| (problem.line.unwrap(), code(problem))).collect()
    }

    #[test]
    fn finds_what_a_page_may_not_use() {
        for (fault, uses) in [
            ("connects", vec!["fetch ('/x')", "// fetch(", "new WebSocket(url)", "äXMLHttpRequest", "navigator.sendBeacon(x)", "fetch\u{feff}(x)"]),
            ("storage", vec!["localStorage.x = 1", "document . cookie", "caches.open('x')", "indexedDB"]),
            ("code", vec!["import('./x.js')", "new Worker(x)", "new SharedWorker(x)", "navigator.serviceWorker"]),
            (
                "navigates",
                vec![
                    "location.href = x",
                    "location.assign(x)",
                    "window.location=x",
                    "location = x",
                    "a == location=x",
                    "open.location=location=x",
                    "window.open(x)",
                    "<meta http-equiv=Refresh content=0>",
                    "<a href=x target=_TOP>",
                ],
            ),
            (
                "remote",
                vec![
                    "@import 'x.css'",
                    "url( 'https://x.example/p.png')",
                    "<link rel=preconnect>",
                    "<img src=https://x.example/p<b>",
                    "<p title='a > b'><img srcset=x.png>",
                    "<svg><image xlink:href='//x.example/p.png'/></svg>",
                    "<!-- <base> -->",
                ],
            ),
            ("imports", vec!["import x from 'https://cdn.jsdelivr.net/npm/x@1.0.0/+esm'", "import \"//x.example/a.js\"", "export * from 'http://x.example/a.js'"]),
        ] {
            for page in uses {
                assert_eq!(faults(&format!("\n{page}")), [(2, fault)], "{page}");
            }
        }
    }

    #[test]
    fn leaves_alone_what_only_looks_like_it() {
        for page in [
            "prefetch(x); fetched(x); myLocalStorage",
            "const location = x; place.location = x; $location=x; return location = x; location == x; location.href == x; window.location === x",
            "import x from './x.js'; the import of 'tea'",
            "url(data:image/png;base64,AA) url( '#gradient' ) curl(x)",
            "<img src='data:image/png;base64,AA'><img src=''><video src=BLOB:x></video><use href='#a'/>",
            "<a href='https://x.example/'>x</a><form action='https://x.example/'><a target=_blank>",
            "<script>if (a < b) {}</script>",
        ] {
            assert_eq!(faults(page), [], "{page}");
        }
    }

    #[test]
    fn a_script_is_of_one_exact_version_and_has_its_hash() {
        let hashed = format!("integrity='sha384-{}' crossorigin=anonymous", "A".repeat(64));
        for address in [
            "https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js",
            "https://cdn.jsdelivr.net/npm/chart.js@4.4.1",
            "https://cdn.jsdelivr.net/npm/@scope/pkg@1.0.0-beta.2+7/index.js",
            "https://cdnjs.cloudflare.com/ajax/libs/d3/7.9.0/d3.min.js",
            "https://cdn.jsdelivr.net/gh/someone/repo@0123456789abcdef0123456789abcdef01234567/tile.js",
        ] {
            assert_eq!(faults(&format!("<script src='{address}' {hashed}></script>")), [], "{address}");
            let twice = format!("integrity='sha512-{}== sha384-{}' crossorigin", "B".repeat(86), "A".repeat(64));
            assert_eq!(faults(&format!("<script src='{address}' {twice}></script>")), [], "{address}");
            for not_hashed in [
                String::new(),
                format!("integrity='sha256-{}=' crossorigin", "A".repeat(43)),
                format!("integrity='sha384-{} x' crossorigin", "A".repeat(64)),
                format!("integrity='sha384-{}'", "A".repeat(64)),
                format!("integrity='sha384-{}' crossorigin=use-credentials", "A".repeat(64)),
            ] {
                assert_eq!(faults(&format!("<script src='{address}' {not_hashed}></script>")), [(1, "unhashed")], "{not_hashed}");
            }
        }
        for address in [
            "https://cdn.jsdelivr.net/npm/some-package@latest",
            "https://cdn.jsdelivr.net/npm/chart.js@4/dist/chart.js",
            "https://cdn.jsdelivr.net/npm/chart.js@^4.4.1/x.js",
            "https://cdn.jsdelivr.net/npm/chart.js",
            "https://cdn.jsdelivr.net/npm/chart.js@4.4.1/x.js?a",
            "https://cdn.jsdelivr.net/gh/someone/repo@main/tile.js",
            "https://cdn.jsdelivr.net/gh/someone/repo@v1.2.3/tile.js",
            "https://cdn.jsdelivr.net/combine/npm/a@1.0.0",
            "https://cdnjs.cloudflare.com/ajax/libs/d3/latest/d3.min.js",
        ] {
            assert_eq!(faults(&format!("<script src='{address}' {hashed}></script>")), [(1, "unpinned")], "{address}");
        }
    }

    #[test]
    fn a_sentence_names_the_host_or_the_address() {
        for (src, named) in [
            ("https://x.example/a/b.js", "loads a script from x.example;"),
            ("//x.example:8080?a", "loads a script from x.example:8080;"),
            ("a\u{202e}.js", "loads a script from a.js;"),
            ("''", "loads a script from ?;"),
            ("https://cdn.jsdelivr.net.example/x.js", "loads a script from cdn.jsdelivr.net.example;"),
            ("https://cdn.jsdelivr.net/npm/x", "loads https://cdn.jsdelivr.net/npm/x without an exact version"),
        ] {
            let problem = &page_faults(&format!("<script src={src}></script>"))[0];
            assert!(problem.message.contains(named), "{}", problem.message);
        }
    }

    #[test]
    fn tells_each_fault_once_for_a_line_and_forty_at_most() {
        assert_eq!(faults("fetch(1); fetch(2); localStorage\nfetch(3)"), [(1, "connects"), (1, "storage"), (2, "connects")]);
        assert_eq!(faults(&"fetch(1)\n".repeat(100)).last(), Some(&(40, "connects")));
    }

    #[test]
    fn takes_little_time_whatever_the_page_is() {
        let spaces = " ".repeat(250_000);
        for page in [
            "<b".repeat(125_000),
            "<script".repeat(36_000),
            format!("url({spaces}data:"),
            format!("{spaces}location = 1"),
            format!("fetch{spaces}caches{spaces}"),
            format!("<a href=\"{}", "x".repeat(250_000)),
            format!("<a {}", "= ".repeat(120_000)),
            "<".repeat(250_000),
            "from 'https:".repeat(20_000),
            "location=".repeat(28_000),
        ] {
            let started = std::time::Instant::now();
            page_faults(&page);
            assert!(started.elapsed().as_secs() < 2, "{} took {:?}", &page[..9], started.elapsed());
        }
    }
}

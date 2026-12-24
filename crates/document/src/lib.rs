//! The document that shows a tile in its frame, made from the tile's page: in the language of the one who
//! looks, with the hub's address in the place of a code host's, and with the SDK before the page's first script.

/// An expression that is made once, when it is first used.
macro_rules! regex {
    ($name:ident, $pattern:expr) => {
        static $name: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new($pattern).expect("the expression is one"));
    };
}

mod scripts;
mod sdk;
mod strings;
mod versions;

use std::collections::BTreeMap;

use serde::Serialize;
use tilee_rules::Language;

pub use scripts::{CodeHost, NamedHost, ScriptsFrom, code_hosts, loose_code_host};
pub use strings::{page_problems, with_strings};

use versions::Versions;

/// Makes the documents of one server.
pub struct Documents {
    board_origin: String,
    tiles_origin: String,
    scripts: ScriptsFrom,
    headers: Vec<(&'static str, String)>,
    versions: Versions,
}

/// A tile as somebody looks at it: all that goes into its document.
pub struct Tile<'a, Theme> {
    pub name: &'a str,
    pub page: &'a str,
    /// The language of the board around the frame. Without one the SDK follows the browser, and the tile's own
    /// words are in English.
    pub language: Option<Language>,
    /// The board's colours and sizes, for its light and its dark side.
    pub theme: &'a Theme,
    /// The CSS that the board's look has for tiles; empty where it has none.
    pub look: &'a str,
    /// The addresses of the pictures that were given to the tile, made for the one who looks.
    pub pictures: &'a BTreeMap<String, String>,
    /// Whether scripts that the page names were not fetched for this preview, which it says at its foot.
    pub lacks_scripts: bool,
}

/// A document, or only its version for a browser that has it already.
#[derive(Debug, PartialEq, Eq)]
pub struct Answer {
    pub etag: String,
    pub document: Option<String>,
}

impl Documents {
    /// `board_origin` is where the board is, the only page that may frame a document.
    pub fn new(board_origin: &str, tiles_origin: &str, scripts: ScriptsFrom) -> Self {
        Self {
            headers: headers(board_origin, tiles_origin, scripts),
            board_origin: board_origin.to_owned(),
            tiles_origin: tiles_origin.to_owned(),
            scripts,
            versions: Versions::default(),
        }
    }

    /// What every answer with a document carries, and every refusal of one. Who may keep it is for the one who
    /// answers to say.
    pub fn headers(&self) -> &[(&'static str, String)] {
        &self.headers
    }

    /// The document of a tile of `account`, for a request that `holds` a version of it or none. `source` names
    /// the stored page exactly: with it a version that is known is answered without making the document again.
    pub fn answer<Theme: Serialize>(&self, account: &str, source: Option<&str>, tile: &Tile<Theme>, holds: impl FnOnce(&str) -> bool) -> Answer {
        let settings = sdk::settings(&self.board_origin, tile);
        let made_of = source.map(|source| versions::key(&[source, &settings, if tile.lacks_scripts { "lacks scripts" } else { "" }]));
        if let Some(etag) = made_of.and_then(|key| self.versions.known(key)) {
            let document = (!holds(&etag)).then(|| self.make(tile, &settings));
            return Answer { etag, document };
        }
        let document = self.make(tile, &settings);
        let etag = versions::etag(&document);
        if let Some(key) = made_of {
            self.versions.keep(key, account, &etag);
        }
        Answer { document: (!holds(&etag)).then_some(document), etag }
    }

    /// Forgets the documents of an account that is deleted.
    pub fn forget(&self, account: &str) {
        self.versions.forget(account);
    }

    fn make<Theme>(&self, tile: &Tile<Theme>, settings: &str) -> String {
        let language = tile.language.unwrap_or(Language::En);
        let (mut page, _) = strings::in_language(tile.page, language);
        if tile.lacks_scripts {
            page = with_notice(&page, language);
        }
        sdk::put_into(&scripts::with_own_address(page, &self.tiles_origin, self.scripts), settings)
    }
}

/// `img-src` names the path of given files at the tiles' origin and nothing else of it: a source with a path that
/// ends in `/` allows that path and what lies under it, and nothing under `/f/` ever answers with a redirect,
/// after which a browser would compare the origin alone. The sandbox is the one of the board's frames, so that a
/// document stays in it however it is loaded.
fn headers(board_origin: &str, tiles_origin: &str, from: ScriptsFrom) -> Vec<(&'static str, String)> {
    let policy = format!(
        "default-src 'none'; script-src 'unsafe-inline' {}; style-src 'unsafe-inline'; img-src data: blob: {tiles_origin}/f/; media-src data: blob:; font-src data:; \
         connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors {board_origin}; sandbox allow-scripts allow-forms",
        scripts::sources(tiles_origin, from)
    );
    vec![
        ("content-security-policy", policy),
        ("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), clipboard-read=(), display-capture=()".into()),
        ("cross-origin-resource-policy", "same-site".into()),
        ("referrer-policy", "no-referrer".into()),
        ("x-content-type-options", "nosniff".into()),
        ("x-robots-tag", "noindex, nofollow".into()),
    ]
}

/// The page with a line at its foot that says why the preview may not work.
fn with_notice(page: &str, language: Language) -> String {
    let notice = match language {
        Language::En => "Some scripts of this tile are not fetched for previews at the moment, so this preview shows it without them.",
        Language::De => "Einige Skripte dieser Kachel werden für Vorschauen gerade nicht geholt, darum fehlen sie in dieser Vorschau.",
    };
    let notice = format!(
        "<div role=\"status\" data-tilee-preview-notice style=\"position:fixed;left:0;right:0;bottom:0;z-index:2147483647;margin:0;\
         padding:4px 8px;font:12px/1.4 system-ui,sans-serif;background:#fff8d6;color:#3a3000;border-top:1px solid #e0c860\">{notice}</div>"
    );
    regex!(END, r"(?i-u)</body\s*>");
    let (before, after) = page.split_at(END.find_iter(page).last().map_or(page.len(), |end| end.start()));
    [before, &notice, after].concat()
}

/// JSON as a script element may hold it: nothing in it can end the element.
fn inside_a_script(json: &str) -> String {
    let mut out = String::with_capacity(json.len());
    for c in json.chars() {
        match c {
            '<' | '>' | '&' | '\u{2028}' | '\u{2029}' => out.push_str(&format!("\\u{:04x}", u32::from(c))),
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGE: &str = "<!doctype html>\n<head><script src=\"https://cdn.jsdelivr.net/npm/a@1.0.0/a.js\"></script></head><body><p>{{t.hi}}</p></body>\
        <script type=\"application/json\" data-board-strings>{\"en\":{\"hi\":\"Hello\"},\"de\":{\"hi\":\"Hallo\"}}</script>";

    fn documents() -> Documents {
        Documents::new("https://board.example", "https://tiles.example", ScriptsFrom::Hub)
    }

    fn with_tile<T>(change: impl FnOnce(&mut Tile<'_, &'static str>), then: impl FnOnce(&Tile<'_, &'static str>) -> T) -> T {
        let pictures = BTreeMap::new();
        let mut tile = Tile { name: "todo", page: PAGE, language: Some(Language::De), theme: &"dark", look: "", pictures: &pictures, lacks_scripts: false };
        change(&mut tile);
        then(&tile)
    }

    fn made(change: impl FnOnce(&mut Tile<'_, &'static str>)) -> String {
        with_tile(change, |tile| documents().answer("a", None, tile, |_| false).document.expect("nobody holds it"))
    }

    #[test]
    fn a_document_is_in_the_viewers_language_with_the_hubs_address_and_the_sdk_first() {
        let document = made(|_| ());
        assert!(document.starts_with("<!doctype html>\n<head><script data-board-sdk>"));
        assert!(document.ends_with("</script><script src=\"https://tiles.example/npm/a@1.0.0/a.js\"></script></head><body><p>Hallo</p></body>"));
        assert!(document.contains(r#"({"name":"todo","shellOrigin":"https://board.example","theme":"dark","lang":"de"})"#));
        let without = made(|tile| tile.language = None);
        assert!(without.contains("<p>Hello</p>") && without.contains(r#""theme":"dark"})"#));
    }

    #[test]
    fn a_preview_says_which_scripts_it_lacks() {
        let document = made(|tile| tile.lacks_scripts = true);
        assert!(document.contains("<p>Hallo</p><div role=\"status\" data-tilee-preview-notice"));
        assert!(document.ends_with("darum fehlen sie in dieser Vorschau.</div></body>"));
    }

    #[test]
    fn a_version_is_known_by_what_the_document_is_made_of() {
        let documents = documents();
        let ask = |source: &str, page: &'static str, language, held: Option<&str>| {
            with_tile(|tile| (tile.page, tile.language) = (page, Some(language)), |tile| documents.answer("a", Some(source), tile, |etag| held == Some(etag)))
        };
        let first = ask("1", PAGE, Language::De, None);
        assert!(first.document.is_some());
        assert_eq!(ask("1", PAGE, Language::De, Some(&first.etag)), Answer { etag: first.etag.clone(), document: None });
        // The source says which page it is, so the page is not looked at again.
        assert_eq!(ask("1", "another page", Language::De, None).etag, first.etag);
        for other in [ask("2", "another page", Language::De, Some(&first.etag)), ask("1", PAGE, Language::En, Some(&first.etag))] {
            assert!(other.document.is_some() && other.etag != first.etag);
        }
        documents.forget("b");
        assert_eq!(ask("1", "another page", Language::De, None).etag, first.etag);
        documents.forget("a");
        assert_ne!(ask("1", "another page", Language::De, None).etag, first.etag);
    }

    #[test]
    fn a_document_may_reach_nothing_but_its_scripts_and_pictures() {
        let documents = documents();
        let (name, policy) = &documents.headers()[0];
        assert_eq!(*name, "content-security-policy");
        assert_eq!(
            policy,
            "default-src 'none'; script-src 'unsafe-inline' https://tiles.example/npm/ https://tiles.example/gh/ https://tiles.example/ajax/libs/; style-src 'unsafe-inline'; \
             img-src data: blob: https://tiles.example/f/; media-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; \
             frame-ancestors https://board.example; sandbox allow-scripts allow-forms"
        );
    }
}

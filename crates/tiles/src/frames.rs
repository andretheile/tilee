//! The documents that show the tiles, each in its frame.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, Uri, header};
use axum::response::{IntoResponse as _, Response};
use axum::routing::get;
use tilee_boards::{Address, Boards, TileId};
use tilee_document::Documents;
use tilee_kit::clients::Client;
use tilee_kit::limits::Rate;
use tilee_kit::{Deleted, Kit, Routes, Who};
use tilee_rules::Language;
use tilee_rules::theme::Theme;
use tilee_scripts::Scripts;
use tilee_web::{Compressed, Version};
use url::form_urlencoded;

use crate::given::Given;
use crate::instead::{Instead, TOO_OFTEN};
use crate::sight::{Sight, Source};

const MINUTE: Duration = Duration::from_secs(60);
/// So many documents an account asks for in a minute: six loads of a board at its largest. One that did not change costs
/// next to nothing, a new one of 1 MB a few milliseconds.
const OF_AN_ACCOUNT: usize = 1200;
/// The same for whoever comes without one, which are the visitors of pages and links.
const OF_A_STRANGER: usize = 120;
/// How often documents that nobody asks for any more are dropped.
const TIDY: Duration = Duration::from_secs(10 * 60);

pub(crate) struct Frames {
    kit: Arc<Kit>,
    boards: Boards,
    scripts: Scripts,
    documents: Documents,
    compressed: Compressed,
    sight: Sight,
    given: Option<Arc<Given>>,
    headers: HeaderMap,
    accounts: Rate<Arc<str>>,
    strangers: Rate<Client>,
}

/// A page that somebody may see, and how.
pub(crate) struct Shown<'a> {
    /// With whose documents it is kept.
    pub account: &'a str,
    pub name: &'a str,
    pub page: &'a str,
    /// What tells this page from every other one, so that a version that is known is not made again.
    pub source: Option<&'a str>,
    pub theme: &'a Theme,
    /// CSS of the person's own, for the one whose tile it is, on their own board.
    pub own_css: &'a str,
    pub language: Option<Language>,
    pub pictures: BTreeMap<String, String>,
    pub lacks_scripts: bool,
    /// Who may keep it, and for how long.
    pub kept: &'static str,
}

impl Frames {
    pub fn new(kit: &Arc<Kit>, boards: &Boards, scripts: &Scripts, sight: &Sight, given: Option<&Arc<Given>>) -> Arc<Self> {
        let documents = Documents::new(kit.settings.origin.as_str(), kit.settings.tiles.as_str(), scripts.from());
        let mut headers = HeaderMap::new();
        for (name, value) in documents.headers() {
            if let Ok(value) = HeaderValue::try_from(value) {
                headers.insert(HeaderName::from_static(name), value);
            }
        }
        let frames = Arc::new(Self {
            kit: Arc::clone(kit),
            boards: boards.clone(),
            scripts: scripts.clone(),
            documents,
            compressed: Compressed::default(),
            sight: sight.clone(),
            given: given.cloned(),
            headers,
            accounts: Rate::new(OF_AN_ACCOUNT, MINUTE).forgetting(),
            strangers: Rate::new(OF_A_STRANGER, MINUTE).forgetting(),
        });
        // The kit has what is told here, so this must not have the kit.
        let weak = Arc::downgrade(&frames);
        kit.on(move |Deleted { account }| {
            if let Some(frames) = weak.upgrade() {
                frames.documents.forget(account);
                frames.compressed.forget(account);
            }
        });
        let compressed = frames.compressed.clone();
        kit.work.every("documents", TIDY, move || {
            compressed.drop_unused();
            async { Ok(()) }
        });
        frames
    }

    /// What a document carries, but for who may keep it.
    pub fn headers(&self) -> &HeaderMap {
        &self.headers
    }

    pub fn routes(self: &Arc<Self>) -> Routes {
        let documents = [["/w/{account}/{tile}", "/w/{account}/{tile}/"], ["/s/{sealed}", "/s/{sealed}/"], ["/v/{sealed}", "/v/{sealed}/"], ["/p/{sealed}", "/p/{sealed}/"]];
        documents.into_iter().fold(Routes::new(), |routes, [without_slash, path]| {
            routes.at(path, Who::SERVICE, get(document).with_state(Arc::clone(self))).at(without_slash, Who::SERVICE, get(with_slash))
        })
    }

    async fn answer(&self, client: Client, uri: &Uri, asked: &HeaderMap) -> Result<Response, Instead> {
        let path = uri.path();
        // Counted before the address is read, as anybody can make one up.
        if path.starts_with("/v/") || path.starts_with("/p/") {
            self.count_stranger(client)?;
        }
        let is_local = self.kit.settings.is_local();
        let address = self.boards.addressed(path, uri.query().unwrap_or_default()).ok_or(if is_local { Instead::Nothing } else { Instead::NotValid })?;
        if let Address::Own { tile: of, .. } = &address {
            self.count(&of.owner)?;
        } else if let Address::Shared { viewer, .. } | Address::Elsewhere { viewer, .. } = &address {
            self.count(viewer)?;
        }
        let page = self.sight.page(&address).await?.ok_or(Instead::Nothing)?;
        let (html, source) = page.text().ok_or(Instead::Nothing)?;
        // The folder is edited while its board is open: what its pages name now is fetched. So is what is named by a page from
        // another server, which no account here has published.
        let is_elsewhere = matches!(page.from, Source::Elsewhere(_));
        let lacks_scripts = (is_local || is_elsewhere) && self.scripts.shown(&page.account, html).await? && is_elsewhere;
        let pictures = match &self.given {
            Some(given) if !is_elsewhere => given.addresses(&address, TileId { owner: Arc::clone(&page.account), name: page.name.clone() }).await?,
            _ => BTreeMap::new(),
        };
        let shown = Shown {
            account: &page.account,
            name: &page.name,
            page: html,
            source: Some(&source),
            theme: &page.theme,
            own_css: if matches!(address, Address::Own { .. }) { page.theme.css_for_own_tiles() } else { "" },
            language: language(uri.query()),
            pictures,
            lacks_scripts,
            kept: "private, no-cache",
        };
        Ok(self.show(asked, shown).await)
    }

    /// The document of a page, for a request with the headers `asked`.
    pub async fn show(&self, asked: &HeaderMap, shown: Shown<'_>) -> Response {
        let Shown { account, name, page, source, theme, own_css, language, pictures, lacks_scripts, kept } = shown;
        let tokens = theme.tokens_of(name);
        let mut look = tokens.tile_css();
        if !own_css.is_empty() {
            look = look + "\n" + own_css;
        }
        let tile = tilee_document::Tile { name, page, language, theme: &tokens, look: &look, pictures: &pictures, lacks_scripts };
        let headers = HeaderMap::from_iter([(header::CACHE_CONTROL, HeaderValue::from_static(kept))]);
        let make = |is_there: &mut dyn FnMut(&str) -> bool| {
            let tilee_document::Answer { etag, document } = self.documents.answer(account, source, &tile, is_there);
            Version { etag, document }
        };
        self.compressed.answer(asked, headers, account, make).await
    }

    /// Counts a document for somebody without an account.
    pub fn count_stranger(&self, client: Client) -> Result<(), Instead> {
        self.strangers.take(client, self.kit.clock.now()).map_err(|_| Instead::TooOften(TOO_OFTEN))
    }

    /// Counts a document for whoever sees it on their own page.
    pub fn count(&self, account: &Arc<str>) -> Result<(), Instead> {
        // This is shown in the place of the tile, whose frame does not load again by itself.
        let too_often = "This board asked for its tiles too often in the last minute. Reload the page in a minute to see this one.";
        self.accounts.take(Arc::clone(account), self.kit.clock.now()).map_err(|_| Instead::TooOften(too_often))
    }
}

async fn document(State(frames): State<Arc<Frames>>, client: Client, uri: Uri, asked: HeaderMap) -> Result<Response, Instead> {
    frames.answer(client, &uri, &asked).await
}

/// What a document loads is beside it, so it has the address of a folder.
pub(crate) async fn with_slash(uri: Uri) -> Response {
    let query = uri.query().map(|query| format!("?{query}")).unwrap_or_default();
    (StatusCode::PERMANENT_REDIRECT, [(header::LOCATION, format!("{}/{query}", uri.path()))]).into_response()
}

/// The language of the page around the frame, which it says in the frame's address (`locale=de-CH`). Its region is for the
/// SDK alone, so a document has two versions and not one for every region. A language that no tile has is English.
pub(crate) fn language(query: Option<&str>) -> Option<Language> {
    let (_, locale) = form_urlencoded::parse(query?.as_bytes()).find(|(name, _)| name == "locale")?;
    let mut parts = locale.split('-');
    let language = if parts.next() == Some("de") { Language::De } else { Language::En };
    let is_locale = parts.clone().count() <= 3 && parts.all(|part| (1..=8).contains(&part.len()) && part.bytes().all(|byte| byte.is_ascii_alphanumeric()));
    Some(if is_locale { language } else { Language::En })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_frame_says_the_language_of_its_page() {
        for (query, expected) in [
            ("locale=de", Some(Language::De)),
            ("v=draft&locale=de-CH", Some(Language::De)),
            ("locale=de-Latn-CH-1996", Some(Language::De)),
            ("locale=en-GB", Some(Language::En)),
            ("locale=fr", Some(Language::En)),
            ("locale=", Some(Language::En)),
            ("locale=DE", Some(Language::En)),
            ("locale=de-", Some(Language::En)),
            ("locale=de-a-b-c-d", Some(Language::En)),
            ("locale=de-%22", Some(Language::En)),
            ("v=draft", None),
        ] {
            assert_eq!(language(Some(query)), expected, "{query}");
        }
        assert_eq!(language(None), None);
    }
}

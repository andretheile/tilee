//! The documents that show the tiles, each in its frame.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, Uri, header};
use axum::response::{IntoResponse as _, Response};
use axum::routing::get;
use tilee_boards::{Address, Board, Boards, FarPage, View};
use tilee_document::Documents;
use tilee_kit::clients::Client;
use tilee_kit::limits::Rate;
use tilee_kit::{Answer, Deleted, Kit, Routes, Who};
use tilee_rules::Language;
use tilee_rules::names::TileName;
use tilee_rules::theme::Theme;
use tilee_scripts::Scripts;
use tilee_storage::{State as Stands, Visitor};
use tilee_web::{Compressed, Version};
use url::form_urlencoded;

use crate::background::Background;
use crate::instead::{Instead, TOO_OFTEN};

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
    background: Background,
    headers: HeaderMap,
    accounts: Rate<Arc<str>>,
    strangers: Rate<Client>,
}

/// A tile's page as somebody may see it at this moment.
struct Page {
    /// The account with whose documents it is kept: the owner, or whoever looks at a tile of another server.
    account: Arc<str>,
    name: TileName,
    from: Source,
    /// The look of where it is shown.
    theme: Theme,
}

/// Where the page of a tile is from.
enum Source {
    Board(Arc<Board>),
    /// Another server, whose owner's scripts are nobody's here.
    Elsewhere(FarPage),
}

impl Page {
    /// Its text, with what tells this text from every other one.
    fn text(&self) -> Option<(&str, String)> {
        match &self.from {
            Source::Board(board) => board.page(&self.name).map(|(html, revision)| (html, format!("{}\n{revision}", self.account))),
            Source::Elsewhere(FarPage { html, version }) => Some((html, format!("elsewhere\n{version}"))),
        }
    }
}

impl Frames {
    pub fn new(kit: &Arc<Kit>, boards: &Boards, scripts: &Scripts, background: &Background) -> Arc<Self> {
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
            background: background.clone(),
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
        let (path, now) = (uri.path(), self.kit.clock.now());
        // Counted before the address is read, as anybody can make one up.
        if path.starts_with("/v/") || path.starts_with("/p/") {
            self.strangers.take(client, now).map_err(|_| Instead::TooOften(TOO_OFTEN))?;
        }
        let is_local = self.kit.settings.is_local();
        let address = self.boards.addressed(path, uri.query().unwrap_or_default()).ok_or(if is_local { Instead::Nothing } else { Instead::NotValid })?;
        if let Address::Own { tile: of, .. } = &address {
            self.count(&of.owner)?;
        } else if let Address::Shared { viewer, .. } | Address::Elsewhere { viewer, .. } = &address {
            self.count(viewer)?;
        }
        let page = self.page(&address).await?.ok_or(Instead::Nothing)?;
        let (html, source) = page.text().ok_or(Instead::Nothing)?;
        // The folder is edited while its board is open: what its pages name now is fetched. So is what is named by a page from
        // another server, which no account here has published.
        let is_elsewhere = matches!(page.from, Source::Elsewhere(_));
        let lacks_scripts = (is_local || is_elsewhere) && self.scripts.shown(&page.account, html).await? && is_elsewhere;
        let tokens = page.theme.tokens();
        let look = tokens.tile_css();
        let pictures = BTreeMap::new();
        let tile = tilee_document::Tile { name: &page.name, page: html, language: language(uri.query()), theme: &tokens, look: &look, pictures: &pictures, lacks_scripts };
        let headers = HeaderMap::from_iter([(header::CACHE_CONTROL, HeaderValue::from_static("private, no-cache"))]);
        let make = |is_there: &mut dyn FnMut(&str) -> bool| {
            let tilee_document::Answer { etag, document } = self.documents.answer(&page.account, Some(&source), &tile, is_there);
            Version { etag, document }
        };
        Ok(self.compressed.answer(asked, headers, &page.account, make).await)
    }

    fn count(&self, account: &Arc<str>) -> Result<(), Instead> {
        // This is shown in the place of the tile, whose frame does not load again by itself.
        let too_often = "This board asked for its tiles too often in the last minute. Reload the page in a minute to see this one.";
        self.accounts.take(Arc::clone(account), self.kit.clock.now()).map_err(|_| Instead::TooOften(too_often))
    }

    /// What an address leads to now: nothing once the one it was made for may not see it any more.
    async fn page(&self, address: &Address) -> Answer<Option<Page>> {
        match address {
            Address::Own { tile, view } => {
                if !self.is_served(&tile.owner).await? {
                    return Ok(None);
                }
                let board = self.boards.board(&tile.owner, *view).await?;
                Ok(Some(Page { account: Arc::clone(&tile.owner), name: tile.name.clone(), theme: board.theme.clone(), from: Source::Board(board) }))
            }
            Address::Shared { tile, viewer } => {
                let Some(seen) = self.boards.seen(Visitor::User { id: viewer.to_string() }, tile).await? else { return Ok(None) };
                Ok(Some(Page { account: Arc::clone(&tile.owner), name: tile.name.clone(), theme: self.theme_of(viewer).await?, from: Source::Board(Arc::clone(seen.board())) }))
            }
            Address::Elsewhere { tile, viewer } => {
                let Some(page) = self.boards.far_page(viewer, tile).await? else { return Ok(None) };
                Ok(Some(Page { account: Arc::clone(viewer), name: tile.name.clone(), theme: self.theme_of(viewer).await?, from: Source::Elsewhere(page) }))
            }
            Address::OnPage { tile, visitor } => {
                let owner = Arc::clone(&tile.owner);
                let page = self.kit.look_at_all(move |everyone| Ok(if everyone.page_is_shown(&owner)? { Some(everyone.page(&owner)?) } else { None }));
                let Some(page) = page.await? else { return Ok(None) };
                let Some(seen) = self.boards.seen(visitor.clone(), tile).await? else { return Ok(None) };
                let board = Arc::clone(seen.board());
                let has_picture = !board.theme.shows_picture() || page.background && self.background.of(&tile.owner).await?.is_some();
                let theme = if has_picture { board.theme.clone() } else { board.theme.without_background() };
                Ok(Some(Page { account: Arc::clone(&tile.owner), name: tile.name.clone(), theme, from: Source::Board(board) }))
            }
            Address::Linked { link } => {
                let link = link.clone();
                let Some(link) = self.kit.look_at_all(move |everyone| Ok(everyone.link(&link)?)).await? else { return Ok(None) };
                let (owner, Ok(name)) = (Arc::from(link.owner), TileName::try_from(link.tile.as_str())) else { return Ok(None) };
                if !self.is_served(&owner).await? {
                    return Ok(None);
                }
                let board = self.boards.board(&owner, View::Published).await?;
                if !board.tiles.contains_key(&name) {
                    return Ok(None);
                }
                Ok(Some(Page { account: owner, name, theme: board.theme.without_background(), from: Source::Board(board) }))
            }
        }
    }

    /// The look of the board on which somebody has another one's tile, so that it goes with it. A tile can tell its owner what
    /// it is given, so it is no more than that.
    async fn theme_of(&self, viewer: &Arc<str>) -> Answer<Theme> {
        Ok(self.boards.board(viewer, View::Draft).await?.theme.for_another_account())
    }

    /// A suspended or a deleted account has nothing here, whatever is still kept of it.
    async fn is_served(&self, account: &Arc<str>) -> Answer<bool> {
        if self.kit.settings.is_local() {
            return Ok(true);
        }
        let account = Arc::clone(account);
        self.kit.look_at_all(move |everyone| Ok(everyone.state(&account)? == Stands::Served)).await
    }
}

async fn document(State(frames): State<Arc<Frames>>, client: Client, uri: Uri, asked: HeaderMap) -> Result<Response, Instead> {
    frames.answer(client, &uri, &asked).await
}

/// What a document loads is beside it, so it has the address of a folder.
async fn with_slash(uri: Uri) -> Response {
    let query = uri.query().map(|query| format!("?{query}")).unwrap_or_default();
    (StatusCode::PERMANENT_REDIRECT, [(header::LOCATION, format!("{}/{query}", uri.path()))]).into_response()
}

/// The language of the page around the frame, which it says in the frame's address (`locale=de-CH`). Its region is for the
/// SDK alone, so a document has two versions and not one for every region. A language that no tile has is English.
fn language(query: Option<&str>) -> Option<Language> {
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

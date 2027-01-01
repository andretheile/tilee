//! Tiles that somebody sees before they have them: a person who chooses one in the gallery, and on a server where anybody
//! may make an account a visitor. The page around the frame answers such a tile with its example, so there is nothing of
//! whoever looks in it. The gallery knows what is at an address, and who may see it.

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::extract::State;
use axum::http::{HeaderMap, Uri};
use axum::response::Response;
use axum::routing::get;
use tilee_boards::{Boards, View};
use tilee_gallery::{Gallery, NotShown, Previewed};
use tilee_kit::clients::Client;
use tilee_kit::{Routes, Who};
use tilee_rules::theme::Theme;
use tilee_scripts::Scripts;
use url::form_urlencoded;

use crate::frames::{Frames, Shown, language, with_slash};
use crate::instead::Instead;

/// With whose documents those for visitors are kept: no account has such a name.
const VISITORS: &str = "@visitors";

pub(crate) struct Previews {
    frames: Arc<Frames>,
    gallery: Gallery,
    boards: Boards,
    scripts: Scripts,
}

impl Previews {
    pub fn new(frames: &Arc<Frames>, gallery: &Gallery, boards: &Boards, scripts: &Scripts) -> Arc<Self> {
        Arc::new(Self { frames: Arc::clone(frames), gallery: gallery.clone(), boards: boards.clone(), scripts: scripts.clone() })
    }

    pub fn routes(self: &Arc<Self>) -> Routes {
        Routes::new().at("/l/{sealed}", Who::SERVICE, get(with_slash)).at("/l/{sealed}/", Who::SERVICE, get(for_a_person).with_state(Arc::clone(self))).at(
            "/gallery/{kind}/{id}/{version}/",
            Who::SERVICE,
            get(for_visitors).with_state(Arc::clone(self)),
        )
    }
}

/// In the look of the person's own board, on which they may want it.
async fn for_a_person(State(previews): State<Arc<Previews>>, uri: Uri, asked: HeaderMap) -> Result<Response, Instead> {
    let found = previews.gallery.previewed(below("/l/", &uri)).await?;
    let Previewed { viewer, tile, page, language: reads } = found.map_err(|why| match why {
        NotShown::Forbidden => Instead::NotValid,
        NotShown::Gone => Instead::Nothing,
    })?;
    previews.frames.count(&viewer)?;
    let lacks_scripts = previews.scripts.shown(&viewer, &page).await?;
    let board = previews.boards.board(&viewer, View::Draft).await?;
    let shown = Shown {
        account: &viewer,
        name: &tile,
        page: &page,
        source: None,
        theme: &board.theme,
        own_css: "",
        language: Some(language(uri.query()).unwrap_or(reads)),
        pictures: BTreeMap::new(),
        lacks_scripts,
        // The next one who has this browser may be somebody else.
        kept: "no-store",
    };
    Ok(previews.frames.show(&asked, shown).await)
}

/// The same for everybody, and always the same at one address, so anybody may keep it. Nothing is fetched for a visitor:
/// a script that the hub does not have is left out.
async fn for_visitors(State(previews): State<Arc<Previews>>, client: Client, uri: Uri, asked: HeaderMap) -> Result<Response, Instead> {
    previews.frames.count_stranger(client)?;
    // With more in it, it would be another address of the same, and be kept once more.
    let says_more = form_urlencoded::parse(uri.query().unwrap_or_default().as_bytes()).any(|(name, _)| name != "locale");
    let named = below("/gallery/", &uri);
    let found = if says_more { None } else { previews.gallery.visited(named).await? };
    let (tile, page) = found.ok_or(Instead::Nothing)?;
    let shown = Shown {
        account: VISITORS,
        name: &tile,
        page: &page,
        source: Some(&format!("{VISITORS}\n{named}")),
        theme: &Theme::default(),
        own_css: "",
        language: language(uri.query()),
        pictures: BTreeMap::new(),
        lacks_scripts: false,
        kept: "public, max-age=86400, immutable",
    };
    Ok(previews.frames.show(&asked, shown).await)
}

/// What stands in an address after this folder, as it was written.
fn below<'a>(folder: &str, uri: &'a Uri) -> &'a str {
    uri.path().strip_prefix(folder).and_then(|rest| rest.strip_suffix('/')).unwrap_or_default()
}

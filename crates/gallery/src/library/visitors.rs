//! What somebody without an account sees of the library, on a server where anybody may make one: the starters and the
//! ideas, so that whoever comes from a link knows what they could have. Never what people here offer, and nothing that
//! counts or marks anything. All of it is the same for everybody, so anybody may keep it for a while.

use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_kit::typed::{Written, get};
use tilee_kit::{Answer, Refusal, Routes, Who, aside};
use tilee_rules::Language;
use tilee_rules::clock::Zone;
use tilee_rules::hash::sha256;
use tilee_rules::names::TileName;
use tilee_rules::taken::PAGE;
use tokio::sync::Mutex;
use tokio::time::Instant;

use super::entry::{About, Of};
use super::{Library, Whole};
use crate::ids::Id;

const PATH: &str = "/api/visitors/gallery";
/// The hub keeps a list so long, and so may anybody else.
const KEPT: Duration = Duration::from_mins(1);
/// So many digits of a hash name a list.
const TAG: usize = 24;

/// The last list in each language.
#[derive(Default)]
pub struct Visitors {
    en: Mutex<Option<List>>,
    de: Mutex<Option<List>>,
}

#[derive(Clone)]
struct List {
    made: Instant,
    body: Bytes,
    tag: HeaderValue,
}

/// The starters, and the ideas of the galleries.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "VisitorGalleryResponse")]
struct SeenByAll<'a> {
    entries: Vec<Seen<'a>>,
}

/// An entry as a visitor sees it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "VisitorEntry")]
struct Seen<'a> {
    #[serde(flatten)]
    about: About<'a>,
    /// Where its preview is.
    preview: String,
    /// The made-up data that it is shown with.
    example: Value,
    /// Open, it needs the width of a board.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    wide: bool,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "VisitorsAsked")]
struct Asked {
    lang: Option<String>,
}

pub fn routes(library: &Arc<Library>) -> Routes {
    // With a cookie it is no other answer, and whoever keeps the answer for others must find none in it.
    Routes::new().at(PATH, Who::STRANGE_SERVICE, get(list).fallback(only_read).with_state(Arc::clone(library)))
}

/// Elsewhere it is as if there were no such path.
fn nothing(method: &Method) -> Refusal {
    Refusal::missing("not_found", format!("no endpoint {method} {PATH}"))
}

async fn only_read(State(library): State<Arc<Library>>, method: Method) -> Refusal {
    if library.visitors.is_none() {
        return nothing(&method);
    }
    let refusal = Refusal::new(StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed", "the gallery for visitors is read with GET");
    refusal.header(header::ALLOW, HeaderValue::from_static("GET, HEAD"))
}

async fn list(State(library): State<Arc<Library>>, Query(asked): Query<Asked>, headers: HeaderMap) -> Answer<Written<SeenByAll<'static>>> {
    let language = if asked.lang.as_deref() == Some("de") { Language::De } else { Language::En };
    let List { body, tag, .. } = library.for_visitors(language).await?;
    let named = [
        (header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=60")),
        (header::CONTENT_TYPE, HeaderValue::from_static("application/json; charset=utf-8")),
        (header::ETAG, tag),
    ];
    Ok(Written::kept(tilee_web::unless_held(&headers, HeaderMap::from_iter(named), body)))
}

impl Library {
    async fn for_visitors(self: &Arc<Self>, language: Language) -> Answer<List> {
        let visitors = self.visitors.as_ref().ok_or_else(|| nothing(&Method::GET))?;
        // Whoever comes meanwhile waits for the same list.
        let mut last = if language == Language::De { &visitors.de } else { &visitors.en }.lock().await;
        if let Some(list) = last.as_ref().filter(|list| list.made.elapsed() < KEPT) {
            return Ok(list.clone());
        }
        let shelf = self.stock.shelf().await?;
        let ids: Vec<_> = shelf.entries().iter().filter(|entry| !matches!(entry.of, Of::Account(_))).map(|entry| entry.id.clone()).collect();
        let sources = self.stock.sources.clone();
        let all = self.kit.look_at_all(move |everyone| ids.iter().filter_map(|id| Whole::of(everyone, &sources, id).transpose()).collect::<Answer<Vec<_>>>()).await?;
        let library = Arc::clone(self);
        let made = aside(move || {
            let seen = |whole| library.seen(whole, language);
            serde_json::to_string(&SeenByAll { entries: all.iter().filter_map(seen).collect() }).map_err(Refusal::broken)
        });
        let body = Bytes::from(made.await?);
        let tag = HeaderValue::try_from(format!("\"{}\"", &sha256(&body)[..TAG])).map_err(Refusal::broken)?;
        Ok(last.insert(List { made: Instant::now(), body, tag }).clone())
    }

    fn seen<'a>(&self, whole: &'a Whole, language: Language) -> Option<Seen<'a>> {
        let entry = &whole.entry;
        let named = match &entry.id {
            Id::Starter(name) => format!("s/{name}"),
            id @ Id::Idea(..) => format!("g/{id}"),
            _ => return None,
        };
        let preview = format!("{}/gallery/{named}/{}/", self.kit.settings.tiles.as_str(), entry.facts.version);
        Some(Seen { about: entry.about(language), preview, example: self.example(whole, language, &Zone::utc()), wide: whole.is_wide() })
    }

    /// The page at such an address, of which `named` is what stands after `/gallery/`, and what the tile is called.
    pub async fn visited(&self, named: &str) -> Answer<Option<(TileName, String)>> {
        let Some((id, version)) = self.visitors.as_ref().and_then(|_| of_address(named)) else { return Ok(None) };
        let whole = self.stock.whole(id).await?.filter(|whole| whole.entry.facts.version == version);
        Ok(whole.and_then(|whole| Some((whole.entry.name.clone(), whole.file(PAGE)?.to_owned()))))
    }
}

/// Which version of what such an address names. It names each in one way only.
fn of_address(named: &str) -> Option<(Id, u32)> {
    let (what, version) = named.rsplit_once('/')?;
    let id = match what.split_once('/')? {
        ("s", name) => Id::Starter(name.try_into().ok()?),
        ("g", id) => id.parse().ok().filter(|id| matches!(id, Id::Idea(..)))?,
        _ => return None,
    };
    let number = version.parse().ok()?;
    (u32::to_string(&number) == version).then_some((id, number))
}

//! The library as the page, the builder and a workspace ask for it.
//!
//! A person offers, withdraws and sees copies; their builder reads the library and has a copy checked, and never offers
//! one; their workspace brings the copies that the builder prepared.

use std::collections::BTreeSet;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_boards::Tile;
use tilee_chat::OfferCard;
use tilee_check::Left;
use tilee_kit::typed::{Body, Done, Written, get, post};
use tilee_kit::{Answer, By, Caller, Refusal, Routes, RunKind, Sent, Who};
use tilee_rules::hash::Sha256;
use tilee_rules::names::TileName;
use tilee_rules::taken::{self, FILE_MAX_BYTES, File, MAX_BYTES};
use tilee_rules::text::{first_units, is_space, units};
use tokio::task::spawn_blocking;

use super::Library;
use super::arriving::{OnItsWay, Taken};
use super::copies::{Checked, ShownCopy, ShownStanding};
use super::entry::{Reader, Shown};
use super::offers::Prepared;
use super::search::{self, What};
use super::takes::{Agreed, Wanted, unknown_entry};
use super::updates::{ToMerge, Update, Yes};
use super::{ShownWhole, visitors};
use crate::proposals;
use crate::starters::IdeaWords;

/// How long a request may be, in UTF-16 units, and how much is found for it: in the gallery, and for a builder.
const REQUEST_MOST: usize = 500;
const FOUND_MOST: usize = 24;
const MATCHES_MOST: usize = 3;
const SMALL: usize = 8 * 1024;
/// A name, and what a person agrees to.
const A_YES: usize = 4 * 1024;
const CARDS: usize = 16 * 1024;
/// A builder offers so many things at once, each with a sentence of so many UTF-16 units.
const CARDS_MOST: usize = 3;
const SENTENCE: usize = 300;
const COPY: usize = 2 * 1024 * 1024;
/// So many files are read of a copy, for whoever sends too many to be told which.
const FILES_MOST: usize = 8;

/// Why nobody but the person themself gets a newer version of a tile.
const UPDATES: &str = "an update is the person's, on the page";

type On = State<Arc<Library>>;

pub fn routes(library: &Arc<Library>) -> Routes {
    let on = || Arc::clone(library);
    Routes::new()
        .at("/api/library", Who::PERSON, get(list).post(offer).with_state(on()))
        .at("/api/library/check", Who::PERSON, routing::post(check).with_state(on()))
        .at("/api/library/prepared/{tile}", Who::PERSON, get(prepared).with_state(on()))
        .at("/api/library/standing/{tile}", Who::PERSON, get(standing).with_state(on()))
        .at("/api/library/updates/{tile}", Who::PERSON, get(update).post(renew).with_state(on()))
        .at("/api/library/updates/{tile}/merge", Who::PERSON, post(lay_out).with_state(on()))
        .at("/api/library/{id}/take", Who::PERSON, post(take).with_state(on()))
        .at("/api/library/{id}", Who::PERSON, get(one).delete(withdraw).with_state(on()))
        .at("/api/widgets/search", Who::PERSON, routing::post(search).with_state(on()))
        .at("/api/gallery/ideas", Who::PERSON, get(ideas).with_state(on()))
        .at("/api/workspace/runs/{run}/offers", Who::WORKSPACE, routing::post(offer_cards).with_state(on()))
        .at("/api/workspace/offers", Who::WORKSPACE, routing::get(copies).with_state(on()))
        .at("/api/workspace/offers/{tile}", Who::WORKSPACE, routing::put(keep).delete(drop_copy).with_state(on()))
        .and(library.proposals.as_ref().map(proposals::routes).unwrap_or_default())
        .and(visitors::routes(library))
}

/// What stands behind the `?` of a request.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "LibraryAsked")]
struct Asked {
    /// What is searched for.
    q: Option<String>,
    /// The language to answer in; the person's own when none is named.
    lang: Option<String>,
}

impl Asked {
    async fn reader(&self, library: &Library, caller: &Caller) -> Answer<Reader> {
        // Any other language is as if none was named.
        let language = self.lang.as_deref().and_then(|code| code.parse().ok());
        let caller = caller.clone();
        library.kit.look_at_all(move |everyone| Reader::of(everyone, &caller, language)).await
    }
}

/// Refuses whoever is not a person at the page.
pub fn only_a_person(caller: &Caller, why: &'static str) -> Answer<()> {
    if caller.person().is_some() { Ok(()) } else { Err(Refusal::forbidden("token_not_allowed", why)) }
}

fn named(tile: &str) -> Answer<TileName> {
    tile.try_into().map_err(|_| Refusal::invalid("invalid_widget_name", "widget names are lowercase letters, digits and hyphens, at most 40 characters"))
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "LibraryListResponse")]
struct Listed<'a> {
    /// How they were searched for.
    #[serde(skip_serializing_if = "Option::is_none")]
    by: Option<search::By>,
    entries: Vec<Found<'a>>,
}

/// An entry in a list of the library.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "LibraryFound")]
struct Found<'a> {
    #[serde(flatten)]
    entry: Shown<'a>,
    /// How well it fits, or null when only words were compared.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(extend("null" = true))]
    score: Option<Option<f64>>,
}

async fn list(State(library): On, caller: Caller, Query(mut asked): Query<Asked>) -> Answer<Written<Listed<'static>>> {
    let search = match asked.q.take() {
        None => None,
        Some(request) if request.trim().is_empty() || units(&request) > REQUEST_MOST => {
            return Err(Refusal::invalid("invalid_query", format!("q is 1 to {REQUEST_MOST} characters")));
        }
        Some(request) => Some(library.search(&caller.account, request, false).await?),
    };
    let reader = asked.reader(&library, &caller).await?;
    let shelf = library.stock.shelf().await?;
    let mut theirs = library.theirs(&caller.account, &shelf).await?;
    // Of a long list each entry gets an address for its preview, which takes a while.
    let answer = spawn_blocking(move || {
        let mut found = |entry, score| Found { entry: library.show(entry, &reader, &mut theirs), score };
        let listed = match &search {
            None => Listed { by: None, entries: shelf.entries().iter().map(|entry| found(entry, None)).collect() },
            Some(search) => {
                let mut entries = Vec::new();
                for one in search.best(FOUND_MOST) {
                    if let What::Entry(entry) = one.what {
                        entries.push(found(entry, Some(search.score(&one))));
                    }
                }
                Listed { by: Some(search.by()), entries }
            }
        };
        Written::json(listed)
    });
    answer.await.map_err(Refusal::broken)
}

/// What a builder looks for before it builds.
#[derive(Deserialize)]
struct Searched {
    q: String,
}

/// What there is already for a request.
#[derive(Serialize)]
struct Matches<'a> {
    by: search::By,
    matches: Vec<Matched<'a>>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Matched<'a> {
    Own { widget: &'a TileName, title: &'a str, description: &'a str, score: Option<f64> },
    Entry { entry: Box<Found<'a>>, score: Option<f64> },
}

async fn search(State(library): On, caller: Caller, sent: Sent) -> Answer<Response> {
    let Searched { q: request } = sent.json(SMALL).await?;
    if request.trim().is_empty() || units(&request) > REQUEST_MOST {
        return Err(Refusal::invalid("invalid_body", format!("q: what the person asked for, in 1 to {REQUEST_MOST} characters")));
    }
    let search = library.search(&caller.account, request, true).await?;
    let reader = library.kit.look_at_all(move |everyone| Reader::of(everyone, &caller, None)).await?;
    let answer = spawn_blocking(move || {
        let matches = search.best(MATCHES_MOST).into_iter().map(|one| {
            let score = search.score(&one);
            match one.what {
                What::Own(widget, Tile { manifest, .. }) => {
                    Matched::Own { widget, title: manifest.title_in(reader.language), description: manifest.description.as_deref().unwrap_or_default(), score }
                }
                What::Entry(entry) => {
                    let entry = entry.shown(&reader, library.preview(&reader, entry), Vec::new(), None);
                    Matched::Entry { entry: Box::new(Found { entry, score: Some(score) }), score }
                }
            }
        });
        Json(Matches { by: search.by(), matches: matches.collect() }).into_response()
    });
    answer.await.map_err(Refusal::broken)
}

async fn one(State(library): On, caller: Caller, Path(id): Path<String>, Query(asked): Query<Asked>) -> Answer<Written<ShownWhole<'static>>> {
    show_one(&library, &caller, id.parse().map_err(|_| unknown_entry())?, &asked).await
}

async fn show_one(library: &Library, caller: &Caller, id: crate::ids::Id, asked: &Asked) -> Answer<Written<ShownWhole<'static>>> {
    let reader = asked.reader(library, caller).await?;
    let whole = library.stock.whole(id).await?.ok_or_else(unknown_entry)?;
    Ok(Written::json(library.show_whole(&whole, &reader).await?))
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "GalleryIdeasResponse")]
struct Ideas<'a> {
    ideas: Vec<ShownIdea<'a>>,
}

/// One of the product's ideas in words for the assistant.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "GalleryIdea")]
struct ShownIdea<'a> {
    id: &'a str,
    #[serde(flatten)]
    words: &'a IdeaWords,
}

async fn ideas(State(library): On, caller: Caller, Query(asked): Query<Asked>) -> Answer<Written<Ideas<'static>>> {
    let Reader { language, .. } = asked.reader(&library, &caller).await?;
    let ideas = library.stock.sources.starters.ideas().iter().map(|idea| ShownIdea { id: &idea.id, words: idea.words(language) }).collect();
    Ok(Written::json(Ideas { ideas }))
}

async fn prepared(State(library): On, caller: Caller, Path(tile): Path<String>, Query(asked): Query<Asked>) -> Answer<Json<ShownCopy>> {
    only_a_person(&caller, "a prepared copy is its owner's, on the page")?;
    let tile = named(&tile)?;
    let reader = asked.reader(&library, &caller).await?;
    Ok(Json(library.prepared(&reader, &tile).await?))
}

async fn standing(State(library): On, caller: Caller, Path(tile): Path<String>) -> Answer<Json<ShownStanding>> {
    only_a_person(&caller, "where a tile stands in the gallery is its owner's, on the page")?;
    Ok(Json(library.standing(&caller.account, &named(&tile)?).await?))
}

/// A copy that the builder asks about. Its files are judged one by one, so any name is read here.
#[derive(Deserialize)]
struct Asks {
    widget: TileName,
    files: Vec<File>,
    #[serde(default)]
    problems: Value,
}

async fn check(State(library): On, caller: Caller, sent: Sent) -> Answer<Json<Checked>> {
    if !matches!(&caller.by, By::Run(run) if run.kind == RunKind::Builder) {
        return Err(Refusal::forbidden("token_not_allowed", "the check of a prepared copy is for the builder, in a run (bin/board library prepare --check)"));
    }
    let Asks { widget, files, problems } = sent.json(COPY).await?;
    few(&files)?;
    let copy = Prepared { commit: String::new(), files, left: Left::read(&problems), hash: String::new(), at: String::new() };
    Ok(Json(library.check(&caller.account, &widget, copy).await?))
}

fn few(files: &[File]) -> Answer<()> {
    if files.len() <= FILES_MOST { Ok(()) } else { Err(Refusal::invalid("invalid_body", format!("files: a copy has at most {FILES_MOST} files"))) }
}

/// What a person says yes to when they offer a tile to the others here.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "LibraryOffer")]
struct Offers {
    widget: TileName,
    /// Which version of the text the person said yes to.
    consent: String,
    /// The hash of the copy that they were shown.
    shown: Sha256,
}

async fn offer(State(library): On, caller: Caller, asked: Query<Asked>, sent: Body<Offers>) -> Answer<(StatusCode, Written<ShownWhole<'static>>)> {
    only_a_person(&caller, "offering is the person's, on the page: an agent prepares an offer and never makes one")?;
    let Offers { widget, consent, shown } = sent.json(SMALL).await?;
    let reader = asked.reader(&library, &caller).await?;
    let id = library.put(&caller, &reader, &widget, (&consent, &shown)).await?;
    Ok((StatusCode::CREATED, show_one(&library, &caller, id, &asked).await?))
}

async fn withdraw(State(library): On, caller: Caller, Path(id): Path<String>) -> Answer<Json<Done>> {
    only_a_person(&caller, "withdrawing is the owner's, on the page")?;
    library.withdraw(&caller, &id).await?;
    Ok(Json(Done::IT_IS))
}

/// A take, by the version of the entry that the person was shown.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "TakeRequest")]
struct Take {
    version: u32,
    /// What the tile is to be called.
    #[serde(rename = "as")]
    name: Option<TileName>,
    /// Whether it is to stand on the board, and not only be there.
    place: Option<bool>,
    #[serde(flatten)]
    agreed: Agreed,
}

async fn take(State(library): On, caller: Caller, Path(id): Path<String>, Query(asked): Query<Asked>, sent: Body<Take>) -> Answer<Written<Taken>> {
    only_a_person(&caller, "taking is the person's, on the page")?;
    let id = id.parse().map_err(|_| unknown_entry())?;
    let Take { version, name, place, agreed } = sent.json(A_YES).await?;
    let reader = asked.reader(&library, &caller).await?;
    let wanted = Wanted { name, place: place.unwrap_or(true), is_given: false };
    library.take(&caller, &reader, id, (version, &agreed), wanted).await.map(Written::kept)
}

async fn update(State(library): On, caller: Caller, Path(tile): Path<String>, Query(asked): Query<Asked>) -> Answer<Json<Update>> {
    only_a_person(&caller, UPDATES)?;
    let reader = asked.reader(&library, &caller).await?;
    Ok(Json(library.update(&reader, &named(&tile)?).await?))
}

async fn renew(State(library): On, caller: Caller, Path(tile): Path<String>, Query(asked): Query<Asked>, sent: Body<Yes>) -> Answer<(StatusCode, Json<OnItsWay>)> {
    only_a_person(&caller, UPDATES)?;
    let tile = named(&tile)?;
    let yes = sent.json(A_YES).await?;
    let reader = asked.reader(&library, &caller).await?;
    Ok((StatusCode::ACCEPTED, Json(library.renew(&caller, &reader, &tile, yes).await?)))
}

async fn lay_out(State(library): On, caller: Caller, Path(tile): Path<String>, Query(asked): Query<Asked>, sent: Body<ToMerge>) -> Answer<Json<Done>> {
    only_a_person(&caller, UPDATES)?;
    let tile = named(&tile)?;
    let shown = sent.json(A_YES).await?;
    let reader = asked.reader(&library, &caller).await?;
    library.lay_out(&reader, &tile, &shown).await?;
    Ok(Json(Done::IT_IS))
}

/// What a builder offers its person instead of building something.
#[derive(Deserialize)]
struct Cards {
    offers: Vec<OfferCard>,
}

async fn offer_cards(State(library): On, caller: Caller, Path(run): Path<String>, sent: Sent) -> Answer<Json<Value>> {
    if !matches!(&caller.by, By::Run(run) if run.kind == RunKind::Builder) {
        return Err(Refusal::forbidden("token_not_allowed", "offer cards come from a builder run, with its run token"));
    }
    let Cards { mut offers } = sent.json(CARDS).await?;
    if !(1..=CARDS_MOST).contains(&offers.len()) {
        return Err(Refusal::invalid("invalid_body", format!("offers: offer 1 to {CARDS_MOST} entries")));
    }
    let shelf = library.stock.shelf().await?;
    let mut seen = BTreeSet::new();
    for OfferCard { entry, sentence } in &mut offers {
        if !entry.parse().is_ok_and(|id| shelf.get(&id).is_some()) {
            return Err(Refusal::missing("unknown_entry", format!("there is no entry \"{}\" in the library", first_units(entry, 60))));
        }
        if !seen.insert(entry.clone()) {
            return Err(Refusal::invalid("invalid_body", format!("offers: {entry} is offered twice")));
        }
        *sentence = one_line(sentence);
        if sentence.is_empty() {
            return Err(Refusal::invalid("invalid_body", "offers: each offer needs one sentence on how well it fits"));
        }
    }
    library.chat.offers(&caller, &run, offers.clone()).await?;
    Ok(Json(json!({ "ok": true, "offers": offers })))
}

/// The page shows it as text. All of it stands in one line, and it is cut where it is too long.
fn one_line(sentence: &str) -> String {
    let words: Vec<_> = sentence.split(|c: char| c.is_control() || is_space(c)).filter(|word| !word.is_empty()).collect();
    first_units(&words.join(" "), SENTENCE).to_owned()
}

async fn copies(State(library): On, caller: Caller) -> Answer<Json<Value>> {
    let copies = library.copies(&caller.account).await?;
    Ok(Json(json!({ "offers": copies.into_iter().map(|(tile, hash)| json!({ "widget": tile, "hash": hash })).collect::<Vec<_>>() })))
}

/// A copy as a workspace brings it.
#[derive(Deserialize)]
struct Brought {
    commit: String,
    files: Vec<File>,
    /// What it left out of the copy, and why.
    #[serde(default)]
    problems: Value,
    hash: Sha256,
}

async fn keep(State(library): On, caller: Caller, Path(tile): Path<String>, sent: Sent) -> Answer<Json<Done>> {
    let tile = named(&tile)?;
    let Brought { commit, files, problems, hash } = sent.json(COPY).await?;
    if !(4..=64).contains(&commit.len()) || !commit.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')) {
        return Err(Refusal::invalid("invalid_body", "commit: commit is a commit sha"));
    }
    few(&files)?;
    let too_large = |why: String| Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, "too_large", why);
    let mut seen = BTreeSet::new();
    for File { path, content } in &files {
        if !taken::is_entry_file(path) || !seen.insert(path) {
            let allowed = "index.html, widget.json, example.json, refresh.*, connect.*, job.* and playbook.md, each once";
            return Err(Refusal::invalid("invalid_path", format!("\"{}\" may not be in an offer: allowed are {allowed}", first_units(path, 80))));
        }
        if content.len() > FILE_MAX_BYTES {
            return Err(too_large(format!("{path} is larger than 256 KB")));
        }
    }
    if files.iter().map(|file| file.content.len()).sum::<usize>() > MAX_BYTES {
        return Err(too_large("the files of an offer are at most 512 KB together".into()));
    }
    let copy = Prepared { commit, files, left: Left::read(&problems), hash: hash.to_string(), at: library.kit.clock.now().to_string() };
    library.keep(&caller, tile, Some(copy)).await?;
    Ok(Json(Done::IT_IS))
}

async fn drop_copy(State(library): On, caller: Caller, Path(tile): Path<String>) -> Answer<Json<Done>> {
    library.keep(&caller, named(&tile)?, None).await?;
    Ok(Json(Done::IT_IS))
}

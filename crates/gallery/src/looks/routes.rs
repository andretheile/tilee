//! The looks as the page asks for them. Reading them is for everybody with an account; taking and sharing them is a
//! person's own, on the page.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_check::gallery::{After, Worded, Words};
use tilee_kit::typed::{Body, Done, Written, get, post};
use tilee_kit::{Answer, Caller, Routes, Who};
use tilee_rules::Language;
use tilee_rules::names::TileName;
use tilee_rules::theme::OwnLook;

use super::{Entry, Looks, Mine, Of, OnBoard, Shares, Took, Wanted, unknown};
use crate::ids::Id;
use crate::library::{Reader, only_a_person};
use crate::proposals::{GivesLook, Proposed, Told};

/// A take with a board's theme, and what somebody writes for a look.
const SMALL: usize = 8 * 1024;

type On = State<Arc<Looks>>;

pub fn routes(looks: &Arc<Looks>) -> Routes {
    let on = || Arc::clone(looks);
    Routes::new()
        .at("/api/gallery/looks", Who::PERSON, get(list).post(share).with_state(on()))
        .at("/api/gallery/looks/{id}", Who::PERSON, tilee_kit::typed::delete(withdraw).with_state(on()))
        .at("/api/gallery/looks/{id}/take", Who::PERSON, post(take).with_state(on()))
        .at("/api/gallery/looks/{id}/proposal", Who::PERSON, post(propose).delete(take_back).with_state(on()))
}

/// What stands behind the `?` of a request.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "LooksAsked")]
struct Asked {
    /// The language to answer in; the person's own when none is named.
    lang: Option<String>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "GalleryLooksResponse")]
struct Listed<'a> {
    looks: Vec<Shown<'a>>,
}

/// A look that everybody on this server may take.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "GalleryLook")]
struct Shown<'a> {
    id: String,
    version: u32,
    title: &'a str,
    description: &'a str,
    /// What it is drawn from.
    look: &'a OwnLook,
    /// Who it is said to be from; empty when nobody is named.
    by: &'a str,
    /// The gallery that has it; none for a look that somebody shares here.
    gallery: Option<At<'a>>,
    /// The look that it was made from, if that was another one of the gallery.
    after: Option<&'a After>,
    /// How often somebody took it.
    taken: u32,
    /// The looks on the reader's board that were taken from it.
    on_board: Vec<ShownOnBoard>,
    /// For whoever shares it.
    mine: Option<ShownMine<'a>>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct At<'a> {
    id: &'a str,
    /// Where it is, unless it is the product's own.
    host: Option<&'a str>,
}

/// A look on the reader's board that was taken from the gallery.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "LookOnBoard")]
struct ShownOnBoard {
    name: TileName,
    version: u32,
    /// Whether the reader changed it since.
    changed: bool,
}

/// What whoever shares a look is told of it besides.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "SharedLook")]
struct ShownMine<'a> {
    /// The look of their board that it was made of.
    name: &'a TileName,
    en: &'a Words,
    de: Option<&'a Words>,
    shared_at: &'a str,
    /// Whether that look of their board is as it was then. False when it is gone.
    is_current: bool,
    /// An administrator took it down, and nobody else is shown it.
    is_removed: bool,
    /// What became of proposing it to the product's gallery. None where nothing can be proposed.
    proposed: Option<Proposed>,
}

async fn list(State(looks): On, caller: Caller, Query(asked): Query<Asked>) -> Answer<Written<Listed<'static>>> {
    // Any other language is as if none was named.
    let language: Option<Language> = asked.lang.as_deref().and_then(|code| code.parse().ok());
    let of = caller.clone();
    let Reader { language, account, .. } = looks.kit.look_at_all(move |everyone| Reader::of(everyone, &of, language)).await?;
    let all = looks.all(&account).await?;
    let (mut on_board, board) = looks.on_board(&account).await?;
    let mut proposed = match &looks.proposals {
        Some(proposals) => Some(proposals.of_account(&account).await?),
        None => None,
    };
    let shown = all.iter().map(|Entry { id, of, look, taken }| {
        let words = look.words.to(language);
        let (by, gallery, mine) = match of {
            Of::Gallery(id, host) => (look.credit.as_deref().unwrap_or_default(), Some(At { id: id.as_str(), host: host.as_deref() }), None),
            Of::Account(owner, Mine { owner: called, name, at, is_removed }) => {
                let mine = (*owner == account).then(|| ShownMine {
                    name,
                    en: &look.words.en,
                    de: look.words.de.as_ref(),
                    shared_at: at,
                    is_current: board.looks.get(name).is_some_and(|own| own.values() == look.own.values()),
                    is_removed: *is_removed,
                    proposed: proposed.as_mut().map(|all| all.remove(&id.to_string()).unwrap_or_default()),
                });
                (called.as_str(), None, mine)
            }
        };
        let on_board = on_board.remove(id).unwrap_or_default().into_iter();
        Shown {
            id: id.to_string(),
            version: look.version,
            title: &words.title,
            description: &words.description,
            look: &look.own,
            by,
            gallery,
            after: look.after.as_ref(),
            taken: *taken,
            on_board: on_board.map(|OnBoard { name, version, changed }| ShownOnBoard { name, version, changed }).collect(),
            mine,
        }
    });
    Ok(Written::json(Listed { looks: shown.collect() }))
}

/// A take, by the version of the look that the person was shown.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "TakeLookRequest")]
struct Take {
    version: u32,
    /// The look of their board that a newer version is to replace.
    replaces: Option<TileName>,
    /// Also when they changed that one.
    #[serde(default)]
    overwrite: bool,
    /// The board's theme from now on, if the board is to wear the look: the page's own, whatever it says for the look's name.
    theme: Option<Value>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "TakeLookResponse")]
struct Taken {
    /// What the look is called on the board.
    look: TileName,
    /// By this the page hears how it went.
    trigger: String,
    /// How it went, where the hub keeps the board.
    #[serde(skip_serializing_if = "Option::is_none")]
    outcome: Option<Value>,
}

async fn take(State(looks): On, caller: Caller, Path(id): Path<String>, sent: Body<Take>) -> Answer<(StatusCode, Json<Taken>)> {
    only_a_person(&caller, "taking a look is the person's, on the page")?;
    let Take { version, replaces, overwrite, theme } = sent.json(SMALL).await?;
    let Took { name, trigger, outcome } = looks.take(&caller, named(&id)?, Wanted { version, replaces, overwrite, theme }).await?;
    Ok((StatusCode::ACCEPTED, Json(Taken { look: name, trigger, outcome })))
}

/// What a person says yes to when they share a look of theirs with the others here.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "ShareLookRequest")]
struct Share {
    /// The look of their board, by its name there.
    look: TileName,
    /// Which version of the text the person said yes to.
    consent: String,
    en: Words,
    de: Option<Words>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ShareLookResponse")]
struct SharedAs {
    id: String,
}

async fn share(State(looks): On, caller: Caller, sent: Body<Share>) -> Answer<(StatusCode, Json<SharedAs>)> {
    only_a_person(&caller, "sharing a look is the person's, on the page: an agent never does it")?;
    let Share { look: name, consent, en, de } = sent.json(SMALL).await?;
    // What stands before and after the words is nothing that anybody meant.
    let tidy = |Words { title, description }: Words| Words { title: title.trim().to_owned(), description: description.trim().to_owned() };
    let words = Worded { en: tidy(en), de: de.map(tidy) };
    let id = looks.share(&caller, Shares { name, words, consent }).await?;
    Ok((StatusCode::CREATED, Json(SharedAs { id: id.to_string() })))
}

async fn withdraw(State(looks): On, caller: Caller, Path(id): Path<String>) -> Answer<Json<Done>> {
    only_a_person(&caller, "taking a shared look back is its owner's, on the page")?;
    looks.withdraw(&caller, named(&id)?).await?;
    Ok(Json(Done::IT_IS))
}

/// A proposal, as its person is told of it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "LookProposalMade")]
struct Made {
    proposal: Told,
}

async fn propose(State(looks): On, caller: Caller, Path(id): Path<String>, sent: Body<GivesLook>) -> Answer<(StatusCode, Json<Made>)> {
    only_a_person(&caller, "sharing a look with everyone is its owner's, on the page")?;
    let proposal = looks.propose(&caller, named(&id)?, sent.json(SMALL).await?).await?;
    Ok((StatusCode::CREATED, Json(Made { proposal })))
}

async fn take_back(State(looks): On, caller: Caller, Path(id): Path<String>) -> Answer<StatusCode> {
    only_a_person(&caller, "a proposal is its owner's, on the page")?;
    looks.take_back(&caller, named(&id)?).await?;
    Ok(StatusCode::NO_CONTENT)
}

fn named(id: &str) -> Answer<Id> {
    id.parse().map_err(|_| unknown())
}

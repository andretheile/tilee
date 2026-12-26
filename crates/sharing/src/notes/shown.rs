//! What others show a person of their notes, and what the person answers to that.
//!
//! In a run it is for the assistant in the chat of the board alone: what others wrote is data to every run, and only where
//! the person reads the answer is it read at all.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::response::Json;
use axum::routing::get;
use futures_util::future::try_join_all;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_channels::Notice;
use tilee_kit::typed::{self, Body, put};
use tilee_kit::{Answer, By, Caller, Refusal, Routes, Time, Who};
use tilee_storage::Named;

use super::kept::{self, Reply};
use super::sight::PageSeen;
use super::tell;
use crate::Sharing;
use crate::notices::{Entry, Facts};

const BODY: usize = 1024;

pub(super) fn routes(sharing: &Arc<Sharing>) -> Routes {
    let this = || Arc::clone(sharing);
    Routes::new().at("/api/shown-notes", Who::PERSON, typed::get(shown).with_state(this())).at("/api/shown-notes/{owner}", Who::PERSON, put(answer).with_state(this())).at(
        "/api/workspace/shown-notes",
        Who::WORKSPACE,
        get(for_run).with_state(this()),
    )
}

/// Somebody wants to show notes. It says how many pages, and nothing of what is on them.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ShownOffer")]
struct Offer {
    owner: Named,
    pages: usize,
    at: Time,
}

/// What somebody shows the person, who said that they want to look.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ShownByPerson")]
struct Seen {
    owner: Named,
    pages: Vec<PageSeen>,
}

#[derive(Default, Serialize, JsonSchema)]
#[schemars(rename = "NotesFromOthers")]
pub(crate) struct FromOthers {
    offers: Vec<Offer>,
    from: Vec<Seen>,
    /// From whom the person wants nothing.
    never: Vec<Named>,
}

impl FromOthers {
    /// What waits for the person to say whether they want to look, at most so much.
    pub fn notices(self, most: usize) -> impl Iterator<Item = Entry> {
        self.offers.into_iter().take(most).map(|Offer { owner, pages, at }| {
            let facts = Facts::ShownNotes { owner: &owner, pages };
            Notice::waiting(format!("shown:{}:{at}", owner.handle), &facts).at(at)
        })
    }
}

impl Sharing {
    pub(crate) async fn shown_to(&self, reader: &str) -> Answer<FromOthers> {
        let me = reader.to_owned();
        let askers = self.kit.look_at_all(move |everyone| kept::askers(everyone, &me)).await?;
        let shown = askers.into_iter().map(async |(owner, reply, at)| {
            let shown = if reply == Reply::Never { None } else { self.shown_by(&owner.id, reader).await? };
            Ok::<_, Refusal>((owner.named, reply, at, shown))
        });
        let mut all = FromOthers::default();
        for (owner, reply, at, shown) in try_join_all(shown).await? {
            match shown {
                None if reply == Reply::Never => all.never.push(owner),
                Some((_, sight)) if sight.is_empty() => (),
                Some((Reply::Yes, sight)) => all.from.push(Seen { owner, pages: sight.pages() }),
                Some((_, sight)) => all.offers.push(Offer { owner, pages: sight.page_count(), at }),
                None => (),
            }
        }
        Ok(all)
    }
}

async fn shown(State(this): State<Arc<Sharing>>, caller: Caller) -> Answer<Json<FromOthers>> {
    Ok(Json(this.shown_to(&caller.account).await?))
}

async fn for_run(State(this): State<Arc<Sharing>>, caller: Caller) -> Answer<Json<Value>> {
    let is_for_the_board = match &caller.by {
        By::Run(run) => {
            let (chat, run) = (this.chat.clone(), run.id.clone());
            this.kit.look(&caller.account, move |own| chat.is_for_the_board(own, &run)).await?
        }
        _ => false,
    };
    if !is_for_the_board {
        let why = "only the assistant in the chat of the board reads what others show of their notes; a tile's chat, a routine, the builder and a message that came through an app do not";
        return Err(Refusal::forbidden("board_chat_only", why));
    }
    Ok(Json(json!({ "from": this.shown_to(&caller.account).await?.from })))
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "ShownNotesAnswered")]
struct Says {
    answer: Word,
}

/// What a person says to being shown notes by somebody.
#[derive(Clone, Copy, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "ShownAnswer")]
enum Word {
    Look,
    /// Nothing of what they are shown now. The owner may ask again.
    Stop,
    /// Nothing any more.
    Never,
    /// The owner may ask again.
    Again,
}

/// Whoever is named, it is answered alike: with what the person is shown then. So it does not say whether there is such an
/// account.
async fn answer(State(this): State<Arc<Sharing>>, caller: Caller, Path(owner): Path<String>, sent: Body<Says>) -> Answer<Json<FromOthers>> {
    let Says { answer } = sent.json(BODY).await?;
    let (sharing, asks) = (Arc::clone(&this), caller.clone());
    let change = this.kit.change_all(move |everyone| {
        asks.still(everyone)?;
        let me = Arc::clone(&asks.account);
        let owner: Arc<str> = sharing.naming.read(everyone, &owner)?.id.into();
        let reply = match (kept::reply(everyone, &owner, &me)?, answer) {
            (Some(Reply::None), Word::Look) => Reply::Yes,
            (Some(Reply::None | Reply::Yes), Word::Stop) | (Some(Reply::Never), Word::Again) => Reply::None,
            (Some(Reply::None | Reply::Yes), Word::Never) => Reply::Never,
            _ => return Ok(None),
        };
        kept::answered(everyone, &owner, &me, reply)?;
        let (kit, of) = (Arc::clone(&sharing.kit), Arc::clone(&owner));
        sharing.tidy_notes(everyone, &owner, Vec::new(), move || tell(&kit, Some(&of), &[me.to_string()].into())).map(Some)
    });
    if let Some(tidied) = change.await? {
        tidied.done().await?;
    }
    Ok(Json(this.shown_to(&caller.account).await?))
}

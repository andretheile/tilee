//! The plain chat: what a person asks one of the server's own models, without an agent, a workspace or anything of their board. It has
//! a page of its own (`/chat`).
//!
//! The conversations are the person's alone. Nobody else is given them, also not who manages a page account with them, and a
//! link to one leads only the person themselves there. What the hub keeps of them is in the person's own file ([`store`]).
//! The board knows of the chat, and the chat nothing of the board: the model gets what was said in the conversation, the day
//! and the person's language, and has no tools.

mod answers;
mod archived;
mod assistant;
mod store;
mod underway;

use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_kit::limits::Rate;
use tilee_kit::live::{Event, Stream, Topic};
use tilee_kit::typed::{Body, Nothing, get, post};
use tilee_kit::{Answer, Caller, Deleting, Everyone, Kit, Own, Refusal, Routes, Suspended, Who};
use tilee_model::{Models, OfferChanged, Offers};
use tilee_rules::text;

pub use archived::archive;

use answers::{Is, first_words};
use store::{Line, Listed, Role};
use underway::{SoFar, Underway};

/// As much as one message says.
const TEXT: usize = 32_000;
const SENT: usize = 256 * 1024;
/// The same of a request that has little to say, such as a name.
const LITTLE: usize = 4 * 1024;
/// How long a title is, in characters.
const TITLE: usize = 80;
/// How often a person asks something, a minute.
const ASKS: usize = 20;
/// How many of a person's pages hear what happens.
const STREAMS: usize = 10;

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Talks(Arc<Inner>);

struct Inner {
    kit: Arc<Kit>,
    models: Models,
    underway: Arc<Underway>,
    asked: Rate<Arc<str>>,
    greets: Greets,
    is_of_board: assistant::IsOfBoard,
}

/// What a page is told as soon as it hears anything.
type Greets = Box<dyn Fn(Stream) -> Stream + Send + Sync>;

impl Talks {
    /// `is_of_board` says which runs are of the assistant in the chat of the board. No other reads a conversation.
    #[must_use]
    pub fn new(kit: &Arc<Kit>, models: Models, greets: Greets, is_of_board: assistant::IsOfBoard) -> Self {
        let asked = Rate::new(ASKS, Duration::from_secs(60)).forgetting();
        let this = Self(Arc::new(Inner { kit: Arc::clone(kit), models, underway: Arc::default(), asked, greets, is_of_board }));
        let (deleting, suspended, live) = (Arc::clone(&this.0.underway), Arc::clone(&this.0.underway), kit.live.clone());
        kit.on(move |Deleting { account }: &Deleting| deleting.forget(account));
        kit.on(move |Suspended { account }: &Suspended| suspended.forget(account));
        kit.on(move |OfferChanged { accounts }: &OfferChanged| {
            for account in accounts {
                live.tell(&Topic::Talks(Arc::clone(account)), &Event::changed("talks"));
            }
        });
        this
    }

    #[must_use]
    pub fn routes(&self) -> Routes {
        let on = || self.clone();
        Routes::new()
            .at("/api/talks", Who::PERSON, get(list).with_state(on()))
            .at("/api/talks/events", Who::PERSON, axum::routing::get(events).with_state(on()))
            .at("/api/talks/{talk}", Who::PERSON, get(open).patch(rename).delete(remove).with_state(on()))
            .at("/api/talks/{talk}/lines", Who::PERSON, post(say).with_state(on()))
            .at("/api/talks/{talk}/again", Who::PERSON, post(again).with_state(on()))
            .at("/api/talks/{talk}/stop", Who::PERSON, post(stop).with_state(on()))
            .and(assistant::routes(self))
    }
}

/// Whose conversations somebody has: their own, also while they act for a page account.
fn whose(caller: &Caller) -> Arc<str> {
    Arc::clone(caller.person().unwrap_or(&caller.account))
}

/// Whether a conversation or a line may have this name. The page makes them, so a question that is sent twice is asked once.
fn is_name(name: &str) -> bool {
    (8..=40).contains(&name.len()) && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

/// The conversation that a path names.
fn named(talk: String) -> Answer<Arc<str>> {
    if is_name(&talk) { Ok(talk.into()) } else { Err(store::unknown()) }
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "Talks")]
struct All {
    /// Whom they can talk with. Whoever has none still reads what was said.
    server_ai: Offers,
    talks: Vec<Listed>,
}

async fn list(State(on): State<Talks>, caller: Caller) -> Answer<Json<All>> {
    let person = whose(&caller);
    let (models, of) = (on.0.models.clone(), Arc::clone(&person));
    let server_ai = on.0.kit.look_at_all(move |everyone| models.offers(everyone, &of)).await?;
    Ok(Json(All { server_ai, talks: on.0.kit.look(&person, store::talks).await? }))
}

/// What happens in the person's conversations, on whichever device. A page of them hears nothing of the board.
async fn events(State(on): State<Talks>, caller: Caller) -> Stream {
    let person = whose(&caller);
    let stream = on.0.kit.live.open().of(&caller).at_most(STREAMS, &format!("talks {person}")).hearing(Topic::Talks(person));
    (on.0.greets)(stream)
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "TalkOpen")]
struct Opened {
    lines: Vec<Line>,
    /// The answer that is being written.
    #[serde(skip_serializing_if = "Option::is_none")]
    writes: Option<SoFar>,
}

async fn open(State(on): State<Talks>, caller: Caller, Path(talk): Path<String>) -> Answer<Json<Opened>> {
    let talk = named(talk)?;
    let person = whose(&caller);
    // Before the lines: an answer that is done meanwhile is among those.
    let writes = on.0.underway.of(&person, &talk);
    let lines = on.0.kit.look(&person, move |own| store::lines(own, &talk)).await?;
    let is_answered = lines.last().is_none_or(|line| line.role == Role::Answer);
    Ok(Json(Opened { lines, writes: writes.filter(|_| !is_answered) }))
}

#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "TalkSaid")]
struct Said {
    id: String,
    text: String,
    #[serde(flatten)]
    how: How,
}

/// How a question is to be answered.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "TalkHow")]
pub(crate) struct How {
    /// Which of the server's models answers, by its name. The conversation goes on with that. Without it, the one answers that
    /// it has, and in a new one the first that its person may use.
    #[serde(default)]
    model: Option<String>,
    /// The model is to think before it answers, which takes longer.
    #[serde(default)]
    thinks: bool,
}

/// Something is asked, in this conversation or a new one. The answer comes by `/api/talks/events`.
async fn say(State(on): State<Talks>, caller: Caller, Path(talk): Path<String>, sent: Body<Said>) -> Answer<Json<Nothing>> {
    let talk = named(talk)?;
    let Said { id, text, how } = sent.json(SENT).await?;
    let text = text.trim().to_owned();
    if !is_name(&id) || text.is_empty() || text.chars().count() > TEXT {
        return Err(Refusal::invalid("invalid_body", format!("say something, with {TEXT} characters at most, and an id of 8 to 40 letters, digits, - and _")));
    }
    let (person, now) = (whose(&caller), on.0.kit.clock.now());
    let line = Line { id, role: Role::Person, text, at: now, ended: None };
    let this = on.clone();
    on.asks(&caller, move |own, offers| {
        if store::has(own, &talk, &line.id)? {
            return Ok(());
        }
        let model = how.model(own, &talk, offers)?;
        let place = this.0.underway.place(&person, &talk).ok_or_else(underway)?;
        store::ask(own, &talk, &line, &first_words(&line.text))?;
        store::goes_on_with(own, &talk, &model)?;
        own.after(move || {
            this.tells(&person, &talk, Is::Line(&line));
            this.tells_list(&person);
            this.answers(place, model, how.thinks);
        });
        Ok(())
    })
    .await
}

/// The last question gets another answer, in place of the one that it has.
async fn again(State(on): State<Talks>, caller: Caller, Path(talk): Path<String>, sent: Body<How>) -> Answer<Json<Nothing>> {
    let talk = named(talk)?;
    let how = sent.json(LITTLE).await?;
    let (this, person) = (on.clone(), whose(&caller));
    on.asks(&caller, move |own, offers| {
        let model = how.model(own, &talk, offers)?;
        let place = this.0.underway.place(&person, &talk).ok_or_else(underway)?;
        store::take_back(own, &talk)?;
        if store::goes_on_with(own, &talk, &model)? {
            let (this, person) = (this.clone(), Arc::clone(&person));
            own.after(move || this.tells_list(&person));
        }
        own.after(move || this.answers(place, model, how.thinks));
        Ok(())
    })
    .await
}

impl How {
    /// The name of the model that answers in this conversation.
    fn model(&self, own: &Own<'_>, talk: &str, offers: &Offers) -> Answer<String> {
        let model = self.model.clone().map_or_else(|| store::model(own, talk), |model| Ok(Some(model)))?;
        Ok(offers.wanted(model.as_deref())?.model.to_string())
    }
}

impl Talks {
    /// Asks something of the models that the caller may use.
    async fn asks(&self, caller: &Caller, work: impl FnOnce(&Own<'_>, &Offers) -> Answer<()> + Send + 'static) -> Answer<Json<Nothing>> {
        let (person, kit) = (whose(caller), &self.0.kit);
        self.0.asked.take(Arc::clone(&person), kit.clock.now()).map_err(|wait| Refusal::too_many(wait, "you asked a lot within a minute; wait a moment"))?;
        let (models, asks, of) = (self.0.models.clone(), caller.clone(), Arc::clone(&person));
        let may = move |everyone: &Everyone<'_>| {
            asks.still(everyone)?;
            models.offers(everyone, &of)
        };
        kit.change_if(&person, may, |own, offers| work(own, &offers)).await?;
        Ok(Json(Nothing {}))
    }

    /// Changes something of the caller's conversations.
    async fn change(&self, caller: &Caller, work: impl FnOnce(&Own<'_>) -> Answer<()> + Send + 'static) -> Answer<Json<Nothing>> {
        let asks = caller.clone();
        self.0.kit.change_if(&whose(caller), move |everyone| asks.still(everyone), |own, ()| work(own)).await?;
        Ok(Json(Nothing {}))
    }
}

/// The answer ends as far as it is.
async fn stop(State(on): State<Talks>, caller: Caller, Path(talk): Path<String>) -> Answer<Json<Nothing>> {
    on.0.underway.stop(&whose(&caller), &named(talk)?);
    Ok(Json(Nothing {}))
}

#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "TalkRenamed")]
struct Renamed {
    title: String,
}

async fn rename(State(on): State<Talks>, caller: Caller, Path(talk): Path<String>, sent: Body<Renamed>) -> Answer<Json<Nothing>> {
    let talk = named(talk)?;
    let title = text::line(&sent.json(LITTLE).await?.title, TITLE);
    if title.is_empty() {
        return Err(Refusal::invalid("invalid_body", "a conversation needs a title"));
    }
    let (this, person) = (on.clone(), whose(&caller));
    let change = on.change(&caller, move |own| {
        if !store::rename(own, &talk, &title, None)? {
            return Err(store::unknown());
        }
        own.after(move || this.tells_list(&person));
        Ok(())
    });
    change.await
}

/// Deletes a conversation for good, with an answer that is being written.
async fn remove(State(on): State<Talks>, caller: Caller, Path(talk): Path<String>) -> Answer<Json<Nothing>> {
    let talk = named(talk)?;
    let (this, person) = (on.clone(), whose(&caller));
    let change = on.change(&caller, move |own| {
        if !store::delete(own, &talk)? {
            return Err(store::unknown());
        }
        own.after(move || {
            this.0.underway.stop(&person, &talk);
            this.tells_list(&person);
        });
        Ok(())
    });
    change.await
}

fn underway() -> Refusal {
    Refusal::conflict("talk_underway", "an answer is being written in this conversation; wait for it, or stop it first")
}

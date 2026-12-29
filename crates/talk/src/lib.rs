//! The plain chat: what a person asks the server's own model, without an agent, a workspace or anything of their board. It has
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

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_kit::limits::Rate;
use tilee_kit::live::{Event, Stream, Topic};
use tilee_kit::typed::{Body, Nothing, get, post};
use tilee_kit::{Answer, Caller, Deleting, Everyone, Kit, Refusal, Routes, Suspended, Who};
use tilee_model::{ComputerChanged, Model};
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
    model: Model,
    underway: Arc<Underway>,
    asked: Rate<Arc<str>>,
    greets: Greets,
    is_of_board: OnceLock<assistant::IsOfBoard>,
}

/// What a page is told as soon as it hears anything.
type Greets = Box<dyn Fn(Stream) -> Stream + Send + Sync>;

impl Talks {
    #[must_use]
    pub fn new(kit: &Arc<Kit>, model: Model, greets: Greets) -> Self {
        let asked = Rate::new(ASKS, Duration::from_secs(60)).forgetting();
        let this = Self(Arc::new(Inner { kit: Arc::clone(kit), model, underway: Arc::default(), asked, greets, is_of_board: OnceLock::new() }));
        let (deleting, suspended, live) = (Arc::clone(&this.0.underway), Arc::clone(&this.0.underway), kit.live.clone());
        kit.on(move |Deleting { account }: &Deleting| deleting.forget(account));
        kit.on(move |Suspended { account }: &Suspended| suspended.forget(account));
        kit.on(move |_: &ComputerChanged| live.tell_all_talks(&Event::changed("talks")));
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
#[schemars(rename = "Talks")]
struct All {
    /// What the server's model is called, for whoever may ask it.
    model: Option<String>,
    /// The computer that has it is not there at the moment.
    away: bool,
    /// That computer still gets it for the first time, so it has never answered yet.
    comes: bool,
    talks: Vec<Listed>,
}

async fn list(State(on): State<Talks>, caller: Caller) -> Answer<Json<All>> {
    let person = whose(&caller);
    let of = Arc::clone(&person);
    let may = on.0.kit.look_at_all(move |everyone| Ok(everyone.may_use_model(&of)?)).await?;
    let talks = on.0.kit.look(&person, store::talks).await?;
    let model = if may { on.0.model.name() } else { None };
    let away = model.is_some() && on.0.model.computer().and_then(tilee_model::Computer::shown).is_some_and(|computer| !computer.there);
    let comes = model.is_some() && on.0.model.is_coming();
    Ok(Json(All { away, comes, model: model.map(|name| name.to_string()), talks }))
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
    /// The model is to think before it answers, which takes longer.
    #[serde(default)]
    thinks: bool,
}

/// Something is asked, in this conversation or a new one. The answer comes by `/api/talks/events`.
async fn say(State(on): State<Talks>, caller: Caller, Path(talk): Path<String>, sent: Body<Said>) -> Answer<Json<Nothing>> {
    let talk = named(talk)?;
    let Said { id, text, thinks } = sent.json(SENT).await?;
    let text = text.trim().to_owned();
    if !is_name(&id) || text.is_empty() || text.chars().count() > TEXT {
        return Err(Refusal::invalid("invalid_body", format!("say something, with {TEXT} characters at most, and an id of 8 to 40 letters, digits, - and _")));
    }
    let (person, now) = (whose(&caller), on.0.kit.clock.now());
    let line = Line { id, role: Role::Person, text, at: now, ended: None };
    let this = on.clone();
    on.asks(&caller, move |own| {
        if store::has(own, &talk, &line.id)? {
            return Ok(());
        }
        let place = this.0.underway.place(&person, &talk).ok_or_else(underway)?;
        store::ask(own, &talk, &line, &first_words(&line.text))?;
        own.after(move || {
            this.tells(&person, &talk, Is::Line(&line));
            this.tells_list(&person);
            this.answers(place, thinks);
        });
        Ok(())
    })
    .await
}

#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "TalkAgain")]
struct Again {
    #[serde(default)]
    thinks: bool,
}

/// The last question gets another answer, in place of the one that it has.
async fn again(State(on): State<Talks>, caller: Caller, Path(talk): Path<String>, sent: Body<Again>) -> Answer<Json<Nothing>> {
    let talk = named(talk)?;
    let Again { thinks } = sent.json(LITTLE).await?;
    let (this, person) = (on.clone(), whose(&caller));
    on.asks(&caller, move |own| {
        let place = this.0.underway.place(&person, &talk).ok_or_else(underway)?;
        store::take_back(own, &talk)?;
        own.after(move || this.answers(place, thinks));
        Ok(())
    })
    .await
}

impl Talks {
    /// Asks something of the model for whoever may do that.
    async fn asks(&self, caller: &Caller, work: impl FnOnce(&tilee_kit::Own<'_>) -> Answer<()> + Send + 'static) -> Answer<Json<Nothing>> {
        let (person, kit) = (whose(caller), &self.0.kit);
        if self.0.model.name().is_none() {
            return Err(Refusal::conflict("no_model", "this server has no AI of its own"));
        }
        self.0.asked.take(Arc::clone(&person), kit.clock.now()).map_err(|wait| Refusal::too_many(wait, "you asked a lot within a minute; wait a moment"))?;
        let (asks, of) = (caller.clone(), Arc::clone(&person));
        let may = move |everyone: &Everyone<'_>| {
            asks.still(everyone)?;
            if everyone.may_use_model(&of)? { Ok(()) } else { Err(Refusal::forbidden("model_not_yours", "whoever runs this server does not let this account use its AI")) }
        };
        kit.change_if(&person, may, |own, ()| work(own)).await?;
        Ok(Json(Nothing {}))
    }

    /// Changes something of the caller's conversations.
    async fn change(&self, caller: &Caller, work: impl FnOnce(&tilee_kit::Own<'_>) -> Answer<()> + Send + 'static) -> Answer<Json<Nothing>> {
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

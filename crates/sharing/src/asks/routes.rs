//! `/api/asks`: questions as the page asks for them, sends and answers them, and as a run reads and prepares them.
//!
//! What sends, answers or ends anything is for a person who is signed in. A run of the assistant or of a routine reads what
//! its person sees, and prepares a question, which sends nothing. That a question was sent by a press is for the page to see
//! to: the hub knows only who is signed in.
//!
//! Whoever a question does not concern gets the same 404 as for one that is not there.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::{Json, routing};
use schemars::JsonSchema;
use serde::de::{Deserializer, Error};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_boards::TileId;
use tilee_kit::typed::{self, Body, Done, delete, get, put};
use tilee_kit::{Answer, By, Caller, Refusal, Routes, Sent, Time, Who};
use tilee_rules::clock::moment;
use tilee_rules::json::{OrNull, said};
use tilee_rules::names::TileName;
use tilee_rules::text::units;

use super::about::{About, Askable};
use super::asking::Draft;
use super::prepared::{Prepared, Wish};
use super::settling::too_fast;
use super::shown::{Ask, Stopped};
use super::{Not, Presser, kept};
use crate::Sharing;

const BODY: usize = 16 * 1024;
/// The code with which a body of another form is refused.
const WRONG: &str = "invalid_ask";
/// No text in a request is longer, whatever it is.
const LONGEST: usize = 2000;

pub(crate) fn routes(sharing: &Arc<Sharing>) -> Routes {
    let this = || Arc::clone(sharing);
    Routes::new()
        .at("/api/asks", Who::PERSON, get(all).post(ask).with_state(this()))
        .at("/api/asks/{ask}", Who::PERSON, delete(remove).with_state(this()))
        .at("/api/asks/{owner}/{tile}/people", Who::PERSON, get(whom).with_state(this()))
        .at("/api/asks/prepared/{ask}/send", Who::PERSON, typed::post(send_prepared).with_state(this()))
        .at("/api/asks/prepared/{ask}", Who::PERSON, delete(drop_prepared).with_state(this()))
        .at("/api/asks/{ask}/answer", Who::PERSON, put(answer).with_state(this()))
        .at("/api/asks/{ask}/again", Who::PERSON, typed::post(again).with_state(this()))
        .at("/api/asks/{ask}/close", Who::PERSON, typed::post(close).with_state(this()))
        .at("/api/asks/{ask}/stop", Who::PERSON, typed::post(stop).with_state(this()))
        .at("/api/me/ask-stops", Who::PERSON, get(stops).with_state(this()))
        .at("/api/me/ask-stops/{stop}", Who::PERSON, delete(unstop).with_state(this()))
        .at("/api/workspace/asks", Who::WORKSPACE, routing::get(all_for_run).with_state(this()))
        .at("/api/workspace/asks/people/{tile}", Who::WORKSPACE, routing::get(whom_for_run).with_state(this()))
        .at("/api/workspace/asks/people/{owner}/{tile}", Who::WORKSPACE, routing::get(whom_of_others_for_run).with_state(this()))
        .at("/api/workspace/runs/{run}/asks", Who::WORKSPACE, routing::post(prepare).with_state(this()))
}

/// Reads a text of a request.
fn short<'de, D: Deserializer<'de>>(from: D) -> Result<String, D::Error> {
    let text = String::deserialize(from)?;
    if units(&text) > LONGEST { Err(D::Error::custom("a text is too long")) } else { Ok(text) }
}

/// The questions that a person asked, is asked, or that others ask about their tiles; and those prepared for them.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "Asks")]
struct All {
    asks: Vec<Ask>,
    prepared: Vec<Prepared>,
}

async fn all(State(this): State<Arc<Sharing>>, caller: Caller) -> Answer<Json<All>> {
    Ok(Json(All { asks: this.questions(&caller.account).await?, prepared: this.all_prepared(&caller.account).await? }))
}

/// Whom somebody may ask about a tile.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "AskablePeople")]
struct Whom {
    people: Vec<Askable>,
    /// The tile knows its people, so that a change may enter its own id of one.
    knows: bool,
}

async fn whom(State(this): State<Arc<Sharing>>, caller: Caller, Path((owner, tile)): Path<(String, String)>) -> Answer<Json<Whom>> {
    this.whom(&caller, &owner, &tile).await.map(Json)
}

impl Sharing {
    async fn whom(self: &Arc<Self>, caller: &Caller, owner: &str, tile: &str) -> Answer<Whom> {
        let tile = TileName::try_from(tile).map_err(|_| Not::Found)?;
        let owner = self.account_called(owner).await?.ok_or(Not::Found)?;
        let (board, asker) = (self.published(&owner).await?, Arc::clone(&caller.account));
        let whom = self.kit.look_at_all(move |everyone| {
            let about = About { everyone, owner: &owner, board: &board, tile: &tile };
            if !about.may_ask(&asker)? {
                return Err(Not::Found.into());
            }
            Ok(Whom { people: about.askable_by(&asker)?.into_iter().map(|(_, one)| one).collect(), knows: about.people()?.is_some() })
        });
        whom.await
    }

    /// The question as whoever did something with it sees it after that.
    async fn question_told(self: &Arc<Self>, caller: &Caller, question: &str) -> Answer<Json<Ask>> {
        Ok(Json(self.question(&caller.account, question).await?.ok_or(Not::Found)?))
    }
}

/// A new question, as the person wrote it.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "AskRequest")]
struct Asks {
    /// By their handle.
    #[serde(deserialize_with = "short")]
    owner: String,
    #[serde(deserialize_with = "short")]
    widget: String,
    #[serde(deserialize_with = "short")]
    text: String,
    /// The first is the yes.
    answers: Vec<String>,
    /// How many yes settle it, or 0 for everybody.
    need: f64,
    /// It is to be said that there is none.
    #[serde(deserialize_with = "said")]
    #[schemars(with = "OrNull<String>")]
    until: Option<String>,
    /// The ids of those whom it is to go to.
    people: Vec<String>,
    /// One small change of the tile's contents, which the first yes makes.
    change: Option<Value>,
    /// The prepared one in whose place this comes, with the change that it carries.
    prepared: Option<String>,
}

async fn ask(State(this): State<Arc<Sharing>>, caller: Caller, sent: Body<Asks>) -> Answer<(StatusCode, Json<Ask>)> {
    let Asks { owner, widget, text, answers, need, until, people, change, prepared } = sent.refused_as(WRONG).json(BODY).await?;
    let name = TileName::try_from(widget).map_err(|_| Not::Found)?;
    too_fast(&this, &caller.account)?;
    let owner = this.account_called(&owner).await?.ok_or(Not::Found)?;
    // What nobody can read as a time is over long ago.
    let until = until.map(|until| Time(moment(&until).unwrap_or(0)));
    let draft = Draft { text, answers, need, until, change };
    let question = this.send(&(&caller).into(), TileId { owner: owner.into(), name }, draft, people, prepared).await??;
    Ok((StatusCode::CREATED, this.question_told(&caller, &question).await?))
}

/// Those to whom the person saw that it would go.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "PreparedSends")]
struct Sends {
    people: Vec<String>,
}

async fn send_prepared(State(this): State<Arc<Sharing>>, caller: Caller, Path(ask): Path<String>, sent: Body<Sends>) -> Answer<(StatusCode, Json<Ask>)> {
    let Sends { people } = sent.refused_as(WRONG).json(BODY).await?;
    too_fast(&this, &caller.account)?;
    let question = this.send_prepared(&(&caller).into(), &ask, Some(people)).await??;
    Ok((StatusCode::CREATED, this.question_told(&caller, &question).await?))
}

async fn drop_prepared(State(this): State<Arc<Sharing>>, caller: Caller, Path(ask): Path<String>) -> Answer<Json<Done>> {
    this.drop_prepared(&(&caller).into(), &ask).await??;
    Ok(Json(Done::IT_IS))
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "GivesAnswer")]
struct Gives {
    /// The number of the answer, from 0.
    answer: i64,
}

async fn answer(State(this): State<Arc<Sharing>>, caller: Caller, Path(ask): Path<String>, sent: Body<Gives>) -> Answer<Json<Ask>> {
    let Gives { answer } = sent.refused_as(WRONG).json(BODY).await?;
    too_fast(&this, &caller.account)?;
    this.answer(&(&caller).into(), &ask, answer).await??;
    this.question_told(&caller, &ask).await
}

async fn again(State(this): State<Arc<Sharing>>, caller: Caller, Path(ask): Path<String>) -> Answer<Json<Ask>> {
    too_fast(&this, &caller.account)?;
    this.ask_again(&(&caller).into(), &ask).await??;
    this.question_told(&caller, &ask).await
}

async fn close(State(this): State<Arc<Sharing>>, caller: Caller, Path(ask): Path<String>) -> Answer<Json<Ask>> {
    this.close(&(&caller).into(), &ask, false).await??;
    this.question_told(&caller, &ask).await
}

async fn remove(State(this): State<Arc<Sharing>>, caller: Caller, Path(ask): Path<String>) -> Answer<Json<Done>> {
    this.close(&(&caller).into(), &ask, true).await??;
    Ok(Json(Done::IT_IS))
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "StopsAsks")]
struct Stops {
    from: From,
}

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum From {
    Tile,
    /// Whoever asked.
    Person,
}

async fn stop(State(this): State<Arc<Sharing>>, caller: Caller, Path(ask): Path<String>, sent: Body<Stops>) -> Answer<Json<Done>> {
    let Stops { from } = sent.refused_as(WRONG).json(BODY).await?;
    this.stop(&(&caller).into(), &ask, matches!(from, From::Person)).await??;
    Ok(Json(Done::IT_IS))
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "AskStops")]
struct AllStops {
    stops: Vec<Stopped>,
}

async fn stops(State(this): State<Arc<Sharing>>, caller: Caller) -> Answer<Json<AllStops>> {
    Ok(Json(AllStops { stops: this.stops(&caller.account).await? }))
}

async fn unstop(State(this): State<Arc<Sharing>>, caller: Caller, Path(stop): Path<String>) -> Answer<Json<AllStops>> {
    let person = Presser::from(&caller);
    let ended = this.kit.change_all(move |everyone| {
        person.by.still(everyone)?;
        kept::unstop(everyone, &person.person, &stop)
    });
    if !ended.await? {
        return Err(Not::Found.into());
    }
    stops(State(this), caller).await
}

// --- for a run

/// The run that asks: one of the assistant or of a routine, as no other gets here.
fn run_of(caller: &Caller) -> Answer<&str> {
    match &caller.by {
        By::Run(run) => Ok(&run.id),
        _ => Err(Refusal::forbidden("run_token_required", "bin/board ask is for an assistant's run, with its run token")),
    }
}

async fn all_for_run(this: State<Arc<Sharing>>, caller: Caller) -> Answer<Json<All>> {
    run_of(&caller)?;
    all(this, caller).await
}

/// Whom its person may ask about a tile of their own.
async fn whom_for_run(State(this): State<Arc<Sharing>>, caller: Caller, Path(tile): Path<String>) -> Answer<Json<Whom>> {
    run_of(&caller)?;
    let account = Arc::clone(&caller.account);
    let handle = this.kit.look_at_all(move |everyone| crate::handle_of(everyone, &account)).await?;
    this.whom(&caller, &handle, &tile).await.map(Json)
}

async fn whom_of_others_for_run(this: State<Arc<Sharing>>, caller: Caller, tile: Path<(String, String)>) -> Answer<Json<Whom>> {
    run_of(&caller)?;
    whom(this, caller, tile).await
}

async fn prepare(State(this): State<Arc<Sharing>>, caller: Caller, Path(run): Path<String>, sent: Sent) -> Answer<(StatusCode, Json<Prepared>)> {
    if run_of(&caller)? != run {
        return Err(Refusal::missing("unknown_run", "there is no such run"));
    }
    let wish: Wish = sent.refused_as(WRONG).json(BODY).await?;
    Ok((StatusCode::CREATED, Json(this.prepare(&caller, wish).await??)))
}

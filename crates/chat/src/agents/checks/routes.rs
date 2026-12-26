//! What is asked about checks: by the page, by the runner, and by whoever comes to the address that a check was given.

use axum::extract::{Path, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Json, Response};
use axum::routing::{get, post};
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Value, json};
use tilee_kit::typed;
use tilee_kit::{Answer, Caller, Refusal, Routes, Sent, Who};

use super::Has;
use super::found::Found;
use super::reported::Reported;
use crate::Chat;
use crate::agents::routes::known;

pub(crate) fn of(chat: &Chat) -> Routes {
    Routes::new()
        .at("/api/agents/{agent}/check", Who::PERSON, typed::post(begin).get(found).with_state(chat.clone()))
        .at("/api/workspace/checks/{check}", Who::WORKSPACE, post(report).with_state(chat.clone()))
        .at("/api/workspace/checks/{check}/probe", Who::WORKSPACE, get(seen).with_state(chat.clone()))
        .at("/api/probe/{secret}", Who::STRANGERS, get(address).with_state(chat.clone()))
        .at("/api/probe/{secret}/away", Who::STRANGERS, get(away).with_state(chat.clone()))
}

/// The id of what began.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "CheckBegun")]
struct Begun {
    check: String,
}

async fn begin(State(chat): State<Chat>, caller: Caller, Path(agent): Path<String>) -> Answer<(StatusCode, Json<Begun>)> {
    let check = chat.checks(&caller, known(&agent)?).await?;
    Ok((StatusCode::ACCEPTED, Json(Begun { check })))
}

/// What the last check found, with its steps.
async fn found(State(chat): State<Chat>, caller: Caller, Path(agent): Path<String>) -> Answer<Json<Found>> {
    let agent = known(&agent)?;
    let found = chat.kit.look(&caller.account, move |own| Ok(own.get::<Found>(agent.as_str())?)).await?;
    found.map(Json).ok_or_else(|| Refusal::missing("no_check", format!("{} has not been checked yet", agent.label())))
}

async fn report(State(chat): State<Chat>, caller: Caller, Path(check): Path<String>, sent: Sent) -> Answer<Json<Value>> {
    let reported: Reported = sent.json(64 * 1024).await?;
    let kit = chat.kit.clone();
    kit.change_as(&caller, move |own| chat.hears_of_check(own, &check, reported)).await?;
    Ok(Json(json!({ "ok": true })))
}

/// Which of the check's addresses somebody came to. The runner asks it, as only the hub can see it.
async fn seen(State(chat): State<Chat>, caller: Caller, Path(check): Path<String>) -> Answer<Json<Value>> {
    Ok(Json(json!(chat.checks.get(&caller.account, &check, chat.kit.clock.now())?.seen)))
}

async fn address(State(chat): State<Chat>, Path(secret): Path<String>) -> Response {
    match chat.checks.reached(&secret, Has::Address, |check| check.seen.asked = true) {
        Some(()) => "ok".into_response(),
        None => nothing(),
    }
}

async fn away(State(chat): State<Chat>, Path(secret): Path<String>) -> Response {
    match chat.checks.reached(&secret, Has::Address, |check| check.offers.target.clone()).flatten() {
        Some(target) => (StatusCode::FOUND, [(header::LOCATION, format!("{}/probe/{target}", chat.kit.settings.tiles))]).into_response(),
        None => nothing(),
    }
}

fn nothing() -> Response {
    (StatusCode::NOT_FOUND, "not found").into_response()
}

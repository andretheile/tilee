//! A person's rules as the page and an assistant's run ask for them.
//!
//! Nothing that an agent sends is ever watched: a rule begins, stops and goes by the person's press alone.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::post;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_kit::typed::{Body, Nothing, get, patch};
use tilee_kit::{Answer, By, Caller, Refusal, Routes, Sent, Who};
use tilee_rules::fits::Rule;

use super::kept::ShownRule;
use crate::Day;

const LARGE: usize = 8 * 1024;

pub(crate) fn routes(day: &Day) -> Routes {
    if day.0.kit.settings.is_local() {
        return Routes::new();
    }
    Routes::new().at("/api/rules", Who::PERSON, get(list).with_state(day.clone())).at("/api/rules", Who::PERSON, post(propose).with_state(day.clone())).at(
        "/api/rules/{id}",
        Who::PERSON,
        patch(change).delete(delete).with_state(day.clone()),
    )
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "FitRules")]
struct All {
    rules: Vec<ShownRule>,
}

async fn list(State(day): State<Day>, caller: Caller) -> Answer<Json<All>> {
    Ok(Json(All { rules: day.rules_of(&caller.account).await.list().await? }))
}

/// What an assistant proposes.
#[derive(Deserialize)]
struct Proposal {
    #[serde(default)]
    rule: Value,
    /// The watched one in whose place it comes.
    #[serde(default)]
    replaces: Option<String>,
}

async fn propose(State(day): State<Day>, caller: Caller, sent: Sent) -> Answer<(StatusCode, Json<ShownRule>)> {
    let By::Run(run) = &caller.by else { return Err(Refusal::forbidden("assistant_only", "a rule is said to the assistant, which proposes it")) };
    let Proposal { rule, replaces } = sent.json(LARGE).await?;
    let rule = Rule::try_from(rule).map_err(|why| Refusal::invalid("invalid_rule", why.to_string()))?;
    let made = day.rules_of(&caller.account).await.propose(&caller, rule, run.id.to_string(), replaces).await?;
    Ok((StatusCode::CREATED, Json(made)))
}

/// What the person presses: "Watch this" at a proposal, or the switch of one that they watch.
#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "FitPress")]
enum Press {
    Watch(bool),
    On(bool),
}

async fn change(State(day): State<Day>, caller: Caller, Path(id): Path<String>, sent: Body<Press>) -> Answer<Json<ShownRule>> {
    let pressed = serde_json::from_value(sent.any_json(LARGE).await?);
    let rules = day.rules_of(&caller.account).await;
    let changed = match pressed {
        Ok(Press::Watch(true)) => rules.watch(&caller, id).await?,
        Ok(Press::On(on)) => rules.switch(&caller, id, on).await?,
        Ok(Press::Watch(false)) | Err(_) => return Err(Refusal::invalid("invalid_body", "the body is { \"watch\": true } or { \"on\": true or false }")),
    };
    Ok(Json(changed))
}

async fn delete(State(day): State<Day>, caller: Caller, Path(id): Path<String>) -> Answer<Json<Nothing>> {
    day.rules_of(&caller.account).await.delete(&caller, id).await?;
    Ok(Json(Nothing {}))
}

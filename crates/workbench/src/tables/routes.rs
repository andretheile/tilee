//! Where the builder asks for a table, its person answers, and a workspace says what holds.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{post, put};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_kit::typed::{self, Body};
use tilee_kit::{Answer, By, Caller, Refusal, Routes, RunKind, Sent, Who};

use super::Tables;
use super::facts::{Rights, TableName};
use super::record::{Report, Shown, Table, Versions, Yes};

const BODY: usize = 64 * 1024;
const REPORT: usize = 256 * 1024;

type This = State<Arc<Tables>>;

pub(crate) fn routes(this: &Arc<Tables>) -> Routes {
    let state = || Arc::clone(this);
    Routes::new()
        // A person, and their runs.
        .at("/api/db/assistant-grants", Who::PERSON | Who::WORKSPACE, typed::get(all).with_state(state()))
        .at("/api/db/assistant-grants", Who::PERSON | Who::WORKSPACE, post(ask).with_state(state()))
        .at("/api/db/assistant-grants/{table}", Who::PERSON, typed::delete(take_back).with_state(state()))
        .at("/api/db/assistant-grants/{table}/approve", Who::PERSON, typed::post(allow).with_state(state()))
        .at("/api/db/assistant-grants/{table}/decline", Who::PERSON, typed::post(decline).with_state(state()))
        .at("/api/workspace/assistant-grants", Who::WORKSPACE, put(hear).with_state(state()))
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "AssistantGrants")]
struct All {
    grants: Vec<Shown>,
    #[serde(flatten)]
    versions: Versions,
}

async fn all(State(this): This, caller: Caller) -> Answer<Json<All>> {
    if matches!(caller.by, By::Workspace { .. }) {
        return Err(Refusal::forbidden("token_not_allowed", "a run or the person reads this, not the workspace token"));
    }
    let look = this.kit.look(&caller.account, |own| Ok(All { grants: Table::all(own)?.into_iter().map(Shown::from).collect(), versions: Versions::of(own)? }));
    Ok(Json(look.await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Asks {
    table: TableName,
    privileges: Rights,
}

async fn ask(State(this): This, caller: Caller, sent: Sent) -> Answer<impl IntoResponse> {
    let may = match &caller.by {
        By::Run(run) => run.kind == RunKind::Builder,
        _ => caller.person().is_some(),
    };
    if !may {
        return Err(Refusal::forbidden("token_not_allowed", "only a builder's run, or the person, asks for a table to be opened to the assistant"));
    }
    let Asks { table, privileges } = sent.json(BODY).await?;
    let (table, is_allowed) = this.ask(&caller, table, privileges).await?;
    let status = if is_allowed { StatusCode::OK } else { StatusCode::ACCEPTED };
    Ok((status, Json(json!({ "grant": Shown::from(table), "alreadyAllowed": is_allowed }))))
}

fn name(name: String) -> Answer<TableName> {
    TableName::try_from(name).map_err(|_| Refusal::invalid("invalid_table", "not a table name"))
}

#[derive(Serialize, JsonSchema)]
struct Changed {
    /// The workspace confirmed the change.
    synced: bool,
    #[serde(flatten)]
    versions: Versions,
}

impl Tables {
    async fn changed(&self, caller: &Caller, synced: bool) -> Answer<Changed> {
        Ok(Changed { synced, versions: self.kit.look(&caller.account, Versions::of).await? })
    }
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "GrantAllowed")]
struct Allowed {
    grant: Option<Shown>,
    #[serde(flatten)]
    changed: Changed,
}

async fn allow(State(this): This, caller: Caller, Path(table): Path<String>, sent: Body<Yes>) -> Answer<Json<Allowed>> {
    let table = name(table)?;
    let shown = sent.json(BODY).await?;
    let of = table.clone();
    let synced = this.change(&caller, move |own| Table::allow(own, &of, &shown)).await?;
    let grant = this.kit.look(&caller.account, move |own| Ok(own.get::<Table>(&table)?.map(Shown::from))).await?;
    Ok(Json(Allowed { grant, changed: this.changed(&caller, synced).await? }))
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "GrantDeclined")]
struct Declined {
    ok: bool,
    /// What they allowed before, which stays.
    remaining: Option<Shown>,
}

async fn decline(State(this): This, caller: Caller, Path(table): Path<String>) -> Answer<Json<Declined>> {
    let table = name(table)?;
    let tables = Arc::clone(&this);
    let declines = this.kit.change_as(&caller, move |own| {
        let left = Table::decline(own, &table)?;
        tables.changes(own);
        Ok(left)
    });
    Ok(Json(Declined { ok: true, remaining: declines.await?.map(Shown::from) }))
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "GrantTakenBack")]
struct TakenBack {
    ok: bool,
    #[serde(flatten)]
    changed: Changed,
}

async fn take_back(State(this): This, caller: Caller, Path(table): Path<String>) -> Answer<Json<TakenBack>> {
    let table = name(table)?;
    let synced = this.change(&caller, move |own| Table::take_back(own, &table)).await?;
    Ok(Json(TakenBack { ok: true, changed: this.changed(&caller, synced).await? }))
}

async fn hear(State(this): This, caller: Caller, sent: Sent) -> Answer<Json<Value>> {
    let too_large = |refusal: Refusal| Refusal::new(refusal.status(), "too_large", format!("a report has at most {REPORT} bytes"));
    let report: Report = sent.json(REPORT).await.map_err(|refusal| if refusal.status() == StatusCode::PAYLOAD_TOO_LARGE { too_large(refusal) } else { refusal })?;
    Ok(Json(json!({ "ok": true, "taken": this.hear(&caller, report).await? })))
}

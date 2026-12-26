//! The proposals as the page asks for them: a person's own, by the entry that they offer, and all of them for the
//! administrators.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_kit::typed::{Body, Written, get, post};
use tilee_kit::{Answer, Caller, Refusal, Routes, Who};
use tilee_rules::names::TileName;
use tilee_rules::taken::{EXAMPLE, File};
use tilee_rules::text::{is_control_or_bidi, trim, units};

use super::Proposals;
use super::app::ShownApp;
use super::folder::{Beside, ProjectFolder, ShownBeside, ShownFolder, Typed};
use super::looks::Drawn;
use super::stored::{Files, Proposal, Thing, Told};
use crate::library::{Reader, What, address, only_a_person};

/// What somebody types, and a reason.
const TYPED: usize = 16 * 1024;
const REASON: usize = 8 * 1024;
/// How long a reason may be, in UTF-16 units.
const REASON_MOST: usize = 300;

const SHARES: &str = "sharing an entry with everyone is its owner's, on the page";

type On = State<Arc<Proposals>>;

pub fn routes(proposals: &Arc<Proposals>) -> Routes {
    let on = || Arc::clone(proposals);
    Routes::new()
        .at("/api/library/{id}/contribution", Who::PERSON, get(standing).post(folder).with_state(on()))
        .at("/api/library/{id}/proposal", Who::PERSON, post(propose).delete(withdraw).with_state(on()))
        .at("/api/admin/proposals", Who::OPERATOR, get(list).with_state(on()))
        .at("/api/admin/proposals/{id}", Who::OPERATOR, get(one).with_state(on()))
        .at("/api/admin/proposals/{id}/send", Who::OPERATOR, post(send).with_state(on()))
        .at("/api/admin/proposals/{id}/merge", Who::OPERATOR, post(merge).with_state(on()))
        .at("/api/admin/proposals/{id}/decline", Who::OPERATOR, post(decline).with_state(on()))
}

/// How the project of a tile stands beside the gallery's, before anything is typed.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ContributionStanding")]
struct Standing {
    /// None for a tile that runs none.
    project: Option<ShownBeside>,
}

async fn standing(State(proposals): On, caller: Caller, Path(id): Path<String>) -> Answer<Json<Standing>> {
    only_a_person(&caller, SHARES)?;
    let beside = proposals.beside(&proposals.offer(&caller, id).await?).await?;
    Ok(Json(Standing { project: beside.as_ref().map(Beside::shown) }))
}

/// The folder that the gallery would get, for its person to read.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ContributionResponse")]
struct ShownWhole<'a> {
    name: &'a TileName,
    files: &'a [File],
    project: Option<ShownFolder<'a>>,
    /// What names all of it. A proposal says it back.
    hash: String,
}

async fn folder(State(proposals): On, caller: Caller, Path(id): Path<String>, sent: Body<Typed>) -> Answer<(StatusCode, Written<ShownWhole<'static>>)> {
    only_a_person(&caller, SHARES)?;
    let offer = proposals.offer(&caller, id).await?;
    let folder = proposals.folder(offer, sent.json(TYPED).await?).await?;
    let project = folder.project.as_ref().map(ProjectFolder::shown);
    Ok((StatusCode::CREATED, Written::json(ShownWhole { name: &folder.name, files: &folder.files, project, hash: folder.hash() })))
}

/// What a person proposes: what they typed, and the hash of the folder that they saw.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "ProposalRequest")]
struct Proposes {
    #[serde(flatten)]
    typed: Typed,
    hash: String,
}

/// A proposal, as whoever asked for something with it is told of it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ProposalMade")]
struct Proposed {
    proposal: Told,
}

async fn propose(State(proposals): On, caller: Caller, Path(id): Path<String>, sent: Body<Proposes>) -> Answer<(StatusCode, Json<Proposed>)> {
    only_a_person(&caller, SHARES)?;
    let offer = proposals.offer(&caller, id).await?;
    let Proposes { typed, hash } = sent.json(TYPED).await?;
    let Proposal { told, .. } = proposals.propose(&caller, offer, typed, &hash).await?;
    Ok((StatusCode::CREATED, Json(Proposed { proposal: told })))
}

async fn withdraw(State(proposals): On, caller: Caller, Path(id): Path<String>) -> Answer<StatusCode> {
    only_a_person(&caller, "a proposal is its owner's, on the page")?;
    let offer = proposals.offer(&caller, id).await?;
    proposals.withdraw(Thing::Tile, offer.id, &offer.account).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// All proposals, and how this server stands at the gallery.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "AdminProposalsResponse")]
struct All {
    account: ShownApp,
    proposals: Vec<Proposal>,
}

async fn list(State(proposals): On) -> Answer<Json<All>> {
    let all = proposals.look(|stored| Ok(stored.newest()?)).await?;
    let app = proposals.app().await?;
    proposals.ask();
    Ok(Json(All { account: app, proposals: all }))
}

/// A proposal with its files.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "AdminProposalFull")]
struct Whole {
    #[serde(flatten)]
    proposal: Proposal,
    files: Vec<File>,
    /// Those of the project that goes with it.
    project_files: Vec<File>,
    example: Value,
    /// Where its preview is, for this administrator.
    #[serde(skip_serializing_if = "Option::is_none")]
    preview: Option<String>,
    /// What a proposal of a look is drawn from, while its file is there.
    look: Option<Drawn>,
}

async fn one(State(proposals): On, caller: Caller, Path(id): Path<String>) -> Answer<Json<Whole>> {
    let (proposal, Files { files, project }) = proposals.look(move |stored| Ok((stored.one(&id)?, stored.files(&id)?))).await?;
    let reader = proposals.kit.look_at_all(move |everyone| Reader::of(everyone, &caller, None)).await?;
    let example = files.iter().find(|file| file.path == EXAMPLE).and_then(|file| tilee_rules::json::parse(&file.content).ok());
    let (preview, look) = match proposal.told.of {
        Thing::Tile => (address(&proposals.kit, &reader, What::proposal(&proposal.told.id, &proposal.hash)), None),
        Thing::Look => (None, Drawn::of(&files)),
    };
    Ok(Json(Whole { proposal, files, project_files: project, example: example.unwrap_or_default(), preview, look }))
}

async fn send(State(proposals): On, Path(id): Path<String>) -> Answer<Json<Changed>> {
    proposals.send(id).await.map(answer)
}

async fn merge(State(proposals): On, Path(id): Path<String>) -> Answer<Json<Changed>> {
    proposals.merge(id).await.map(answer)
}

/// Why something is not sent, for its person to read.
#[derive(Default, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "ProposalDeclined")]
struct Declines {
    reason: Option<String>,
}

async fn decline(State(proposals): On, Path(id): Path<String>, sent: Body<Declines>) -> Answer<Json<Changed>> {
    let Declines { reason } = sent.refused_as("invalid_reason").json_if_any(REASON).await?;
    let reason = reason.as_deref().map(trim).filter(|reason| !reason.is_empty());
    if reason.is_some_and(|reason| units(reason) > REASON_MOST || reason.contains(is_control_or_bidi)) {
        return Err(Refusal::invalid("invalid_reason", format!("a reason is plain text on one line, at most {REASON_MOST} characters")));
    }
    proposals.decline(id, reason.map(str::to_owned)).await.map(answer)
}

/// A proposal after an administrator did something with it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ProposalChanged")]
struct Changed {
    proposal: Proposal,
}

fn answer(proposal: Proposal) -> Json<Changed> {
    Json(Changed { proposal })
}

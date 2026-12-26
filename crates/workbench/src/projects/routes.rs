//! Where a person sees and answers what their workspace asks for, sees their projects and sets what these need, where an
//! assistant proposes a value, and where a runner asks and says how it went.

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{get, post, put};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tilee_kit::typed::{self, Body, Done};
use tilee_kit::{Answer, By, Caller, Own, Refusal, Routes, RunKind, Sent, Who};
use tilee_rules::projects;
use tilee_workspaces::Why;

use super::Projects;
use super::record::{self, Followed, Project};
use super::request::{self, Request, Status};
use super::settings::{self, Proposer};

/// The most bytes of the values that a person sets, and of one that is proposed.
const VALUES: usize = 32 * 1024;
const PROPOSAL: usize = 16 * 1024;
/// How a request went. A long reason is cut, and no ground to refuse the answer.
const ENDED: usize = 80 * 1024;
/// How the projects are: of each the settings and the commands that its package declares, and some more.
const REPORT: usize = projects::MAX * 100 * 1024 + 16 * 1024;

type This = State<Arc<Projects>>;

pub(crate) fn routes(this: &Arc<Projects>) -> Routes {
    let state = || Arc::clone(this);
    Routes::new()
        .at("/api/projects", Who::PERSON, typed::get(all).with_state(state()))
        .at("/api/projects/requests/{request}/approve", Who::PERSON, typed::post(approve).with_state(state()))
        .at("/api/projects/requests/{request}/decline", Who::PERSON, typed::post(decline).with_state(state()))
        .at("/api/projects/{project}", Who::PERSON, typed::delete(remove).with_state(state()))
        .at("/api/projects/{project}/settings", Who::PERSON, typed::get(settings_of).put(save).with_state(state()))
        .at("/api/projects/{project}/settings/proposals/{proposal}/set", Who::PERSON, typed::post(accept).with_state(state()))
        .at("/api/projects/{project}/settings/proposals/{proposal}", Who::PERSON, typed::delete(put_away).with_state(state()))
        .at("/api/workspace/projects", Who::WORKSPACE, get(followed).with_state(state()))
        .at("/api/workspace/projects/state", Who::WORKSPACE, put(report).with_state(state()))
        .at("/api/workspace/projects/requests", Who::WORKSPACE, post(ask).with_state(state()))
        .at("/api/workspace/projects/requests/{request}/done", Who::WORKSPACE, post(done).with_state(state()))
        .at("/api/workspace/projects/{project}/settings/proposals", Who::WORKSPACE, post(propose).with_state(state()))
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "Projects")]
struct Shown {
    projects: Vec<record::Shown>,
    requests: Vec<request::Shown>,
    /// How many projects a workspace may have.
    slots: usize,
    workspace: tilee_workspaces::Status,
}

async fn all(State(this): This, caller: Caller) -> Answer<Json<Shown>> {
    let (of, workspaces) = (Arc::clone(&caller.account), this.workspaces.clone());
    let workspace = this.kit.look_at_all(move |everyone| workspaces.status(everyone, &of)).await?;
    let theirs = this.theirs(&caller.account).await?;
    let look = this.kit.look(&caller.account, move |own| {
        let projects = Project::all(own)?;
        let settings: Vec<settings::Summary> = projects.iter().map(|project| Ok(settings::Shown::of(own, project, theirs.clone())?.into())).collect::<Answer<_>>()?;
        Ok((projects, settings, Request::all(own)?))
    });
    let (projects, settings, requests) = look.await?;
    let offers = projects.iter().filter_map(Project::offer).chain(requests.iter().filter_map(Request::offer));
    let offerers = this.offerers(offers).await?;
    let requests = request::shown(requests, &projects, &offerers);
    let projects = projects.into_iter().zip(settings).map(|(project, settings)| record::Shown::of(project, settings, &offerers)).collect();
    Ok(Json(Shown { projects, requests, slots: projects::MAX, workspace }))
}

async fn approve(State(this): This, caller: Caller, Path(id): Path<String>) -> Answer<(StatusCode, Json<Done>)> {
    let asked = id.clone();
    this.kit.look(&caller.account, move |own| Request::waiting(own, &asked)?.trigger(own).map(|_| ())).await?;
    // Only for one that nothing refuses.
    this.workspaces.wake(&caller.account, Why::Project).await;
    let projects = Arc::clone(&this);
    this.kit.change_as(&caller, move |own| projects.carry_out(own, Request::waiting(own, &id)?)).await?;
    Ok((StatusCode::ACCEPTED, Json(Done::IT_IS)))
}

async fn decline(State(this): This, caller: Caller, Path(id): Path<String>) -> Answer<Json<Done>> {
    let projects = Arc::clone(&this);
    let declines = this.kit.change_as(&caller, move |own| {
        Request::waiting(own, &id)?.answer(own, Status::Declined, None)?;
        projects.changes(own);
        Ok(())
    });
    declines.await?;
    Ok(Json(Done::IT_IS))
}

async fn remove(State(this): This, caller: Caller, Path(project): Path<String>) -> Answer<Json<Done>> {
    let projects = Arc::clone(&this);
    this.kit.change_as(&caller, move |own| projects.remove(own, &project)).await?;
    Ok(Json(Done::IT_IS))
}

async fn settings_of(State(this): This, caller: Caller, Path(project): Path<String>) -> Answer<Json<settings::Shown>> {
    let theirs = this.theirs(&caller.account).await?;
    let look = this.kit.look(&caller.account, move |own| {
        let project = own.get::<Project>(&project)?.ok_or_else(|| Refusal::missing("not_found", "There is no such project."))?;
        settings::Shown::of(own, &project, theirs)
    });
    Ok(Json(look.await?))
}

impl Projects {
    /// Changes the settings of a project, and gives them as they are then. `change` says whether the workspace has to have
    /// others now.
    async fn change_settings(
        self: Arc<Self>,
        caller: &Caller,
        project: String,
        change: impl FnOnce(&Own<'_>, &str) -> Answer<bool> + Send + 'static,
    ) -> Answer<Json<settings::Shown>> {
        let theirs = self.theirs(&caller.account).await?;
        let this = Arc::clone(&self);
        let changes = self.kit.change_as(caller, move |own| {
            if change(own, &project)? {
                this.sends_values(own, true)?;
            }
            this.changes(own);
            let project = own.get::<Project>(&project)?.ok_or_else(|| Refusal::impossible("a project whose settings were just changed"))?;
            settings::Shown::of(own, &project, theirs)
        });
        Ok(Json(changes.await?))
    }
}

/// By the names of the settings: a text, a number, a switch's true or false, a list of choices, or null for the default.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "ProjectSettingValues")]
struct Values {
    #[schemars(with = "BTreeMap<String, Option<Typed>>")]
    values: Map<String, Value>,
}

#[derive(JsonSchema)]
#[expect(dead_code, reason = "it only says so to the page")]
#[schemars(untagged, inline)]
enum Typed {
    Text(String),
    Number(f64),
    Switch(bool),
    Choices(Vec<String>),
}

async fn save(State(this): This, caller: Caller, Path(project): Path<String>, sent: Body<Values>) -> Answer<Json<settings::Shown>> {
    let Values { values } = sent.json(VALUES).await?;
    this.change_settings(&caller, project, move |own, project| settings::save(own, project, values)).await
}

async fn accept(State(this): This, caller: Caller, Path((project, id)): Path<(String, String)>) -> Answer<Json<settings::Shown>> {
    this.change_settings(&caller, project, move |own, project| settings::accept(own, project, &id)).await
}

async fn put_away(State(this): This, caller: Caller, Path((project, id)): Path<(String, String)>) -> Answer<Json<Done>> {
    let projects = Arc::clone(&this);
    let puts = this.kit.change_as(&caller, move |own| {
        settings::put_away(own, &project, &id)?;
        projects.changes(own);
        Ok(())
    });
    puts.await?;
    Ok(Json(Done::IT_IS))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Proposes {
    name: String,
    value: String,
}

async fn propose(State(this): This, caller: Caller, Path(project): Path<String>, sent: Sent) -> Answer<impl IntoResponse> {
    let (by, run) = proposer(&caller)?;
    let Proposes { name, value } = sent.json(PROPOSAL).await?;
    let (projects, setting) = (Arc::clone(&this), name.clone());
    let proposes = this.kit.change_as(&caller, move |own| {
        let may = || {
            let taken = projects.proposes.take(Arc::from(own.id()), own.now());
            taken.map_err(|wait| {
                let message =
                    "This workspace proposed 20 values in the last hour, the most it may; nothing was proposed. Tell the person what to set in Settings, Projects instead.";
                Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_proposals", message).retry_after(wait)
            })
        };
        let proposed = settings::propose(own, &project, &setting, &value, by, &run, may)?;
        projects.changes(own);
        Ok(proposed)
    });
    let settings::Proposed { id, value, replaced } = proposes.await?;
    let instead = if replaced { ", in place of the proposal that waited for it" } else { "" };
    let message = format!(
        "Proposed {name} = \"{value}\"{instead}. Nothing is set yet: the person sets it with one press under your answer, or in Settings, Projects. Say in one sentence what you proposed and why."
    );
    Ok((StatusCode::CREATED, Json(json!({ "proposal": id, "replaced": replaced, "message": message }))))
}

/// Who proposes a value, and in which run: only somebody in a chat does, where the person is there to answer.
fn proposer(caller: &Caller) -> Answer<(Proposer, Arc<str>)> {
    let By::Run(run) = &caller.by else {
        let message =
            "A tile's script or job does not propose a setting: only a builder's or an assistant's run in a chat does, and only the person sets one, in Settings, Projects.";
        return Err(Refusal::forbidden("run_token_required", message));
    };
    let by = match run.kind {
        RunKind::Builder => Proposer::Builder,
        RunKind::Assistant => Proposer::Assistant,
        RunKind::Routine(_) => {
            let message = "A routine's run does not propose a setting: nobody is there to answer it. Say in the routine's answer what the person may want to change, and where (Settings, Projects).";
            return Err(Refusal::forbidden("not_for_routines", message));
        }
    };
    if !run.id.starts_with("run_") {
        return Err(Refusal::forbidden("not_for_checks", "A check's run does not propose a setting: only a builder's or an assistant's run in a chat does."));
    }
    Ok((by, Arc::clone(&run.id)))
}

async fn followed(State(this): This, caller: Caller) -> Answer<Json<Value>> {
    let look = this.kit.look(&caller.account, |own| Ok(Project::all(own)?.into_iter().map(Followed::from).collect::<Vec<_>>()));
    Ok(Json(json!({ "projects": look.await? })))
}

async fn report(State(this): This, caller: Caller, sent: Sent) -> Answer<Json<Done>> {
    let report = sent.json(REPORT).await?;
    let projects = Arc::clone(&this);
    this.kit.change_as(&caller, move |own| projects.hears(own, report)).await?;
    Ok(Json(Done::IT_IS))
}

async fn ask(State(this): This, caller: Caller, sent: Sent) -> Answer<impl IntoResponse> {
    let asked = sent.json(projects::Request::MAX_BYTES).await?;
    let projects = Arc::clone(&this);
    let asks = this.kit.change_as(&caller, move |own| {
        let id = Request::keep(own, asked, || projects.may_ask(own))?;
        projects.changes(own);
        Ok(id)
    });
    Ok((StatusCode::CREATED, Json(json!({ "id": asks.await? }))))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Ended {
    ok: bool,
    message: Option<String>,
}

async fn done(State(this): This, caller: Caller, Path(id): Path<String>, sent: Sent) -> Answer<Json<Done>> {
    let Ended { ok: went_well, message } = sent.json(ENDED).await?;
    let projects = Arc::clone(&this);
    this.kit.change_as(&caller, move |own| projects.ended(own, &id, went_well, message.as_deref())).await?;
    Ok(Json(Done::IT_IS))
}

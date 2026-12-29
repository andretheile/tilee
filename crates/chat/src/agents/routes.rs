//! What the page of the agents asks for, and their runner.

use std::collections::BTreeMap;
use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Json;
use axum::routing;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_kit::live::Event;
use tilee_kit::typed::{Body, get, post, put};
use tilee_kit::{Answer, Caller, Refusal, Routes, Sent, Who};
use tilee_rules::agents::{Agent, ServedName, StaySignedIn};
use tilee_rules::triggers;
use tilee_workspaces::{Status, Trigger, Why};

use super::access::{Access, Stand};
use super::checks::Separation;
use super::report::{self, Report, Reported};
use super::signing::{Going, Told};
use super::{Chosen, ChosenBy, names};
use crate::Chat;

/// The longest pause that ends by itself.
const PAUSE_HOURS: f64 = 24.0 * 30.0;

pub(crate) fn of(chat: &Chat) -> Routes {
    super::checks::routes(chat)
        .and(chat.signing.routes("/api/agents/logins", "/api/workspace/logins"))
        .at("/api/workspace/agents", Who::WORKSPACE, routing::put(report).with_state(chat.clone()))
        .at("/api/workspace/agent-access", Who::WORKSPACE, routing::get(access_there).with_state(chat.clone()))
        .at("/api/agents", Who::PERSON, get(all).with_state(chat.clone()))
        .at("/api/agents/active", Who::PERSON, put(choose).with_state(chat.clone()))
        .at("/api/agents/{agent}/login", Who::PERSON, post(sign_in).with_state(chat.clone()))
        .at("/api/agents/{agent}/logout", Who::PERSON, post(sign_out).with_state(chat.clone()))
        .at("/api/agents/{agent}/program", Who::PERSON, post(install).delete(remove).with_state(chat.clone()))
        .at("/api/agents/{agent}/access", Who::PERSON, put(stay).with_state(chat.clone()))
        .at("/api/agents/{agent}/pause", Who::PERSON, post(pause).with_state(chat.clone()))
        .at("/api/agents/{agent}/resume", Who::PERSON, post(resume).with_state(chat.clone()))
}

async fn report(State(chat): State<Chat>, caller: Caller, sent: Sent) -> Answer<Json<Value>> {
    let reported: Reported = sent.json(64 * 1024).await?;
    let asks = caller.clone();
    chat.kit.look_at_all(move |everyone| asks.still(everyone)).await?;
    chat.hears_of_offer(&caller.account, Some(Report::read(reported, chat.kit.clock.now()))).await?;
    Ok(Json(json!({ "ok": true })))
}

/// What the runner acts on, for every agent there may be.
async fn access_there(State(chat): State<Chat>, caller: Caller) -> Answer<Json<Value>> {
    let look = chat.kit.look(&caller.account, |own| {
        let stand = |agent: Agent| Ok((agent.as_str(), Access::of(own, agent)?.stand_there(own.now())));
        let agents = Agent::ALL.into_iter().map(stand).collect::<Answer<BTreeMap<_, _>>>()?;
        Ok(Json(json!({ "agents": agents })))
    });
    look.await
}

/// The agents of the account, and which of them answers.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "Agents")]
struct All {
    /// The agent that answers the chat.
    active: Option<Agent>,
    active_chosen_by: Option<ChosenBy>,
    /// Those that are offered, by their names.
    agents: BTreeMap<&'static str, Shown>,
    /// The sign-in that goes on.
    #[schemars(with = "Option<Going>")]
    login: Option<Value>,
    /// How the last one ended, for a page that did not hear it, for some minutes.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(with = "Option<Told>")]
    login_ended: Option<Value>,
    /// The name of the server's own model, where this account may use it. Then the agent `server` is among them as soon as
    /// the workspace has the program for it.
    #[serde(skip_serializing_if = "Option::is_none")]
    server_model: Option<ServedName>,
    /// The computer that has it still gets it for the first time: nobody has an answer until then.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[schemars(extend("default" = false))]
    server_model_comes: bool,
    /// The workspace runs with separate users. Only then a check can confirm anything.
    separate_users: bool,
    workspace: Status,
}

/// What the runner found of an agent, for how long it is there, and whether it is kept from its login.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "AgentInfo")]
struct Shown {
    access: Stand,
    separation: Separation,
    #[serde(flatten)]
    state: report::State,
}

async fn all(State(chat): State<Chat>, caller: Caller) -> Answer<Json<All>> {
    let (asks, account) = (chat.clone(), caller.account.clone());
    let look = chat.kit.look_at_all(move |everyone| Ok((asks.workspaces.status(everyone, &account)?, asks.model_for(everyone, &account)?)));
    let (workspace, server_model) = look.await?;
    let separate_users = chat.workbench.is_protected(&caller.account).await?;
    let server_model_comes = server_model.is_some() && chat.model_comes();
    let (login, login_ended) = (chat.signing.now(&caller.account), chat.signing.last_end(&caller.account));
    let kit = chat.kit.clone();
    let look = kit.look(&caller.account, move |own| {
        let shown = |(agent, state): (Agent, &report::State)| {
            let access = Access::of(own, agent)?.stand(own.now());
            Ok((agent.as_str(), Shown { access, separation: chat.separation(own, agent, state)?, state: state.clone() }))
        };
        let is_offered = |(agent, state): &(Agent, &report::State)| match agent {
            // Whoever may not use the server's AI, or has no program for it, has no use for a word on it.
            Agent::Server => server_model.is_some() && state.is_signed_in(),
            _ => true,
        };
        let agents = Report::of(own)?.agents().filter(is_offered).map(shown).collect::<Answer<_>>()?;
        let (active, active_chosen_by) = Chosen::of(own)?.unzip();
        Ok(Json(All { active, active_chosen_by, agents, login, login_ended, server_model, server_model_comes, separate_users, workspace }))
    });
    look.await
}

/// The agent that is to answer the chat.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "AgentChoice")]
struct Choice {
    #[schemars(with = "Agent")]
    agent: String,
}

/// The one that answers it now.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ActiveAgent")]
struct Active {
    active: Agent,
}

async fn choose(State(chat): State<Chat>, caller: Caller, sent: Body<Choice>) -> Answer<Json<Active>> {
    let Choice { agent } = sent.json(1024).await?;
    let agent = known(&agent)?;
    let kit = chat.kit.clone();
    let change = kit.change_as(&caller, move |own| {
        let report = Report::of(own)?;
        let Some(state) = report.get(agent).filter(|state| state.installed) else {
            return Err(Refusal::missing("unknown_agent", format!("{} is not installed in your workspace", agent.label())));
        };
        if state.signed_in == Some(false) {
            return Err(Refusal::conflict("not_signed_in", format!("sign in to {} first", agent.label())));
        }
        // Also of the one that took over, which does routines from now on.
        Chosen::is(own, agent, ChosenBy::User)?;
        chat.tell(own, Event::changed("agents"));
        Ok(Json(Active { active: agent }))
    });
    change.await
}

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[schemars(rename = "AgentStay")]
struct Stay {
    stay_signed_in: StaySignedIn,
}

/// For how long the agent is there now.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "AgentAccessNow")]
struct Changed {
    access: Stand,
}

async fn stay(State(chat): State<Chat>, caller: Caller, Path(agent): Path<String>, sent: Body<Stay>) -> Answer<Json<Changed>> {
    let agent = with_sign_in(&agent)?;
    let Stay { stay_signed_in } = sent.refused_as("invalid_access").json(1024).await?;
    let change = move |access: &mut Access, state: Option<Option<bool>>, now| {
        access.stays(stay_signed_in, now);
        // The hub never learns more of one that cannot say whether it is signed in.
        if state == Some(None) {
            access.signs_in(now);
        }
        access.set()
    };
    changes(chat, caller, agent, change).await
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "AgentPause")]
struct Pause {
    /// Null until it is resumed, which has to be said.
    #[serde(deserialize_with = "Option::deserialize")]
    #[schemars(required, extend("type" = ["number", "null"]))]
    hours: Option<f64>,
}

async fn pause(State(chat): State<Chat>, caller: Caller, Path(agent): Path<String>, sent: Body<Pause>) -> Answer<Json<Changed>> {
    let agent = known(&agent)?;
    let Pause { hours } = sent.refused_as("invalid_pause").json(1024).await?;
    if hours.is_some_and(|hours| hours <= 0.0 || hours > PAUSE_HOURS) {
        return Err(Refusal::invalid("invalid_pause", r#"hours is more than 0 and at most 720, or null for "until resumed""#));
    }
    let change = move |access: &mut Access, _, now| {
        let until = hours.map(|hours| now + Duration::from_millis((hours * 3_600_000.0).round() as u64));
        access.pauses(until);
        // The runner ends what the agent does by itself.
        Trigger::new(triggers::Pause { agent, until })
    };
    changes(chat, caller, agent, change).await
}

async fn resume(State(chat): State<Chat>, caller: Caller, Path(agent): Path<String>) -> Answer<Json<Changed>> {
    let agent = known(&agent)?;
    let change = move |access: &mut Access, _, _| {
        access.resumes();
        Trigger::new(triggers::Resume { agent })
    };
    changes(chat, caller, agent, change).await
}

/// Changes what an agent may, tells the runner, and answers how it stands then. `change` is told whether the agent is
/// signed in, if it is installed, and gives what the runner is told.
async fn changes(
    chat: Chat,
    caller: Caller,
    agent: Agent,
    change: impl FnOnce(&mut Access, Option<Option<bool>>, tilee_kit::Time) -> Trigger + Send + 'static,
) -> Answer<Json<Changed>> {
    let kit = chat.kit.clone();
    let change = kit.change_as(&caller, move |own| {
        let state = Report::of(own)?.get(agent).filter(|state| state.installed).map(|state| state.signed_in);
        let mut access = Access::of(own, agent)?;
        let trigger = change(&mut access, state, own.now());
        own.put(&access)?;
        chat.tells_of(own, agent, trigger);
        chat.tell(own, Event::changed("agents"));
        Ok(Json(Changed { access: access.stand(own.now()) }))
    });
    change.await
}

/// The id of what began.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "LoginBegun")]
struct Begun {
    login: String,
}

async fn sign_in(State(chat): State<Chat>, caller: Caller, Path(agent): Path<String>) -> Answer<(StatusCode, Json<Begun>)> {
    let agent = with_sign_in(&agent)?;
    let is_missing = chat.kit.look(&caller.account, move |own| Ok(Report::of(own)?.get(agent).is_some_and(|state| !state.installed)));
    if is_missing.await? {
        return Err(Refusal::conflict("not_installed", format!("{} is not installed in your workspace", agent.label())));
    }
    let signs = chat.clone();
    let login = chat.signing.begin(&caller.account, agent, move |own| signs.is_signed_in(own, agent)).await?;
    Ok((StatusCode::ACCEPTED, Json(Begun { login })))
}

async fn sign_out(State(chat): State<Chat>, caller: Caller, Path(agent): Path<String>) -> Answer<(StatusCode, Json<tilee_workbench::Told>)> {
    let agent = with_sign_in(&agent)?;
    let asked = chat.workspaces.ask(&caller.account, Trigger::new(triggers::Logout { agent }).for_pages(json!({ "agent": agent })).wakes(Why::SignOut)).await?;
    Ok((StatusCode::ACCEPTED, Json(tilee_workbench::Told { trigger: asked.id })))
}

/// Has the agent's program fetched from its vendor into this one workspace. How far that is stands with the agent. Only what
/// the runner offered can be asked for, which a runner of before this never did.
async fn install(State(chat): State<Chat>, caller: Caller, Path(agent): Path<String>) -> Answer<(StatusCode, Json<tilee_workbench::Told>)> {
    let agent = known(&agent)?;
    of_the_person(&chat, &caller, agent).await?;
    let asked = Trigger::new(triggers::ProgramInstall { agent }).for_pages(json!({ "agent": agent })).wakes(Why::SignIn);
    let asked = chat.workspaces.ask(&caller.account, asked).await?;
    Ok((StatusCode::ACCEPTED, Json(tilee_workbench::Told { trigger: asked.id })))
}

/// Has it taken out of the workspace again, and the agent signed out before. While it is still fetched, that ends.
async fn remove(State(chat): State<Chat>, caller: Caller, Path(agent): Path<String>) -> Answer<(StatusCode, Json<tilee_workbench::Told>)> {
    let agent = known(&agent)?;
    if of_the_person(&chat, &caller, agent).await? {
        return Err(Refusal::conflict("comes_again", format!("the program of {} is being installed again after an update; remove it once it is there", agent.label())));
    }
    let asked = Trigger::new(triggers::ProgramRemove { agent }).for_pages(json!({ "agent": agent })).wakes(Why::SignOut);
    let asked = chat.workspaces.ask(&caller.account, asked).await?;
    Ok((StatusCode::ACCEPTED, Json(tilee_workbench::Told { trigger: asked.id })))
}

/// Refuses an agent whose program is not left to the person here, and answers whether it is just coming again.
async fn of_the_person(chat: &Chat, caller: &Caller, agent: Agent) -> Answer<bool> {
    let state = chat.kit.look(&caller.account, move |own| Ok(Report::of(own)?.get(agent).filter(|state| state.program.is_some()).map(report::State::comes_again)));
    state.await?.ok_or_else(|| Refusal::missing("unknown_program", format!("the program of {} is not one to install or remove in your workspace", agent.label())))
}

pub(super) fn known(agent: &str) -> Answer<Agent> {
    agent.parse().map_err(|_| Refusal::invalid("invalid_agent", names()))
}

/// The same, of an agent that a person signs in to.
fn with_sign_in(agent: &str) -> Answer<Agent> {
    let agent = known(agent)?;
    if agent.has_sign_in() {
        Ok(agent)
    } else {
        Err(Refusal::conflict("nobody_signs_in", "nobody signs in to the server's own AI: whoever runs the server decides who may use it"))
    }
}

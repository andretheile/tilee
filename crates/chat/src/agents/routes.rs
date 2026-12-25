//! What the page of the agents asks for, and their runner.

use std::collections::BTreeMap;
use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Json;
use axum::routing::{get, post, put};
use serde::Deserialize;
use serde_json::{Value, json};
use tilee_kit::live::Event;
use tilee_kit::{Answer, Caller, Refusal, Routes, Sent, Who};
use tilee_rules::agents::{Agent, StaySignedIn};
use tilee_workspaces::{Trigger, Why};

use super::access::Access;
use super::report::{Report, Reported};
use super::{Chosen, ChosenBy, names};
use crate::Chat;

/// The longest pause that ends by itself.
const PAUSE_HOURS: f64 = 24.0 * 30.0;

pub(crate) fn of(chat: &Chat) -> Routes {
    super::checks::routes(chat)
        .and(chat.signing.routes("/api/agents/logins", "/api/workspace/logins"))
        .at("/api/workspace/agents", Who::WORKSPACE, put(report).with_state(chat.clone()))
        .at("/api/workspace/agent-access", Who::WORKSPACE, get(access_there).with_state(chat.clone()))
        .at("/api/agents", Who::PERSON, get(all).with_state(chat.clone()))
        .at("/api/agents/active", Who::PERSON, put(choose).with_state(chat.clone()))
        .at("/api/agents/{agent}/login", Who::PERSON, post(sign_in).with_state(chat.clone()))
        .at("/api/agents/{agent}/logout", Who::PERSON, post(sign_out).with_state(chat.clone()))
        .at("/api/agents/{agent}/access", Who::PERSON, put(stay).with_state(chat.clone()))
        .at("/api/agents/{agent}/pause", Who::PERSON, post(pause).with_state(chat.clone()))
        .at("/api/agents/{agent}/resume", Who::PERSON, post(resume).with_state(chat.clone()))
}

async fn report(State(chat): State<Chat>, caller: Caller, sent: Sent) -> Answer<Json<Value>> {
    let reported: Reported = sent.json(64 * 1024).await?;
    let kit = chat.kit.clone();
    kit.change_as(&caller, move |own| chat.hears_of_agents(own, &Report::read(reported, own.now()))).await?;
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

async fn all(State(chat): State<Chat>, caller: Caller) -> Answer<Json<Value>> {
    let (workspaces, account) = (chat.workspaces.clone(), caller.account.clone());
    let workspace = chat.kit.look_at_all(move |everyone| workspaces.status(everyone, &account)).await?;
    let is_protected = chat.workbench.is_protected(&caller.account).await?;
    let going = chat.signing.now(&caller.account);
    let ended = chat.signing.last_end(&caller.account);
    let kit = chat.kit.clone();
    let look = kit.look(&caller.account, move |own| {
        let mut agents = BTreeMap::new();
        for (agent, state) in Report::of(own)?.agents() {
            let mut shown = json!(state);
            shown["access"] = json!(Access::of(own, agent)?.stand(own.now()));
            shown["separation"] = json!(chat.separation(own, agent, state)?);
            agents.insert(agent.as_str(), shown);
        }
        let (active, by) = Chosen::of(own)?.unzip();
        let mut answer = json!({ "separateUsers": is_protected, "agents": agents, "active": active, "activeChosenBy": by, "workspace": workspace, "login": going });
        // A page may not have heard it.
        if let Some(ended) = ended {
            answer["loginEnded"] = ended;
        }
        Ok(Json(answer))
    });
    look.await
}

#[derive(Deserialize)]
struct Choice {
    agent: String,
}

async fn choose(State(chat): State<Chat>, caller: Caller, sent: Sent) -> Answer<Json<Value>> {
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
        Ok(Json(json!({ "active": agent })))
    });
    change.await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Stay {
    stay_signed_in: StaySignedIn,
}

async fn stay(State(chat): State<Chat>, caller: Caller, Path(agent): Path<String>, sent: Sent) -> Answer<Json<Value>> {
    let agent = known(&agent)?;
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pause {
    /// None until it is resumed, which has to be said.
    #[serde(deserialize_with = "Option::deserialize")]
    hours: Option<f64>,
}

async fn pause(State(chat): State<Chat>, caller: Caller, Path(agent): Path<String>, sent: Sent) -> Answer<Json<Value>> {
    let agent = known(&agent)?;
    let Pause { hours } = sent.refused_as("invalid_pause").json(1024).await?;
    if hours.is_some_and(|hours| hours <= 0.0 || hours > PAUSE_HOURS) {
        return Err(Refusal::invalid("invalid_pause", r#"hours is more than 0 and at most 720, or null for "until resumed""#));
    }
    let change = move |access: &mut Access, _, now| {
        let until = hours.map(|hours| now + Duration::from_millis((hours * 3_600_000.0).round() as u64));
        access.pauses(until);
        // The runner ends what the agent does by itself.
        Trigger::new("pause").with("agent", agent).with("until", until)
    };
    changes(chat, caller, agent, change).await
}

async fn resume(State(chat): State<Chat>, caller: Caller, Path(agent): Path<String>) -> Answer<Json<Value>> {
    let agent = known(&agent)?;
    let change = move |access: &mut Access, _, _| {
        access.resumes();
        Trigger::new("resume").with("agent", agent)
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
) -> Answer<Json<Value>> {
    let kit = chat.kit.clone();
    let change = kit.change_as(&caller, move |own| {
        let state = Report::of(own)?.get(agent).filter(|state| state.installed).map(|state| state.signed_in);
        let mut access = Access::of(own, agent)?;
        let trigger = change(&mut access, state, own.now());
        own.put(&access)?;
        chat.tells_of(own, agent, trigger);
        chat.tell(own, Event::changed("agents"));
        Ok(Json(json!({ "access": access.stand(own.now()) })))
    });
    change.await
}

async fn sign_in(State(chat): State<Chat>, caller: Caller, Path(agent): Path<String>) -> Answer<(StatusCode, Json<Value>)> {
    let agent = known(&agent)?;
    let is_missing = chat.kit.look(&caller.account, move |own| Ok(Report::of(own)?.get(agent).is_some_and(|state| !state.installed)));
    if is_missing.await? {
        return Err(Refusal::conflict("not_installed", format!("{} is not installed in your workspace", agent.label())));
    }
    let signs = chat.clone();
    let id = chat.signing.begin(&caller.account, agent, move |own| signs.is_signed_in(own, agent)).await?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "login": id }))))
}

async fn sign_out(State(chat): State<Chat>, caller: Caller, Path(agent): Path<String>) -> Answer<(StatusCode, Json<Value>)> {
    let agent = known(&agent)?;
    let asked = chat.workspaces.ask(&caller.account, Trigger::new("logout").with("agent", agent).for_pages(json!({ "agent": agent })).wakes(Why::SignOut)).await?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "trigger": asked.id }))))
}

pub(super) fn known(agent: &str) -> Answer<Agent> {
    agent.parse().map_err(|_| Refusal::invalid("invalid_agent", names()))
}

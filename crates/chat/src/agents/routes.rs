//! What the page of the agents asks for, and their runner.

use std::collections::BTreeMap;
use std::time::Duration;

use axum::extract::{Path, State};
use axum::response::Json;
use axum::routing::{get, post, put};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tilee_kit::live::Event;
use tilee_kit::{Answer, Caller, Refusal, Routes, Sent, Who};
use tilee_rules::agents::{Agent, StaySignedIn};
use tilee_workspaces::Trigger;

use super::access::Access;
use super::report::{Report, Reported};
use super::{Chosen, ChosenBy, names};
use crate::Chat;

/// The longest pause that ends by itself.
const PAUSE_HOURS: f64 = 24.0 * 30.0;

pub(crate) fn of(chat: &Chat) -> Routes {
    Routes::new()
        .at("/api/workspace/agents", Who::WORKSPACE, put(report).with_state(chat.clone()))
        .at("/api/workspace/agent-access", Who::WORKSPACE, get(access_there).with_state(chat.clone()))
        .at("/api/agents", Who::PERSON, get(all).with_state(chat.clone()))
        .at("/api/agents/active", Who::PERSON, put(choose).with_state(chat.clone()))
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
    let look = chat.kit.look(&caller.account, move |own| {
        let mut agents = json!({});
        for (agent, state) in Report::of(own)?.agents() {
            agents[agent.as_str()] = json!(state);
            agents[agent.as_str()]["access"] = json!(Access::of(own, agent)?.stand(own.now()));
        }
        let (active, by) = Chosen::of(own)?.unzip();
        Ok(Json(json!({ "agents": agents, "active": active, "activeChosenBy": by, "workspace": workspace, "login": null })))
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
    let choices = StaySignedIn::ALL.map(|stay| json!(stay).to_string()).join(", ");
    let Stay { stay_signed_in } = read(sent, "invalid_access", &format!("staySignedIn is {choices}")).await?;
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
    let wrong = r#"hours is a number of hours, more than 0 and at most 720, or null for "until resumed""#;
    let Pause { hours } = read(sent, "invalid_pause", wrong).await?;
    if hours.is_some_and(|hours| hours <= 0.0 || hours > PAUSE_HOURS) {
        return Err(Refusal::invalid("invalid_pause", wrong));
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
        chat.tells_there(own, trigger);
        chat.tell(own, Event::changed("agents"));
        Ok(Json(json!({ "access": access.stand(own.now()) })))
    });
    change.await
}

fn known(agent: &str) -> Answer<Agent> {
    agent.parse().map_err(|_| Refusal::invalid("invalid_agent", names()))
}

/// Reads a body whose fault has a code of its own.
async fn read<T: DeserializeOwned>(sent: Sent, code: &str, wrong: &str) -> Answer<T> {
    let body: Value = sent.json(1024).await?;
    T::deserialize(body).map_err(|_| Refusal::invalid(code, wrong.to_owned()))
}

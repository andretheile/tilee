//! The settings page of the models and the internet.

use std::collections::BTreeMap;

use axum::extract::State;
use axum::response::Json;
use axum::routing::get;
use serde::{Deserialize, Deserializer};
use serde_json::{Map, Value, json};
use tilee_kit::{Account, Answer, Caller, Refusal, Routes, Sent, Who};
use tilee_rules::agents::{Agent, NoModelName};
use tilee_rules::internet::{Level, Site};

use super::{Choice, Internet, Kind, Kinds, Setting, all_chosen, efforts, models};
use crate::Chat;
use crate::agents::names;
use crate::heard::UpTo;

pub(crate) fn of(chat: &Chat) -> Routes {
    // No token changes how much of the internet a run has.
    Routes::new().at("/api/agents/models", Who::PERSON, get(read).put(change).with_state(chat.clone()))
}

async fn read(State(chat): State<Chat>, caller: Caller) -> Answer<Json<Value>> {
    let look = chat.kit.look(&caller.account, |own| {
        let choices = Agent::ALL.into_iter().map(|agent| Ok((agent.as_str(), json!({ "models": models(own, agent)?, "efforts": efforts(agent) }))));
        let defaults = Agent::ALL.map(|agent| (agent.as_str(), Kind::ALL.map(|kind| (kind, kind.default_of(agent))).into()));
        let Internet { assistant, routine, .. } = Internet::default();
        let mut settings = stand(own)?;
        settings["defaults"] = json!(BTreeMap::<_, Kinds>::from(defaults));
        settings["choices"] = json!(choices.collect::<Answer<BTreeMap<_, _>>>()?);
        settings["internetDefaults"] = json!({ "assistant": assistant, "routine": routine });
        Ok(Json(settings))
    });
    look.await
}

async fn change(State(chat): State<Chat>, caller: Caller, sent: Sent) -> Answer<Json<Value>> {
    let choice = Choice::read(sent.json(16 * 1024).await?)?;
    let kit = chat.kit.clone();
    let change = kit.change_as(&caller, move |own| {
        chat.chooses(own, choice)?;
        Ok(Json(stand(own)?))
    });
    change.await
}

/// What was chosen, for every agent there may be.
fn stand(own: &Account<'_>) -> Answer<Value> {
    let settings = Agent::ALL.into_iter().map(|agent| Ok((agent.as_str(), all_chosen(own, agent)?))).collect::<Answer<BTreeMap<_, _>>>()?;
    Ok(json!({ "settings": settings, "internet": Internet::of(own)? }))
}

/// The levels as they are sent. One that is there is a level, and never nothing.
#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Levels {
    #[serde(default, deserialize_with = "one")]
    assistant: Option<Level>,
    #[serde(default, deserialize_with = "one")]
    routine: Option<Level>,
}

fn one<'de, D: Deserializer<'de>>(level: D) -> Result<Option<Level>, D::Error> {
    Level::deserialize(level).map(Some)
}

impl Choice {
    /// `{ "agent", "builder", "assistant", "routine" }`, `{ "internet" }`, or both in one. A kind of run that is null goes
    /// back to its default.
    fn read(mut sent: Map<String, Value>) -> Answer<Self> {
        let mut choice = Self::default();
        if let Some(internet) = sent.remove("internet") {
            choice.reads_internet(internet)?;
            if sent.is_empty() {
                return Ok(choice);
            }
        }
        let agent = sent.remove("agent").as_ref().and_then(Value::as_str).and_then(|agent| agent.parse().ok());
        let agent: Agent = agent.ok_or_else(|| Refusal::invalid("invalid_agent", names()))?;
        let mut kinds = Kinds::new();
        for kind in Kind::ALL {
            if let Some(chosen) = sent.remove(kind.as_str()) {
                kinds.insert(kind, Setting::read(agent, kind, &chosen)?);
            }
        }
        if let Some(other) = sent.keys().next() {
            return Err(Refusal::invalid("invalid_body", format!("{other} is not a kind of run: builder, assistant or routine")));
        }
        choice.runs = Some((agent, kinds));
        Ok(choice)
    }

    fn reads_internet(&mut self, sent: Value) -> Answer<()> {
        let wrong = |error: serde_json::Error| Refusal::invalid("invalid_internet", format!("internet: {error}"));
        let mut sent: Map<String, Value> = serde_json::from_value(sent).map_err(wrong)?;
        if let Some(sites) = sent.remove("sites") {
            let wrong = |error: serde_json::Error| Refusal::invalid("invalid_site", format!("internet.sites: {error}"));
            let UpTo::<Site, { Site::MAX }>(listed) = serde_json::from_value(sites).map_err(wrong)?;
            let sites = self.sites.insert(Vec::new());
            for site in listed {
                if !sites.contains(&site) {
                    sites.push(site);
                }
            }
        }
        Levels { assistant: self.assistant, routine: self.routine } = serde_json::from_value(sent.into()).map_err(wrong)?;
        Ok(())
    }
}

impl Setting {
    pub(super) fn read(agent: Agent, kind: Kind, sent: &Value) -> Answer<Self> {
        let kind = kind.as_str();
        if !sent.is_null() && !sent.is_object() {
            return Err(Refusal::invalid("invalid_model", format!(r#"{kind} is {{ "model", "effort" }} or null"#)));
        }
        let model = match &sent["model"] {
            Value::Null => None,
            model => {
                let model = model.as_str().ok_or(NoModelName::Form).and_then(|name| agent.model(name));
                let no_name = |why| Refusal::invalid("invalid_model", format!("{kind}.model is not a model name for {}: {why}", agent.label()));
                Some(model.map_err(no_name)?.to_string())
            }
        };
        let effort = match &sent["effort"] {
            Value::Null => None,
            effort => {
                let known = efforts(agent);
                let effort = effort.as_str().filter(|effort| known.contains(effort));
                Some(effort.ok_or_else(|| Refusal::invalid("invalid_effort", format!("{kind}.effort is one of {}, or null", known.join(", "))))?.to_owned())
            }
        };
        Ok(Self { model, effort })
    }
}

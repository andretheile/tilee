//! The settings page of the models and the internet.

use std::collections::BTreeMap;

use axum::extract::State;
use axum::response::Json;
use schemars::{JsonSchema, Schema};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use tilee_kit::typed::{Body, get};
use tilee_kit::{Account, Answer, Caller, Refusal, Routes, Who};
use tilee_rules::agents::{Agent, NoModelName};
use tilee_rules::internet::{Level, Site};

use super::{Choice, Internet, Kind, Kinds, Listed, Setting, all_chosen, efforts};
use crate::Chat;
use crate::agents::names;
use crate::heard::UpTo;

pub(crate) fn of(chat: &Chat) -> Routes {
    // No token changes how much of the internet a run has.
    Routes::new().at("/api/agents/models", Who::PERSON, get(read).put(change).with_state(chat.clone()))
}

type OfAgents<T> = BTreeMap<&'static str, T>;

/// What was chosen, for every agent there may be.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ModelsChosen")]
struct Chosen {
    /// How much of the internet the runs of the assistant and of routines have.
    internet: Internet,
    #[schemars(with = "BTreeMap<Agent, Kinds>", transform = all_are_there)]
    settings: OfAgents<Kinds>,
}

/// The same, with what there is to choose from.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "Models")]
struct All {
    #[schemars(with = "BTreeMap<Agent, Choices>", transform = all_are_there)]
    choices: OfAgents<Choices>,
    #[schemars(with = "BTreeMap<Agent, Kinds>", transform = all_are_there)]
    defaults: OfAgents<Kinds>,
    internet: Internet,
    internet_defaults: Defaults,
    #[schemars(with = "BTreeMap<Agent, Kinds>", transform = all_are_there)]
    settings: OfAgents<Kinds>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ModelChoices")]
struct Choices {
    /// The levels at which it can think, the lowest first; none where its CLI has none.
    efforts: &'static [&'static str],
    /// Its person may type another name.
    models: Vec<String>,
}

/// The levels of who chose none.
#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct Defaults {
    assistant: Level,
    routine: Level,
}

/// Says of a map, and of those in it, that it has something for each of its names.
fn all_are_there(schema: &mut Schema) {
    let Some(named) = schema.get_mut("properties").and_then(Value::as_object_mut) else { return };
    let names = named.keys().cloned().collect::<Vec<_>>();
    named.values_mut().filter_map(|each| each.try_into().ok()).for_each(all_are_there);
    schema.insert("required".to_owned(), names.into());
}

async fn read(State(chat): State<Chat>, caller: Caller) -> Answer<Json<All>> {
    let look = chat.kit.look(&caller.account, |own| {
        let choices = Agent::ALL.into_iter().map(|agent| Ok((agent.as_str(), Choices { efforts: efforts(agent), models: Listed::of(own, agent)?.names })));
        let defaults = Agent::ALL.map(|agent| (agent.as_str(), Kind::ALL.map(|kind| (kind, kind.default_of(agent))).into()));
        let Internet { assistant, routine, .. } = Internet::default();
        let Chosen { internet, settings } = Chosen::of(own)?;
        Ok(Json(All { choices: choices.collect::<Answer<_>>()?, defaults: defaults.into(), internet, internet_defaults: Defaults { assistant, routine }, settings }))
    });
    look.await
}

async fn change(State(chat): State<Chat>, caller: Caller, sent: Body<Wanted>) -> Answer<Json<Chosen>> {
    let choice = Choice::read(sent.sent().json(16 * 1024).await?)?;
    let kit = chat.kit.clone();
    let change = kit.change_as(&caller, move |own| {
        chat.chooses(own, choice)?;
        Ok(Json(Chosen::of(own)?))
    });
    change.await
}

impl Chosen {
    fn of(own: &Account<'_>) -> Answer<Self> {
        let settings = Agent::ALL.into_iter().map(|agent| Ok((agent.as_str(), all_chosen(own, agent)?)));
        Ok(Self { internet: Internet::of(own)?, settings: settings.collect::<Answer<_>>()? })
    }
}

/// What a page sends to choose anew, as [`Choice::read`] reads it: some kinds of an agent's runs, how much of the internet
/// runs have, or both. All that it does not name stays.
#[derive(JsonSchema)]
#[expect(dead_code, reason = "it only says so to the page")]
#[schemars(rename = "ModelsChoice")]
struct Wanted {
    agent: Option<Agent>,
    /// Null goes back to the default.
    #[schemars(extend("null" = true))]
    builder: Option<WantedSetting>,
    #[schemars(extend("null" = true))]
    assistant: Option<WantedSetting>,
    #[schemars(extend("null" = true))]
    routine: Option<WantedSetting>,
    internet: Option<WantedInternet>,
}

#[derive(JsonSchema)]
#[expect(dead_code, reason = "it only says so to the page")]
#[schemars(rename = "RunSettingChoice")]
struct WantedSetting {
    #[schemars(extend("null" = true))]
    model: Option<String>,
    #[schemars(extend("null" = true))]
    effort: Option<String>,
}

#[derive(JsonSchema)]
#[expect(dead_code, reason = "it only says so to the page")]
#[schemars(rename = "InternetChoice")]
struct WantedInternet {
    assistant: Option<Level>,
    routine: Option<Level>,
    /// The whole list.
    sites: Option<Vec<String>>,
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
                let which = [&["null"], known].concat().join(", ");
                Some(effort.ok_or_else(|| Refusal::invalid("invalid_effort", format!("{kind}.effort is one of {which}")))?.to_owned())
            }
        };
        Ok(Self { model, effort })
    }
}

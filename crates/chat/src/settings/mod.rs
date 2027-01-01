//! What a person chose for the runs of their agents: the model, how hard it thinks, and how much of the internet it has.

mod proposal;
mod routes;

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tilee_kit::live::Event;
use tilee_kit::{Account, Answer, Own, Record, Refusal, Routes};
use tilee_rules::agents::Agent;
use tilee_rules::internet::{Level, Site};

use crate::Chat;
use crate::agents::Report;
use crate::conversation::Mode;
use crate::run::{Origin, Run};
pub(crate) use proposal::Name;

/// What the settings are asked for, by their person and by an agent.
pub(crate) fn routes(chat: &Chat) -> Routes {
    routes::of(chat).and(proposal::of(chat))
}

/// The model and the thinking level of a run; the agent's own where there is none.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "RunSetting")]
pub(crate) struct Setting {
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
}

/// A kind of run that is set by itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "RunKind")]
pub(crate) enum Kind {
    Builder,
    Assistant,
    Routine,
}

/// What was chosen for one agent.
#[derive(Serialize, Deserialize)]
pub(crate) struct Settings {
    pub agent: Agent,
    settings: Kinds,
}

type Kinds = BTreeMap<Kind, Setting>;

/// How much of the internet the agents' own tools for the web have. The builder always has all of it.
#[derive(Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "InternetSettings")]
pub(crate) struct Internet {
    pub assistant: Level,
    routine: Level,
    /// The sites for the level that has only some.
    pub sites: Vec<Site>,
}

/// What a person chooses anew. All that it does not name stays.
#[derive(Default)]
pub(crate) struct Choice {
    runs: Option<(Agent, Kinds)>,
    assistant: Option<Level>,
    routine: Option<Level>,
    sites: Option<Vec<Site>>,
}

impl Record for Settings {
    const KIND: &'static str = "agent-settings";

    fn id(&self) -> &str {
        self.agent.as_str()
    }
}

impl Record for Internet {
    const KIND: &'static str = "internet";

    fn id(&self) -> &str {
        ""
    }
}

impl Settings {
    /// The same without what this hub does not know, in whose place is what the agent has by itself.
    pub fn known(&self) -> Self {
        let known = self.settings.iter().map(|(kind, setting)| (*kind, Setting::read(self.agent, *kind, &json!(setting)).unwrap_or_default()));
        Self { agent: self.agent, settings: known.collect() }
    }
}

impl Default for Internet {
    fn default() -> Self {
        Self { assistant: Level::Search, routine: Level::Off, sites: Vec::new() }
    }
}

impl Internet {
    pub fn of(own: &Account<'_>) -> Answer<Self> {
        Ok(own.get("")?.unwrap_or_default())
    }
}

impl Kind {
    const ALL: [Self; 3] = [Self::Builder, Self::Assistant, Self::Routine];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Builder => "builder",
            Self::Assistant => "assistant",
            Self::Routine => "routine",
        }
    }

    pub fn of(run: &Run) -> Self {
        if run.origin == Origin::Routine { Self::Routine } else { run.conversation.mode().into() }
    }

    /// What such a run of the agent has where nothing was chosen. The largest model of Claude is used only by who picks it.
    pub(crate) fn default_of(self, agent: Agent) -> Setting {
        let model = match (agent, self) {
            (Agent::Claude, Self::Routine) => Some("haiku".to_owned()),
            (Agent::Claude, Self::Builder | Self::Assistant) => Some("opus".to_owned()),
            _ => None,
        };
        Setting { model, effort: None }
    }
}

impl From<Mode> for Kind {
    fn from(mode: Mode) -> Self {
        match mode {
            Mode::Builder => Self::Builder,
            Mode::Assistant => Self::Assistant,
        }
    }
}

impl Choice {
    /// How one kind of the agent's runs goes from now on.
    pub fn run(agent: Agent, kind: Kind, setting: Setting) -> Self {
        Self { runs: Some((agent, [(kind, setting)].into())), ..Self::default() }
    }

    /// How much of the internet the assistant has from now on.
    pub(crate) fn assistants_internet(level: Level) -> Self {
        Self { assistant: Some(level), ..Self::default() }
    }
}

impl Chat {
    pub(crate) fn chooses(&self, own: &Own<'_>, choice: Choice) -> Answer<()> {
        let Choice { runs, assistant, routine, sites } = choice;
        if let Some((agent, kinds)) = runs {
            for model in kinds.values().filter_map(|setting| setting.model.as_deref()).filter(|_| agent == Agent::Server) {
                let listed = Listed::of(own, agent)?.names;
                if !listed.iter().any(|listed| listed == model) {
                    return Err(Refusal::invalid("invalid_model", format!("this account may use these models of the server: {}", listed.join(", "))));
                }
            }
            let mut settings = all_chosen(own, agent)?;
            settings.extend(kinds);
            own.put(&Settings { agent, settings })?;
        }
        if assistant.is_some() || routine.is_some() || sites.is_some() {
            let before = Internet::of(own)?;
            let now = Internet { assistant: assistant.unwrap_or(before.assistant), routine: routine.unwrap_or(before.routine), sites: sites.unwrap_or(before.sites) };
            own.put(&now)?;
            if now.assistant != before.assistant {
                // What a check found of the web counts for the assistant's level.
                self.tell(own, Event::changed("agents"));
            }
        }
        self.tell(own, Event::changed("models"));
        Ok(())
    }
}

/// What was chosen for each kind of the agent's runs, which is nothing for most.
fn all_chosen(own: &Account<'_>, agent: Agent) -> Answer<Kinds> {
    let mut kinds: Kinds = Kind::ALL.map(|kind| (kind, Setting::default())).into();
    kinds.extend(own.get::<Settings>(agent.as_str())?.into_iter().flat_map(|chosen| chosen.settings));
    Ok(kinds)
}

/// What the person chose for such runs.
pub(crate) fn chosen(own: &Account<'_>, agent: Agent, kind: Kind) -> Answer<Setting> {
    Ok(all_chosen(own, agent)?.remove(&kind).unwrap_or_default())
}

/// What a run of this kind is started with.
pub(crate) fn setting(own: &Account<'_>, agent: Agent, kind: Kind) -> Answer<Setting> {
    let (chosen, default) = (chosen(own, agent, kind)?, kind.default_of(agent));
    Ok(Setting { model: chosen.model.or(default.model), effort: chosen.effort.or(default.effort) })
}

/// How much of the internet a run of this kind is started with, and the sites if it is only some; nothing for the
/// builder's. A routine may have a level of its own.
pub(crate) fn internet(own: &Account<'_>, kind: Kind, its_own: Option<Level>) -> Answer<Option<(Level, Option<Vec<Site>>)>> {
    let Internet { assistant, routine, sites } = Internet::of(own)?;
    let level = match kind {
        Kind::Builder => return Ok(None),
        Kind::Assistant => assistant,
        Kind::Routine => its_own.unwrap_or(routine),
    };
    Ok(Some((level, (level == Level::Sites).then_some(sites))))
}

/// The models of an agent to choose from.
#[derive(Default)]
pub(crate) struct Listed {
    /// By their own names, which the settings keep.
    pub names: Vec<String>,
    /// What an administrator calls some of them.
    titles: BTreeMap<String, String>,
}

impl Listed {
    /// First those that the agent's CLI listed for the account, then those that are known. The account may have others, so any
    /// other name can be typed too, but not for the server's own AI.
    pub fn of(own: &Account<'_>, agent: Agent) -> Answer<Self> {
        let mut listed = Report::of(own)?.get(agent).map(|state| Self { names: state.models.clone(), titles: state.titles.clone() }).unwrap_or_default();
        for model in known(agent) {
            if !listed.names.iter().any(|listed| listed == model) {
                listed.names.push((*model).to_owned());
            }
        }
        Ok(listed)
    }

    /// The one that such a run of the agent, whose models these are, has where nothing was chosen: of the server's the first. `None`
    /// where the agent decides.
    pub fn without_choice(&self, agent: Agent, kind: Kind) -> Option<String> {
        if agent == Agent::Server { self.names.first().cloned() } else { kind.default_of(agent).model }
    }

    /// What a model is called to its person.
    pub fn called<'a>(&'a self, name: &'a str) -> &'a str {
        self.titles.get(name).map_or(name, String::as_str)
    }

    /// The same of all.
    pub fn all_called(&self) -> Vec<&str> {
        self.names.iter().map(|name| self.called(name)).collect()
    }

    /// The name of the one that somebody means, by what it is called to them or by its own name.
    pub fn meant(&self, typed: &str) -> Option<&String> {
        let typed = typed.to_lowercase();
        self.names.iter().find(|name| [self.called(name), name].iter().any(|name| name.to_lowercase() == typed))
    }
}

/// Those that are known of an agent.
fn known(agent: Agent) -> &'static [&'static str] {
    match agent {
        Agent::Claude => &["opus", "sonnet", "haiku", "fable"],
        // The catalog of its version 1.0.116. With `auto` it chooses by itself.
        #[rustfmt::skip]
        Agent::Copilot => &[
            "auto", "claude-sonnet-5.5", "claude-sonnet-5", "claude-fable-5.2", "claude-fable-5.1", "claude-fable-5", "claude-opus-5.5",
            "claude-opus-4.8", "claude-opus-4.8-fast", "claude-sonnet-4.6", "claude-haiku-5.5", "claude-haiku-4.5", "gpt-6.2-sol",
            "gpt-6.2-astra", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-sol", "gpt-6-luna", "gpt-6-astra", "gpt-5.6-sol", "gpt-5.6-luna",
            "gpt-5.3-codex", "mai-code-2", "mai-code-2-flash", "mai-code-1.1-flash", "gemini-4-neon", "gemini-4-hydrogen", "gemini-4-carbon",
            "gemini-4-argon", "gemini-3.8-flash", "grok-4.7", "grok-4.6", "kimi-k3",
        ],
        Agent::Codex | Agent::Grok | Agent::Antigravity | Agent::Opencode | Agent::Server => &[],
    }
}

/// The thinking levels that the agent's CLI documents, the lowest first. A model may take only some of them, which the CLI
/// says then.
pub(crate) fn efforts(agent: Agent) -> &'static [&'static str] {
    match agent {
        Agent::Claude | Agent::Antigravity => &["low", "medium", "high", "xhigh", "max"],
        Agent::Codex => &["low", "medium", "high", "xhigh", "max", "ultra"],
        Agent::Grok | Agent::Copilot => &["none", "minimal", "low", "medium", "high", "xhigh", "max"],
        Agent::Opencode => &["minimal", "low", "medium", "high", "xhigh", "max"],
        // What a model does best is known to nobody here, as it may be any.
        Agent::Server => &[],
    }
}

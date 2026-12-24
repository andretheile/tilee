//! What a person chose for the runs of their agents: the model, how hard it thinks, and how much of the internet it has.

use serde::{Deserialize, Serialize};
use tilee_kit::{Account, Answer, Record};
use tilee_rules::agents::Agent;
use tilee_rules::internet::{Level, Site};

use crate::conversation::Mode;
use crate::run::{Origin, Run};

/// The model and the thinking level of a run; the agent's own where there is none.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct Setting {
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
}

/// A kind of run that is set by itself.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Kind {
    Builder,
    Assistant,
    Routine,
}

/// What was chosen for one agent.
#[derive(Serialize, Deserialize)]
struct Settings {
    agent: Agent,
    settings: Kinds,
}

#[derive(Default, Serialize, Deserialize)]
struct Kinds {
    builder: Setting,
    assistant: Setting,
    routine: Setting,
}

/// How much of the internet the agents' own tools for the web have. The builder always has all of it.
#[derive(Serialize, Deserialize)]
struct Internet {
    assistant: Level,
    routine: Level,
    /// The sites for the level that has only some.
    sites: Vec<Site>,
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

impl Default for Internet {
    fn default() -> Self {
        Self { assistant: Level::Search, routine: Level::Off, sites: Vec::new() }
    }
}

impl Kind {
    pub fn of(run: &Run) -> Self {
        match (run.origin, run.conversation.mode()) {
            (Origin::Routine, _) => Self::Routine,
            (Origin::Chat, Mode::Builder) => Self::Builder,
            (Origin::Chat, Mode::Assistant) => Self::Assistant,
        }
    }

    /// What such a run of the agent has where nothing was chosen. The largest model of Claude is used only by who picks it.
    fn default_of(self, agent: Agent) -> Setting {
        let model = match (agent, self) {
            (Agent::Claude, Self::Routine) => Some("haiku".to_owned()),
            (Agent::Claude, Self::Builder | Self::Assistant) => Some("opus".to_owned()),
            _ => None,
        };
        Setting { model, effort: None }
    }
}

/// What a run of this kind is started with.
pub(crate) fn setting(own: &Account<'_>, agent: Agent, kind: Kind) -> Answer<Setting> {
    let Kinds { builder, assistant, routine } = own.get::<Settings>(agent.as_str())?.map(|chosen| chosen.settings).unwrap_or_default();
    let chosen = match kind {
        Kind::Builder => builder,
        Kind::Assistant => assistant,
        Kind::Routine => routine,
    };
    let default = kind.default_of(agent);
    Ok(Setting { model: chosen.model.or(default.model), effort: chosen.effort.or(default.effort) })
}

/// How much of the internet a run of this kind is started with, and the sites if it is only some; nothing for the
/// builder's.
pub(crate) fn internet(own: &Account<'_>, kind: Kind) -> Answer<Option<(Level, Option<Vec<Site>>)>> {
    let Internet { assistant, routine, sites } = own.get::<Internet>("")?.unwrap_or_default();
    let level = match kind {
        Kind::Builder => return Ok(None),
        Kind::Assistant => assistant,
        Kind::Routine => routine,
    };
    Ok(Some((level, (level == Level::Sites).then_some(sites))))
}

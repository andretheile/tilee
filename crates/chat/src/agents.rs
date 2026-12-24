//! Which agent answers: the one that is chosen, if it is there, signed in and neither paused nor out of its time.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use tilee_kit::{Account, Answer, Record, Refusal, Time};
use tilee_rules::agents::Agent;
use tilee_rules::said::Sentence;
use tilee_rules::say;

/// Why no agent can take a run now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoAgent {
    /// None is chosen, or the chosen one is not installed.
    NoneChosen,
    SignedOut(Agent),
    /// The person chose how long it stays signed in, and that is over.
    TimeUp(Agent),
    Paused(Agent),
    /// It answers the chat because the chosen one was signed out. A routine waits until a person chose it.
    TookOver(Agent),
}

/// What the runner said last of the agents in the workspace.
#[derive(Serialize, Deserialize)]
struct Report {
    agents: BTreeMap<String, State>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct State {
    installed: bool,
    /// Nothing for one whose CLI cannot say it.
    signed_in: Option<bool>,
}

/// The agent that answers the chat. It may be one that is offered no more.
#[derive(Serialize, Deserialize)]
struct Chosen {
    agent: String,
    by: ChosenBy,
}

#[derive(PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum ChosenBy {
    User,
    /// It was the only one that was signed in.
    Only,
    Takeover,
}

/// What the person allows an agent.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Access {
    agent: String,
    signed_in_until: Option<Time>,
    paused: bool,
    /// Until it is ended, without one.
    paused_until: Option<Time>,
}

impl Record for Report {
    const KIND: &'static str = "agents-report";

    fn id(&self) -> &str {
        ""
    }
}

impl Record for Chosen {
    const KIND: &'static str = "agent-chosen";

    fn id(&self) -> &str {
        ""
    }
}

impl Record for Access {
    const KIND: &'static str = "agent-access";

    fn id(&self) -> &str {
        &self.agent
    }
}

/// The agent that a message goes to now.
pub(crate) fn for_chat(own: &Account<'_>) -> Answer<Result<Agent, NoAgent>> {
    Ok(ready(own)?.map(|(agent, _)| agent))
}

/// The agent that does a routine now.
pub(crate) fn for_routine(own: &Account<'_>) -> Answer<Result<Agent, NoAgent>> {
    Ok(ready(own)?.and_then(|(agent, by)| if by == ChosenBy::Takeover { Err(NoAgent::TookOver(agent)) } else { Ok(agent) }))
}

fn ready(own: &Account<'_>) -> Answer<Result<(Agent, ChosenBy), NoAgent>> {
    let chosen = own.get::<Chosen>("")?.and_then(|Chosen { agent, by }| Some((agent.parse::<Agent>().ok()?, by)));
    let Some((agent, by)) = chosen else { return Ok(Err(NoAgent::NoneChosen)) };
    let report = own.get::<Report>("")?;
    let Some(state) = report.as_ref().and_then(|report| report.agents.get(agent.as_str())).filter(|state| state.installed) else { return Ok(Err(NoAgent::NoneChosen)) };
    // The workspace signs one out whose time is up, so this is said before that it is signed out.
    if let Some(why) = held_back(own, agent)? {
        return Ok(Err(why));
    }
    Ok(if state.signed_in == Some(false) { Err(NoAgent::SignedOut(agent)) } else { Ok((agent, by)) })
}

/// Why nothing of the agent may begin now, whether it is there or not: it is paused, or its time is up.
pub(crate) fn held_back(own: &Account<'_>, agent: Agent) -> Answer<Option<NoAgent>> {
    let Some(access) = own.get::<Access>(agent.as_str())? else { return Ok(None) };
    if access.signed_in_until.is_some_and(|until| until <= own.now()) {
        return Ok(Some(NoAgent::TimeUp(agent)));
    }
    Ok((access.paused && access.paused_until.is_none_or(|until| until > own.now())).then_some(NoAgent::Paused(agent)))
}

impl NoAgent {
    pub(crate) fn sentence(self) -> Sentence {
        match self {
            Self::NoneChosen => Sentence::plain("connect an agent and choose it for the chat first"),
            Self::SignedOut(agent) => Sentence::plain(format!("sign in to {} again first", agent.label())),
            Self::TimeUp(agent) => say!("access.time_up", agent = agent.label()),
            Self::Paused(agent) => say!("access.paused", agent = agent.label()),
            Self::TookOver(agent) => say!("routine.took_over", agent = agent.label()),
        }
    }
}

/// As the chat refuses a message.
impl From<NoAgent> for Refusal {
    fn from(why: NoAgent) -> Self {
        let code = match why {
            NoAgent::NoneChosen => "no_active_agent",
            NoAgent::SignedOut(_) => "not_signed_in",
            NoAgent::TimeUp(_) | NoAgent::Paused(_) => "agent_unavailable",
            NoAgent::TookOver(_) => "agent_took_over",
        };
        let Sentence { text, said } = why.sentence();
        let refusal = Self::conflict(code, text);
        match said {
            Some(said) => refusal.saying(said),
            None => refusal,
        }
    }
}

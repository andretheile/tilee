//! Which agents there are in the workspace, which of them answers, and for how long each may.

mod access;
mod archived;
mod checks;
mod operator;
mod report;
mod routes;
mod server;
mod signing;

use std::sync::Arc;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_channels::{self as channels, Asker, TileChat};
use tilee_kit::live::Event;
use tilee_kit::{Account, Answer, Own, Record, Refusal};
use tilee_rules::agents::Agent;
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_rules::triggers::Logout;
use tilee_workspaces::{Outcome, Trigger};

use crate::conversation::Conversation;
use crate::message::Notice;
use crate::notices::{Entry, Facts};
use crate::{Chat, SignedIn};

use access::Access;
pub(crate) use archived::Archived;
pub(crate) use checks::Checks;
pub use operator::commands;
use report::State;
pub(crate) use report::{Moment, Report};

pub(crate) use routes::of as routes;
pub(crate) use signing::SignIns;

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

/// The agent that answers the chat. It may be one that is offered no more.
#[derive(Serialize, Deserialize)]
struct Chosen {
    agent: String,
    by: ChosenBy,
}

/// How the agent that answers the chat was chosen.
#[derive(Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "kebab-case")]
#[schemars(rename = "AgentChosenBy")]
pub(crate) enum ChosenBy {
    User,
    /// It was the only one that was signed in.
    Only,
    /// The one before it was signed out, and this was the only other.
    Takeover,
}

impl Record for Chosen {
    const KIND: &'static str = "agent-chosen";

    fn id(&self) -> &str {
        ""
    }
}

impl Chosen {
    fn of(own: &Account<'_>) -> Answer<Option<(Agent, ChosenBy)>> {
        Ok(own.get::<Self>("")?.and_then(|Self { agent, by }| Some((agent.parse().ok()?, by))))
    }

    fn is(own: &Own<'_>, agent: Agent, by: ChosenBy) -> Answer<()> {
        Ok(own.put(&Self { agent: agent.to_string(), by })?)
    }
}

/// How many days before a sign-in ends its person hears of it.
const ENDS: i64 = 3;

impl Chat {
    /// Has the account's workspace sign out all agents that are signed in, and returns once it did or went away. One that
    /// is not there, or sleeps, is not asked.
    pub async fn signs_out(&self, account: &str) -> Answer<()> {
        let signed_in = self
            .kit
            .look(account, |own| Ok(Report::of(own)?.agents().filter(|(agent, state)| agent.has_sign_in() && state.is_signed_in()).map(|(agent, _)| agent).collect::<Vec<_>>()));
        let mut asked = Vec::new();
        for agent in signed_in.await? {
            // It went away.
            let Ok(one) = self.workspaces.ask(account, Trigger::new(Logout { agent })).await else { break };
            self.kit.log.info("account.logout", &[("account", &format_args!("@{account}")), ("agent", &agent)]);
            asked.push(one);
        }
        for one in asked {
            one.outcome().await;
        }
        Ok(())
    }

    /// The sign-ins of an account that ended or will soon, for its person's notices.
    pub(crate) async fn ending_sign_ins(&self, asker: &Asker) -> Answer<Vec<Entry>> {
        let ending = self.kit.look(&asker.account, |own| {
            let now = own.now();
            let ends = |(agent, state): (Agent, &State)| {
                let ends = state.expires_at.as_ref().filter(|_| state.installed && state.signed_in != Some(false))?;
                let at = Some(ends.time()).filter(|at| at.days_before(ENDS) <= now)?;
                let facts = Facts::SignIn { agent, expires_at: ends, ended: at <= now };
                Some(channels::Notice::waiting(format!("signin:{agent}:{ends}"), &facts).at(at))
            };
            Ok(Report::of(own)?.agents().filter_map(ends).collect())
        });
        ending.await
    }

    /// Keeps what the runner says of its agents, and does what follows from it: the time of one that signed in begins, one
    /// that signed out is forgotten by the chat, and the only one that is signed in answers.
    pub(crate) fn hears_of_agents(&self, own: &Own<'_>, report: Report) -> Answer<()> {
        let before = Report::of(own)?;
        let report = &report.still_as(&before);
        let models = |of: &Report| of.agents().filter(|(_, state)| !state.models.is_empty()).map(|(agent, state)| (agent, state.models.clone())).collect::<Vec<_>>();
        let has_other_models = models(&before) != models(report);
        own.put(report)?;
        let mut is_new = !report.is_like(&before);
        for (agent, state) in report.agents() {
            let was_signed_in = before.get(agent).is_some_and(|state| state.signed_in == Some(true));
            if state.is_signed_in() && !was_signed_in {
                self.is_news(own, SignedIn { account: own.id().into(), agent, on_page: false });
            }
            if !agent.has_sign_in() {
                continue;
            }
            let mut access = Access::of(own, agent)?;
            match state.signed_in {
                // It signed in without the hub, which may have been away: its time runs from now, and not from when the
                // runner saw it.
                Some(true) if !access.is_signed_in() => {
                    access.signs_in(own.now());
                    self.sets(own, &access)?;
                }
                Some(false) if access.signs_out(own.now()) || was_signed_in => {
                    self.sets(own, &access)?;
                    // Whoever signs in next begins anew.
                    if Chosen::of(own)?.is_some_and(|(chosen, _)| chosen == agent) {
                        for conversation in conversations(own)? {
                            self.start_anew(own, conversation)?;
                        }
                    }
                }
                _ => continue,
            }
            is_new = true;
        }
        is_new |= self.chooses_the_only_one(own, report, &before)?;
        if is_new {
            self.tell(own, Event::changed("agents"));
            // That a sign-in ends soon, or ended, is among them.
            self.tell(own, Event::changed("notices"));
        }
        if has_other_models {
            self.tell(own, Event::changed("models"));
        }
        Ok(())
    }

    /// Has the one agent that is signed in answer, where none was chosen or the chosen one is known to be signed out. An
    /// agent that cannot say it is never taken so, and stays when its person chose it. The server's own AI answers where
    /// nobody is signed in to another, and until somebody is, unless its person chose it.
    fn chooses_the_only_one(&self, own: &Own<'_>, report: &Report, before: &Report) -> Answer<bool> {
        let is_there = |agent: Agent| report.get(agent).is_some_and(State::is_signed_in);
        let mut signed_in = Agent::ALL.into_iter().filter(|agent| agent.has_sign_in() && is_there(*agent));
        let only = match (signed_in.next(), signed_in.next()) {
            (Some(only), None) => only,
            (None, _) if is_there(Agent::Server) => Agent::Server,
            _ => return Ok(false),
        };
        let mut from = None;
        if let Some((chosen, by)) = Chosen::of(own)? {
            let cannot_say = report.get(chosen).is_some_and(|state| state.installed && state.signed_in.is_none());
            if chosen == only || cannot_say || (is_there(chosen) && by == ChosenBy::User) {
                return Ok(false);
            }
            from = Some(chosen).filter(|agent| !is_there(*agent) && before.get(*agent).is_some_and(|state| state.signed_in == Some(true)));
        }
        Chosen::is(own, only, if from.is_some() { ChosenBy::Takeover } else { ChosenBy::Only })?;
        if let Some(from) = from {
            let says = || match from {
                Agent::Server => say!("chat.server_ai_gone", agent = only.label()),
                from => say!("chat.took_over", agent = only.label(), from = from.label()),
            };
            for conversation in conversations(own)? {
                self.notice(own, conversation, Notice::Agent, says())?;
            }
        }
        Ok(true)
    }

    /// Keeps what an agent may, and tells the runner.
    fn sets(&self, own: &Own<'_>, access: &Access) -> Answer<()> {
        own.put(access)?;
        self.tells_of(own, access.agent, access.set());
        Ok(())
    }

    /// Tells the runner what an agent may, as it changed. A runner that is not there asks for all of it when it connects, so
    /// it is only written down when this one does not do it.
    fn tells_of(&self, own: &Own<'_>, agent: Agent, trigger: Trigger) {
        let (chat, account, what) = (self.clone(), own.id().to_owned(), trigger.kind());
        own.after(move || {
            let kit = Arc::clone(&chat.kit);
            kit.work.begin(async move {
                let Ok(asked) = chat.workspaces.ask(&account, trigger).await else { return };
                asked.then(async move |Outcome { ok, message, timed_out, .. }| {
                    if !ok || timed_out {
                        let why = if message.text.is_empty() { "not answered" } else { &message.text };
                        chat.kit.log.warn(what, &[("account", &format_args!("@{account}")), ("agent", &agent), ("why", &why)]);
                    }
                });
            });
        });
    }
}

/// All conversations of the account.
fn conversations(own: &Account<'_>) -> Answer<impl Iterator<Item = Conversation> + use<>> {
    let of_tiles = own.all::<TileChat>()?.into_iter().map(|chat| Conversation::Tile(chat.tile));
    Ok([Conversation::Assistant, Conversation::Builder].into_iter().chain(of_tiles))
}

/// Which agents there are, for whoever named another.
pub(crate) fn names() -> String {
    let [first @ .., last] = Agent::ALL.map(|agent| format!("\"{agent}\""));
    format!("agents are {} and {last}", first.join(", "))
}

/// The agent that was chosen for the chat, whether it can answer now or not.
pub(crate) fn chosen_agent(own: &Account<'_>) -> Answer<Option<Agent>> {
    Ok(Chosen::of(own)?.map(|(agent, _)| agent))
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
    let Some((agent, by)) = Chosen::of(own)? else { return Ok(Err(NoAgent::NoneChosen)) };
    let report = Report::of(own)?;
    let Some(state) = report.get(agent).filter(|state| state.installed) else { return Ok(Err(NoAgent::NoneChosen)) };
    // The workspace signs one out whose time is up, so this is said before that it is signed out.
    if let Some(why) = held_back(own, agent)? {
        return Ok(Err(why));
    }
    Ok(if state.signed_in == Some(false) { Err(NoAgent::SignedOut(agent)) } else { Ok((agent, by)) })
}

/// Why nothing of the agent may begin now, whether it is there or not: it is paused, or its time is up.
pub(crate) fn held_back(own: &Account<'_>, agent: Agent) -> Answer<Option<NoAgent>> {
    Ok(Access::of(own, agent)?.holds_back(own.now()))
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

//! The first visit of an account that has a workspace of the server's: its person sees how far that is, and chooses the AI
//! that is to work there, or goes on without one. Once they have signed in to one, or the server's own is there for them, it
//! is over, and they are greeted. An account that was made in another way has none.

use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;
use rusqlite::{OptionalExtension as _, params};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_chat::{Chat, SignedIn, Wrote};
use tilee_kit::live::{Event, Topic};
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::typed::{Body, get};
use tilee_kit::{Answer, Caller, Everyone, Kit, Refusal, Routes, Who};
use tilee_model::ComputerChanged;
use tilee_rules::agents::{Agent, ServedName};
use tilee_workspaces::{Setup, SetupChanged, Workspaces};

use crate::entry::{Entry, not_signed_in};
use crate::invitations::tell_operators;

const BODY: usize = 1024;

/// The agents that somebody can sign in to from the page, which is what the first visit leads to. The server's own AI is one
/// more, where the server has one.
const OFFERED: [Agent; 6] = [Agent::Claude, Agent::Codex, Agent::Copilot, Agent::Antigravity, Agent::Grok, Agent::Opencode];

/// Where an account is with its first visit.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "FirstVisitState")]
pub(crate) enum Stage {
    /// Its person has not signed in to an agent yet, nor said that they go on without.
    Agent,
    Done,
}

/// The first visit as the page shows it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "FirstVisit")]
struct Visit {
    state: Stage,
    /// The one that its person chose.
    agent: Option<Agent>,
    /// Those to choose from, as far as they are known before the workspace says which it has: the server's own first.
    agents: Vec<Agent>,
    /// They went on without one.
    skipped: bool,
    /// Its person has said nothing in the chat yet.
    first: bool,
    /// The name of the server's own model, where they may use it. Then its AI is one to choose.
    #[serde(skip_serializing_if = "Option::is_none")]
    server_model: Option<ServedName>,
    /// The computer that has it still gets it for the first time.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[schemars(extend("default" = false))]
    server_model_comes: bool,
    workspace: Setup,
}

struct FirstVisits {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    chat: Chat,
    /// Those of [`OFFERED`] that the workspaces which this server makes have.
    there: Vec<Agent>,
}

/// What somebody chose.
#[derive(Deserialize, JsonSchema)]
#[serde(untagged, deny_unknown_fields)]
#[schemars(rename = "FirstVisitChoice")]
enum Choice {
    Agent {
        #[schemars(with = "Agent")]
        agent: Value,
    },
    Without {
        #[schemars(extend("const" = true))]
        skip: bool,
    },
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "FirstVisitChosen")]
struct Chosen {
    onboarding: Visit,
}

/// `/api/onboarding`
pub(crate) fn routes(entry: &Entry, workspaces: &Workspaces, chat: &Chat, env: &Env) -> Result<Routes, Wrong> {
    let all = Arc::new(FirstVisits { kit: Arc::clone(&entry.kit), workspaces: workspaces.clone(), chat: chat.clone(), there: there(env)? });
    let (changes, signs_in, writes, comes) = (Arc::clone(&all), Arc::clone(&all), Arc::clone(&all), Arc::clone(&all));
    all.kit.on(move |changed: &SetupChanged| changes.tell_again(&changed.account));
    all.kit.on(move |news: &SignedIn| signs_in.kit.work.begin(Arc::clone(&signs_in).is_signed_in(news.clone())));
    all.kit.on(move |news: &Wrote| writes.has_written(&news.account));
    all.kit.on(move |changed: &ComputerChanged| {
        if changed.other_model {
            comes.tell_all_again();
        }
    });
    Ok(Routes::new().at("/api/onboarding", Who::PERSON, get(FirstVisits::show).put(FirstVisits::choose).with_state(all)))
}

/// `WORKSPACE_AGENTS`: what `scripts/up` found in the image for workspaces. One that does not say it has all of them.
fn there(env: &Env) -> Result<Vec<Agent>, Wrong> {
    let Some(named) = env.get("WORKSPACE_AGENTS") else { return Ok(OFFERED.to_vec()) };
    let named = named.split(',').map(|name| name.trim().parse::<Agent>()).collect::<Result<Vec<_>, _>>();
    let named = named.map_err(|_| Wrong("WORKSPACE_AGENTS must be names of agents, separated by commas; scripts/up sets it, leave it out of .env".into()))?;
    Ok(OFFERED.into_iter().filter(|agent| named.contains(agent)).collect())
}

/// Where this account is with its first visit.
pub(crate) fn stage(everyone: &Everyone<'_>, account: &str) -> Answer<Stage> {
    let is_ahead = everyone.db().prepare_cached("SELECT 1 FROM onboarding WHERE user_id = ? AND state = 'agent'")?.exists([account])?;
    Ok(if is_ahead { Stage::Agent } else { Stage::Done })
}

impl FirstVisits {
    async fn show(State(this): State<Arc<Self>>, caller: Caller) -> Answer<Json<Visit>> {
        Arc::clone(&this.kit).look_at_all(move |everyone| this.of(everyone, &caller.account)).await.map(Json)
    }

    async fn choose(State(this): State<Arc<Self>>, caller: Caller, sent: Body<Choice>) -> Answer<Json<Chosen>> {
        let sent = sent.any_json(BODY).await?;
        let wrong = || Refusal::invalid("invalid_body", "the body is { \"agent\": \"<name>\" } or { \"skip\": true }");
        let agent = match serde_json::from_value(sent).map_err(|_| wrong())? {
            Choice::Agent { agent } => Some(this.offered(&agent)?),
            Choice::Without { skip: true } => None,
            Choice::Without { .. } => return Err(wrong()),
        };
        let (chooses, account) = (Arc::clone(&this), Arc::clone(&caller.account));
        let choose = this.kit.change_all(move |everyone| {
            let this = chooses;
            caller.still(everyone)?;
            if agent == Some(Agent::Server) && this.chat.model_for(everyone, &caller.account)?.is_none() {
                return Err(Refusal::forbidden("model_not_yours", "whoever runs this server does not let this account use its AI"));
            }
            let (account, state) = (&*caller.account, if agent.is_some() { "agent" } else { "done" });
            let mut choose = everyone.db().prepare_cached("UPDATE onboarding SET agent = ?2, state = ?3, skipped = ?2 IS NULL WHERE user_id = ?1 AND state = 'agent'")?;
            if choose.execute(params![account, agent.map(Agent::as_str), state])? == 0 {
                return Err(Refusal::conflict("onboarding_done", "the first visit is over already"));
            }
            Ok(Chosen { onboarding: this.tells(everyone, &caller.account)? })
        });
        let chosen = choose.await?;
        // It may be there since before it was chosen. Nobody signs in to it, so there is no other word on that.
        if agent == Some(Agent::Server) && this.chat.has_server_ai(&account).await? {
            this.kit.work.begin(Arc::clone(&this).is_signed_in(SignedIn { account, agent: Agent::Server, on_page: false }));
        }
        Ok(Json(chosen))
    }

    /// The one that is named, if somebody can choose it here.
    fn offered(&self, named: &Value) -> Answer<Agent> {
        let mut offered = OFFERED.to_vec();
        offered.extend(self.chat.model_name().map(|_| Agent::Server));
        let names = || offered.iter().map(|agent| format!("\"{agent}\" ({})", agent.label())).collect::<Vec<_>>().join(", ");
        let agent = named.as_str().and_then(|name| name.parse().ok()).filter(|agent| offered.contains(agent));
        agent.ok_or_else(|| Refusal::invalid("invalid_agent", format!("the AI to choose is one of {}", names())))
    }

    fn of(&self, everyone: &Everyone<'_>, account: &str) -> Answer<Visit> {
        let profile = everyone.account(account)?.ok_or_else(not_signed_in)?;
        let workspace = self.workspaces.setup(everyone, &profile)?;
        let mut kept = everyone.db().prepare_cached("SELECT agent, skipped, first_message_at IS NULL FROM onboarding WHERE user_id = ?")?;
        let kept = kept.query_one([account], |row| Ok((row.get::<_, Option<String>>(0)?, row.get(1)?, row.get(2)?))).optional()?;
        let (agent, skipped, first) = kept.unwrap_or_default();
        let server_model = self.chat.model_for(everyone, account)?;
        let agents = server_model.iter().map(|_| Agent::Server).chain(self.there.iter().copied()).collect();
        let server_model_comes = server_model.is_some() && self.chat.model_comes();
        let agent = agent.and_then(|agent| agent.parse().ok());
        Ok(Visit { state: stage(everyone, account)?, agent, agents, skipped, first, server_model, server_model_comes, workspace })
    }

    /// Tells the account's pages how it is once the change is made.
    fn tells(&self, everyone: &Everyone<'_>, account: &Arc<str>) -> Answer<Visit> {
        let visit = self.of(everyone, account)?;
        let (live, pages, event) = (self.kit.live.clone(), Topic::Account(Arc::clone(account)), Event::new("onboarding", &visit));
        everyone.after(move || live.tell(&pages, &event));
        Ok(visit)
    }

    /// An agent works for the account now. If its person just signed in to it themselves, or it is the server's and they chose
    /// that, it is the end of their first visit, and it greets them, unless it is not to build for them.
    async fn is_signed_in(self: Arc<Self>, SignedIn { account, agent, on_page }: SignedIn) {
        let (this, person) = (Arc::clone(&self), Arc::clone(&account));
        let ends = self.kit.change_all(move |everyone| {
            let (db, now) = (everyone.db(), everyone.now().to_string());
            // The administrators see whether an account ever had an agent. One without a first visit has one that is over.
            let mut first = db.prepare_cached(
                "INSERT INTO onboarding (user_id, state, first_message_at, connected_at, created_at) SELECT id, 'done', ?2, ?2, created_at FROM users WHERE id = ?1
                 ON CONFLICT (user_id) DO UPDATE SET connected_at = excluded.connected_at WHERE connected_at IS NULL",
            )?;
            if first.execute([&*person, &*now])? > 0 {
                let live = this.kit.live.clone();
                everyone.after(move || tell_operators(&live));
            }
            let mut end = db.prepare_cached("UPDATE onboarding SET state = 'done', agent = ?2, greeted = 1 WHERE user_id = ?1 AND state = 'agent' AND (?3 OR agent = ?2)")?;
            let is_theirs = on_page || agent == Agent::Server;
            if !is_theirs || end.execute(params![&*person, agent.as_str(), on_page])? == 0 {
                return Ok(false);
            }
            this.tells(everyone, &person)?;
            Ok(everyone.choices(&person)?.is_some_and(|choices| choices.builder))
        });
        let greets = async {
            if ends.await? {
                let chat = self.chat.clone();
                self.kit.change(&account, move |own| chat.welcomes(own, agent)).await?;
            }
            Ok::<_, Refusal>(())
        };
        if let Err(error) = greets.await {
            self.kit.log.warn("first-visit.failed", &[("account", &format_args!("@{account}")), ("error", &error)]);
        }
    }

    /// Their first message: from now on not everything is new to them.
    fn has_written(self: &Arc<Self>, account: &Arc<str>) {
        let (this, account) = (Arc::clone(self), Arc::clone(account));
        drop(self.kit.change_all(move |everyone| {
            let mut first = everyone.db().prepare_cached("UPDATE onboarding SET first_message_at = ? WHERE user_id = ? AND first_message_at IS NULL")?;
            if first.execute([&*everyone.now().to_string(), &*account])? > 0 {
                this.tells(everyone, &account)?;
            }
            Ok(())
        }));
    }

    /// The server has an AI of its own now, or none any more: whoever is asked just now which one they use sees it.
    fn tell_all_again(self: &Arc<Self>) {
        let this = Arc::clone(self);
        self.kit.work.begin(async move {
            let asked = this.kit.look_at_all(|everyone| {
                let mut asked = everyone.db().prepare_cached("SELECT user_id FROM onboarding WHERE state = 'agent'")?;
                Ok(asked.query_map([], |row| row.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?)
            });
            for account in asked.await.unwrap_or_default() {
                this.tell_again(&account.into());
            }
        });
    }

    /// Tells the account's pages how it is now: its workspace is on its way, or there.
    fn tell_again(self: &Arc<Self>, account: &Arc<str>) {
        let (this, account) = (Arc::clone(self), Arc::clone(account));
        drop(self.kit.look_at_all(move |everyone| {
            // It may be gone meanwhile.
            if everyone.account(&account)?.is_some() {
                let visit = this.of(everyone, &account)?;
                this.kit.live.tell(&Topic::Account(account), &Event::new("onboarding", &visit));
            }
            Ok(())
        }));
    }
}

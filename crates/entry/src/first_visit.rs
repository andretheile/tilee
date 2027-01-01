//! The first visit of an account that has a workspace of the server's: its person sees how far that is, and chooses the AI
//! that is to work there, or goes on without one. Where the server has an AI of its own that they may use, it is that one
//! without a question: they connect another in the settings if they like. Once they have signed in to one, or the server's own
//! is there for them, it is over, and they are greeted. An account that was made in another way has none.
//!
//! Whoever was invited while the server was the plain chat alone (`BOARDS=off`) has theirs put off. Once there are boards, it
//! begins when they open their own, and their workspace is made only then: whoever goes on with the chat alone never needs one.

use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;
use rusqlite::{OptionalExtension as _, params};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_chat::{Chat, SignedIn, Wrote};
use tilee_kit::live::{Event, Topic};
use tilee_kit::typed::{Body, get};
use tilee_kit::{Answer, Caller, Everyone, Kit, Refusal, Routes, Who};
use tilee_model::{Models, OfferChanged, Offers};
use tilee_rules::agents::Agent;
use tilee_storage::WorkspaceMode;
use tilee_workspaces::{Setup, SetupChanged, Workspaces};

use crate::entry::{Entry, not_signed_in};
use crate::invitations::tell_operators;

const BODY: usize = 1024;

/// The agents that somebody can sign in to from the page, which is what the first visit leads to. The server's own AI is one
/// more, for whoever may use one of its models.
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
    /// The one that its person chose, or the server's own where they have not chosen and may use it.
    agent: Option<Agent>,
    /// They went on without one.
    skipped: bool,
    /// Its person has said nothing in the chat yet.
    first: bool,
    /// The server's own models that they may use. With any, its AI is one to choose.
    server_ai: Offers,
    workspace: Setup,
}

struct FirstVisits {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    models: Models,
    chat: Chat,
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
pub(crate) fn routes(entry: &Entry, workspaces: &Workspaces, chat: &Chat) -> Routes {
    let all = Arc::new(FirstVisits { kit: Arc::clone(&entry.kit), workspaces: workspaces.clone(), models: entry.models.clone(), chat: chat.clone() });
    let (changes, signs_in, writes, offers) = (Arc::clone(&all), Arc::clone(&all), Arc::clone(&all), Arc::clone(&all));
    all.kit.on(move |changed: &SetupChanged| changes.tell_again(&changed.account));
    all.kit.on(move |news: &SignedIn| signs_in.kit.work.begin(Arc::clone(&signs_in).is_signed_in(news.clone())));
    all.kit.on(move |news: &Wrote| writes.has_written(&news.account));
    all.kit.on(move |changed: &OfferChanged| offers.is_offered_anew(changed.accounts.clone()));
    Routes::new().at("/api/onboarding", Who::PERSON, get(FirstVisits::show).put(FirstVisits::choose).with_state(all))
}

/// The first visit of a new account is for when the server has boards.
pub(crate) fn put_off(everyone: &Everyone<'_>, account: &str) -> Answer<()> {
    everyone.db().execute("INSERT INTO onboarding (user_id, state, created_at) VALUES (?, 'later', ?)", params![account, everyone.now().to_string()])?;
    Ok(())
}

fn is_put_off(everyone: &Everyone<'_>, account: &str) -> Answer<bool> {
    Ok(everyone.db().prepare_cached("SELECT 1 FROM onboarding WHERE user_id = ? AND state = 'later'")?.exists([account])?)
}

/// Where this account is with its first visit. One that is put off has not begun.
pub(crate) fn stage(everyone: &Everyone<'_>, account: &str) -> Answer<Stage> {
    let is_ahead = everyone.db().prepare_cached("SELECT 1 FROM onboarding WHERE user_id = ? AND state = 'agent'")?.exists([account])?;
    Ok(if is_ahead { Stage::Agent } else { Stage::Done })
}

impl FirstVisits {
    async fn show(State(this): State<Arc<Self>>, caller: Caller) -> Answer<Json<Visit>> {
        let (looks, account) = (Arc::clone(&this), Arc::clone(&caller.account));
        let asked = Arc::clone(&account);
        let (mut visit, is_put_off) = this.kit.look_at_all(move |everyone| Ok((looks.of(everyone, &asked)?, is_put_off(everyone, &asked)?))).await?;
        if is_put_off && this.workspaces.making().for_the_invited() {
            let begins = Arc::clone(&this);
            visit = this.kit.change_all(move |everyone| begins.begins(everyone, &caller)).await?;
        }
        if visit.state == Stage::Agent && visit.agent == Some(Agent::Server) {
            this.ends_if_there(account).await?;
        }
        Ok(Json(visit))
    }

    async fn choose(State(this): State<Arc<Self>>, caller: Caller, sent: Body<Choice>) -> Answer<Json<Chosen>> {
        let sent = sent.any_json(BODY).await?;
        let wrong = || Refusal::invalid("invalid_body", "the body is { \"agent\": \"<name>\" } or { \"skip\": true }");
        let agent = match serde_json::from_value(sent).map_err(|_| wrong())? {
            Choice::Agent { agent } => Some(offered(&agent)?),
            Choice::Without { skip: true } => None,
            Choice::Without { .. } => return Err(wrong()),
        };
        let (chooses, account) = (Arc::clone(&this), Arc::clone(&caller.account));
        let choose = this.kit.change_all(move |everyone| {
            let this = chooses;
            caller.still(everyone)?;
            if agent == Some(Agent::Server) {
                this.models.offered(everyone, &caller.account, None)?;
            }
            let (account, state) = (&*caller.account, if agent.is_some() { "agent" } else { "done" });
            let mut choose = everyone.db().prepare_cached("UPDATE onboarding SET agent = ?2, state = ?3, skipped = ?2 IS NULL WHERE user_id = ?1 AND state = 'agent'")?;
            if choose.execute(params![account, agent.map(Agent::as_str), state])? == 0 {
                return Err(Refusal::conflict("onboarding_done", "the first visit is over already"));
            }
            Ok(Chosen { onboarding: this.tells(everyone, &caller.account)? })
        });
        let chosen = choose.await?;
        if agent == Some(Agent::Server) {
            this.ends_if_there(account).await?;
        }
        Ok(Json(chosen))
    }

    /// The server's own AI may be there since before it was the one. Nobody signs in to it, so there is no other word on that.
    async fn ends_if_there(self: Arc<Self>, account: Arc<str>) -> Answer<()> {
        if self.chat.has_server_ai(&account).await? {
            self.kit.work.begin(Arc::clone(&self).is_signed_in(SignedIn { account, agent: Agent::Server, on_page: false }));
        }
        Ok(())
    }

    /// Somebody whose first visit was put off opens their board. It begins with a workspace for them: while the server has no
    /// place for one it stays put off, and they have their board on the hub until then.
    fn begins(&self, everyone: &Everyone<'_>, caller: &Caller) -> Answer<Visit> {
        caller.still(everyone)?;
        let person = everyone.account(&caller.account)?.ok_or_else(not_signed_in)?;
        // They may have connected one of their own meanwhile.
        let state = if person.workspace_mode != WorkspaceMode::Hub {
            Some("done")
        } else if self.workspaces.give(everyone, &person)? {
            Some("agent")
        } else {
            None
        };
        if let Some(state) = state {
            everyone.db().execute("UPDATE onboarding SET state = ? WHERE user_id = ? AND state = 'later'", [state, &person.id])?;
            let live = self.kit.live.clone();
            everyone.after(move || tell_operators(&live));
        }
        self.of(everyone, &caller.account)
    }

    fn of(&self, everyone: &Everyone<'_>, account: &str) -> Answer<Visit> {
        let profile = everyone.account(account)?.ok_or_else(not_signed_in)?;
        let workspace = self.workspaces.setup(everyone, &profile)?;
        let mut kept = everyone.db().prepare_cached("SELECT agent, skipped, first_message_at IS NULL FROM onboarding WHERE user_id = ?")?;
        let kept = kept.query_one([account], |row| Ok((row.get::<_, Option<String>>(0)?, row.get(1)?, row.get(2)?))).optional()?;
        let (agent, skipped, first) = kept.unwrap_or_default();
        let server_ai = self.models.offers(everyone, account)?;
        let state = stage(everyone, account)?;
        let by_itself = (state == Stage::Agent && !server_ai.is_empty()).then_some(Agent::Server);
        let agent = agent.and_then(|agent| agent.parse().ok()).or(by_itself);
        Ok(Visit { state, agent, skipped, first, server_ai, workspace })
    }

    /// Tells the account's pages how it is once the change is made.
    fn tells(&self, everyone: &Everyone<'_>, account: &Arc<str>) -> Answer<Visit> {
        let visit = self.of(everyone, account)?;
        let (live, pages, event) = (self.kit.live.clone(), Topic::Account(Arc::clone(account)), Event::new("onboarding", &visit));
        everyone.after(move || live.tell(&pages, &event));
        Ok(visit)
    }

    /// An agent works for the account now. If its person just signed in to it themselves, or it is the server's and they chose
    /// no other, it is the end of their first visit, and it greets them, unless it is not to build for them.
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
            let mut end =
                db.prepare_cached("UPDATE onboarding SET state = 'done', agent = ?2, greeted = 1 WHERE user_id = ?1 AND state = 'agent' AND (?3 OR agent IS NULL OR agent = ?2)")?;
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

    /// The server's own models are others for these accounts: whoever is asked just now which AI they use sees it.
    fn is_offered_anew(self: &Arc<Self>, accounts: Vec<Arc<str>>) {
        let this = Arc::clone(self);
        self.kit.work.begin(async move {
            let asked = this.kit.look_at_all(move |everyone| {
                let is_asked = |account: &Arc<str>| Ok::<_, Refusal>(stage(everyone, account)? == Stage::Agent);
                accounts.into_iter().filter_map(|account| is_asked(&account).map(|is| is.then_some(account)).transpose()).collect::<Answer<Vec<_>>>()
            });
            for account in asked.await.unwrap_or_default() {
                this.tell_again(&account);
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

/// The one that is named, if somebody can choose it here.
fn offered(named: &Value) -> Answer<Agent> {
    let names = || OFFERED.iter().map(|agent| format!("\"{agent}\" ({})", agent.label())).collect::<Vec<_>>().join(", ");
    let agent = named.as_str().and_then(|name| name.parse().ok()).filter(|agent| *agent == Agent::Server || OFFERED.contains(agent));
    agent.ok_or_else(|| Refusal::invalid("invalid_agent", format!("the AI to choose is one of {}", names())))
}

//! Checking an agent: whether it can get at the login of its own program. Its person has it tried in the workspace, by a
//! short run like the builder's and one like the assistant's, and the runner reports once what came of it. That is kept,
//! and counts for as long as the agent is run in the same way.
//!
//! A check is known only while it goes; a hub that starts anew knows none, and takes no report of one. What else the
//! account's agents are asked meanwhile waits, as it would end the check's own runs. These come with tokens of their own,
//! which are good until the check is over. An address of the hub that only a check knows shows whether its assistant gets
//! out to the internet.

mod found;
mod reported;
mod routes;

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::live::{Event, Topic};
use tilee_kit::settings::Settings;
use tilee_kit::{Account, Answer, Caller, Own, Refusal, RunKind, Time, secrets};
use tilee_rules::agents::{Agent, RunToken};
use tilee_rules::internet::Level;
use tilee_rules::said::{Said, Sentence};
use tilee_rules::say;
use tilee_rules::triggers::{self, AgentCheck, Id, RunTokens};
use tilee_workspaces::{Outcome, Trigger, Why};
use tokio::time::sleep;

use super::held_back;
use super::report::{Report, State};
use crate::Chat;
use crate::going::Its;
use crate::run::Underway;
use crate::settings::Internet;

use found::{Found, Known, Way};
use reported::Reported;

pub(crate) use routes::of as routes;

/// How long one may take: the runner gives up each of its runs after five minutes, and may ask again for what is left.
const LIMIT: Duration = Duration::from_secs(30 * 60);
/// How long one that is over is known, for a late report.
const REMEMBERED: Duration = Duration::from_secs(2 * 60 * 60);

/// A check that goes.
#[derive(Clone)]
struct Check {
    id: String,
    agent: Agent,
    started_at: Time,
    /// How much of the internet the assistant had when it began.
    internet: Level,
    offers: Offers,
    seen: Seen,
}

/// The addresses that it was given to see whether it gets there, each by its secret. The hub has none where nobody outside
/// finds it.
#[derive(Clone, Default)]
struct Offers {
    address: Option<String>,
    /// Where that leads on to, which is at the other name that the tiles have.
    target: Option<String>,
}

/// Which of them were asked for.
#[derive(Clone, Copy, Default, Serialize)]
struct Seen {
    asked: bool,
    redirected: bool,
}

/// What somebody has who comes with a secret of a check.
#[derive(Clone, Copy, PartialEq)]
enum Has {
    Builder,
    Assistant,
    Address,
    Target,
}

/// All that go, one for an account, and those that are over since a while.
#[derive(Default)]
pub(crate) struct Checks(Mutex<Table>);

#[derive(Default)]
struct Table {
    going: HashMap<Arc<str>, Check>,
    /// Whose check a secret is of, by its hash.
    secrets: HashMap<String, (Arc<str>, Has)>,
    /// The first that ended is the first here.
    over: VecDeque<Over>,
    /// Why the last check of an agent found nothing, until the next one begins.
    failed: HashMap<(Arc<str>, Agent), Sentence>,
}

struct Over {
    account: Arc<str>,
    id: String,
    until: Time,
}

/// What a page shows of whether an agent is kept from its login.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "AgentSeparation")]
pub(super) struct Separation {
    #[serde(flatten)]
    known: Known,
    checking: Option<Checking>,
    /// Why the last check found nothing.
    problem: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    problem_said: Option<Said>,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(inline)]
struct Checking {
    id: String,
    started_at: Time,
}

impl Checks {
    fn begins(&self, account: &Arc<str>, check: Check, tokens: [(Has, &str); 2]) {
        let mut table = self.table();
        table.failed.remove(&(Arc::clone(account), check.agent));
        let addresses = [(Has::Address, &check.offers.address), (Has::Target, &check.offers.target)].into_iter().filter_map(|(has, secret)| Some((has, secret.as_deref()?)));
        table.secrets.extend(tokens.into_iter().chain(addresses).map(|(has, secret)| (secrets::hash(secret), (Arc::clone(account), has))));
        table.going.insert(Arc::clone(account), check);
    }

    pub fn is_going(&self, account: &str) -> bool {
        self.table().going.contains_key(account)
    }

    /// Those that go, of all accounts: whose, of which agent, and since when.
    pub(crate) fn all_going(&self) -> Vec<(Arc<str>, Agent, Time)> {
        self.table().going.iter().map(|(account, one)| (Arc::clone(account), one.agent, one.started_at)).collect()
    }

    /// The run of a check that goes with the token that has this hash.
    pub fn with_token(&self, hash: &str) -> Option<Its> {
        let table = self.table();
        let (account, has) = table.secrets.get(hash)?;
        let (name, kind) = match has {
            Has::Builder => ("builder", RunKind::Builder),
            Has::Assistant => ("assistant", RunKind::Assistant),
            Has::Address | Has::Target => return None,
        };
        let check = table.going.get(account)?;
        Some(Its { account: Arc::clone(account), run: format!("{}.{name}", check.id).into(), kind })
    }

    /// Does something with the check that goes and was given this address; nothing when there is none.
    fn reached<T>(&self, secret: &str, is: Has, what: impl FnOnce(&mut Check) -> T) -> Option<T> {
        let Table { going, secrets, .. } = &mut *self.table();
        let (account, _) = secrets.get(&secrets::hash(secret)).filter(|(_, has)| *has == is)?;
        going.get_mut(account).map(what)
    }

    /// Somebody came to where the address of a check leads on to; `false` when no check goes that has it.
    pub(crate) fn is_led_here(&self, secret: &str) -> bool {
        self.reached(secret, Has::Target, |check| check.seen.redirected = true).is_some()
    }

    /// The account's check of this id: 404 `unknown_check` when there is none, and 409 `check_ended` when it is over.
    fn get(&self, account: &str, id: &str, now: Time) -> Answer<Check> {
        let table = self.table();
        if let Some(check) = table.going.get(account).filter(|check| check.id == id) {
            return Ok(check.clone());
        }
        let is_over = table.over.iter().any(|over| *over.account == *account && over.id == id && over.until > now);
        Err(if is_over {
            Refusal::conflict("check_ended", "this check has ended: its time was up, or the workspace refused it")
        } else {
            Refusal::missing("unknown_check", "there is no such check")
        })
    }

    /// It is over, and all that was given for it is good for nothing any longer. `false` when it was so before.
    fn ends(&self, account: &Arc<str>, id: &str, now: Time, failed: Option<Sentence>) -> bool {
        let table = &mut *self.table();
        let Some(check) = table.going.get(account).filter(|check| check.id == id) else { return false };
        if let Some(why) = failed {
            table.failed.insert((Arc::clone(account), check.agent), why);
        }
        table.drops(account);
        while table.over.front().is_some_and(|first| first.until <= now) {
            table.over.pop_front();
        }
        table.over.push_back(Over { account: Arc::clone(account), id: id.to_owned(), until: now + REMEMBERED });
        true
    }

    /// Nothing of the account is known any longer.
    pub fn forget(&self, account: &str) {
        let mut table = self.table();
        table.drops(account);
        table.over.retain(|over| *over.account != *account);
        table.failed.retain(|(whose, _), _| **whose != *account);
    }

    fn table(&self) -> MutexGuard<'_, Table> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Table {
    fn drops(&mut self, account: &str) {
        if self.going.remove(account).is_some() {
            self.secrets.retain(|_, (whose, _)| **whose != *account);
        }
    }
}

impl Offers {
    fn new(settings: &Settings) -> Self {
        let (hub, tiles) = (&settings.origin, &settings.tiles);
        // A list of sites names hosts and not ports, so the same name with another port would be on it, too.
        let has_target = hub.is_https() && tiles.is_https() && tiles.name() != hub.name();
        Self { address: hub.is_https().then(secrets::random_secret), target: has_target.then(secrets::random_secret) }
    }
}

impl Chat {
    /// Has the runner check an agent, and sees to the end of it. The answer is the id of the check.
    async fn checks(&self, caller: &Caller, agent: Agent) -> Answer<String> {
        let account = &caller.account;
        if !self.workspaces.wake(account, Why::Check).await {
            return Err(Refusal::workspace_offline());
        }
        if !self.workbench.is_protected(account).await? {
            let why = "your workspace does not run with separate users yet, so there is nothing to check; it needs an update by your administrator first";
            return Err(Refusal::conflict("workspace_not_protected", why));
        }
        let chat = self.clone();
        // As runs begin on the account's thread, too, none does between this and the check.
        let (id, trigger) = self.kit.change_as(caller, move |own| chat.begins_check(own, agent)).await?;
        let asked = match self.workspaces.ask(account, trigger).await {
            Ok(asked) => asked,
            Err(refusal) => {
                self.checks.ends(account, &id, self.kit.clock.now(), None);
                return Err(refusal);
            }
        };
        self.kit.log.info("check", &[("id", &id), ("account", &format_args!("@{account}")), ("agent", &agent), ("how", &"started")]);
        self.kit.live.tell(&Topic::Account(Arc::clone(account)), &Event::changed("agents"));

        let (chat, of, its) = (self.clone(), Arc::clone(account), id.clone());
        asked.then(async move |outcome| chat.hears_whether_check_began(&of, &its, outcome));
        let (chat, of, its) = (self.clone(), Arc::clone(account), id.clone());
        let limit = self.kit.tuning.wait("check", LIMIT);
        self.kit.work.stay(async move {
            sleep(limit).await;
            chat.is_checked(&of, &its, "timed out", Some(say!("checks.timeout", n = limit.as_secs().div_ceil(60).max(1))));
        });
        Ok(id)
    }

    /// The check with its id and what the runner is asked, or why there can be none now.
    fn begins_check(&self, own: &Own<'_>, agent: Agent) -> Answer<(String, Trigger)> {
        if let Some(check) = self.checks.table().going.get(own.id()) {
            return Err(Refusal::conflict("check_in_progress", format!("a check of {} is going; wait until it is done", check.agent.label())));
        }
        let report = Report::of(own)?;
        let Some(state) = report.get(agent).filter(|state| state.installed) else {
            return Err(Refusal::conflict("not_installed", format!("{} is not installed in your workspace", agent.label())));
        };
        // This does not pass by itself, as what comes after it may.
        if !agent.has_sign_in() || !known(own, agent, state)?.can_be_checked() {
            let why = format!("a check cannot confirm anything of {} in your workspace: each point is not built yet, not possible with it, or open by your choice", agent.label());
            return Err(Refusal::conflict("nothing_to_check", why));
        }
        if let Some(why) = held_back(own, agent)? {
            return Err(why.into());
        }
        if state.signed_in == Some(false) {
            return Err(Refusal::conflict("not_signed_in", format!("sign in to {} first", agent.label())));
        }
        if Underway::of(own)?.into_iter().next().is_some() {
            return Err(Refusal::conflict("run_in_progress", "a run is going or waiting; check once it has ended"));
        }

        let (id, offers) = (format!("ck_{}", secrets::random::<12>()), Offers::new(&self.kit.settings));
        let token = || format!("{}{}", RunToken::PREFIX, secrets::random_secret()).try_into().map_err(|_| Refusal::impossible("a token that no run would take"));
        let run_tokens = RunTokens { builder: token()?, assistant: token()? };
        let Internet { assistant: internet, sites, .. } = Internet::of(own)?;
        let probe = offers.address.as_ref().map(|secret| format!("{}/api/probe/{secret}", self.kit.settings.origin));
        let asked = AgentCheck {
            check: Id::made(&id),
            agent,
            run_tokens: run_tokens.clone(),
            internet: triggers::Internet { level: Some(internet), sites: (internet == Level::Sites).then_some(sites) },
            probe_redirect: probe.as_ref().filter(|_| offers.target.is_some()).map(|address| format!("{address}/away")),
            probe,
        };
        let check = Check { id: id.clone(), agent, started_at: own.now(), internet, offers, seen: Seen::default() };
        let (checks, account) = (Arc::clone(&self.checks), own.id().into());
        own.after(move || checks.begins(&account, check, [(Has::Builder, &run_tokens.builder), (Has::Assistant, &run_tokens.assistant)]));
        Ok((id, Trigger::new(asked)))
    }

    fn hears_whether_check_began(&self, account: &Arc<str>, id: &str, outcome: Outcome) {
        if outcome.ok {
            return;
        }
        let (how, why) = if outcome.timed_out {
            ("no answer from the workspace", say!("checks.no_answer"))
        } else if outcome.message.text.is_empty() {
            ("refused by the workspace", say!("checks.refused_default"))
        } else {
            ("refused by the workspace", say!("checks.refused", reason = outcome.message))
        };
        self.is_checked(account, id, how, Some(why));
    }

    /// Keeps what the runner reports of a check, which is over then.
    fn hears_of_check(&self, own: &Own<'_>, id: &str, reported: Reported) -> Answer<()> {
        let (check, agent) = (self.checks.get(own.id(), id, own.now())?, reported.agent);
        if agent != check.agent {
            return Err(Refusal::invalid("invalid_body", "agent is not the agent this check is of"));
        }
        let report = Report::of(own)?;
        let Some(state) = report.get(agent) else {
            return Err(Refusal::conflict("not_installed", format!("{} is not in the workspace's last agents report", agent.label())));
        };
        let before = own.get::<Found>(agent.as_str())?;
        own.put(&reported.found(&check, state.separation_rev, own.now()).after(before.as_ref()))?;
        let (chat, account) = (self.clone(), own.id().into());
        own.after(move || chat.is_checked(&account, &check.id, "reported", None));
        Ok(())
    }

    /// The check is over, `failed` when nothing came of it. What waited for that goes on.
    fn is_checked(&self, account: &Arc<str>, id: &str, how: &str, failed: Option<Sentence>) {
        if !self.checks.ends(account, id, self.kit.clock.now(), failed) {
            return;
        }
        self.kit.log.info("check", &[("id", &id), ("how", &how)]);
        self.kit.live.tell(&Topic::Account(Arc::clone(account)), &Event::changed("agents"));
        let (chat, account) = (self.clone(), Arc::clone(account));
        self.kit.work.begin(async move { chat.go_on(&account).await });
    }

    /// How an agent stands that the runner reported.
    pub(super) fn separation(&self, own: &Account<'_>, agent: Agent, state: &State) -> Answer<Separation> {
        let known = known(own, agent, state)?;
        let table = self.checks.table();
        let checking = table.going.get(own.id()).filter(|check| check.agent == agent);
        let (problem, problem_said) = table.failed.get(&(own.id().into(), agent)).cloned().map(|why| (why.text, why.said)).unzip();
        Ok(Separation { known, checking: checking.map(|check| Checking { id: check.id.clone(), started_at: check.started_at }), problem, problem_said: problem_said.flatten() })
    }
}

fn known(own: &Account<'_>, agent: Agent, state: &State) -> Answer<Known> {
    let way = Way { version: state.version.as_deref(), rev: state.separation_rev, internet: Internet::of(own)?.assistant };
    Ok(Known::of(agent, way, own.get::<Found>(agent.as_str())?.as_ref()))
}

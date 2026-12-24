//! Signing in to an agent from the page. The agent's own program signs in, in the workspace; the hub has the runner begin
//! that, shows the person what the runner passes on, and hands it the one code that the page encrypted for it.
//!
//! A sign-in is known only while it goes, and kept nowhere: a hub that starts anew knows none, and the runner ends its own.
//! The code is not even known here. The log says that one began and how it ended, and nothing of what was in it.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use tilee_kit::limits::Rate;
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Own, Refusal, Time, secrets};
use tilee_rules::agents::Agent;
use tilee_rules::said::{Said, Sentence};
use tilee_rules::say;
use tilee_rules::text::{one_line, units};
use tilee_workbench::PublicKey;
use tilee_workspaces::{Asked, Trigger, Why};
use tokio::time::sleep;

use super::{Access, Notice, Report, conversations};
use crate::heard::from_outside;
use crate::{Chat, SignedIn};

/// How long one may take, and how much later the hub ends it if the runner did not.
const LIMIT: Duration = Duration::from_secs(10 * 60);
const GRACE: Duration = Duration::from_secs(30);
/// How many a person may begin within how long.
const STARTS: (usize, Duration) = (5, Duration::from_secs(10 * 60));
/// How long one that is over is known, for a late step of it, and for a page that did not hear the end.
const REMEMBERED: Duration = Duration::from_secs(10 * 60);

const LINK: usize = 2048;
const USER_CODE: usize = 20;
const MESSAGE: usize = 500;

/// What a runner says of a sign-in, and a page gets.
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "step", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub(super) enum Step {
    /// The person opens this address, and types the code there if there is one.
    Link { url: Link, user_code: Option<UserCode> },
    /// The person pastes a code, which the page encrypts for this key. Each key is for one.
    NeedCode { public_key: PublicKey },
    Done {
        ok: bool,
        #[serde(default)]
        message: Message,
        #[serde(default, deserialize_with = "from_outside", skip_serializing_if = "Option::is_none")]
        message_said: Option<Said>,
    },
}

/// An address on the `https` web. Whether it is the vendor's is looked at apart.
#[derive(Clone, Serialize, Deserialize)]
#[serde(try_from = "String")]
pub(super) struct Link(String);

impl TryFrom<String> for Link {
    type Error = String;

    fn try_from(link: String) -> Result<Self, String> {
        if units(&link) > LINK {
            return Err(format!("url may have at most {LINK} characters"));
        }
        let is_plain = link.parse::<url::Url>().is_ok_and(|url| url.scheme() == "https" && url.username().is_empty() && url.password().is_none());
        if is_plain { Ok(Self(link)) } else { Err("url must be an https address".to_owned()) }
    }
}

/// What the person types at the vendor.
#[derive(Clone, Serialize, Deserialize)]
#[serde(try_from = "String")]
pub(super) struct UserCode(String);

impl TryFrom<String> for UserCode {
    type Error = String;

    fn try_from(code: String) -> Result<Self, String> {
        let is_code = (1..=USER_CODE).contains(&code.len()) && code.bytes().all(|byte| byte.is_ascii_graphic());
        if is_code { Ok(Self(code)) } else { Err(format!("userCode has 1 to {USER_CODE} printable characters")) }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(from = "String")]
pub(super) struct Message(String);

impl From<String> for Message {
    fn from(message: String) -> Self {
        Self(one_line(&message, MESSAGE))
    }
}

/// A step, as a page gets it.
#[derive(Clone, Serialize)]
pub(super) struct Told {
    login: String,
    agent: Agent,
    #[serde(flatten)]
    step: Step,
}

/// A sign-in that goes, as a page gets it that opens in the middle of it.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SignIn {
    id: String,
    agent: Agent,
    started_at: Time,
    /// The last step.
    step: Option<Step>,
    /// The last link, which stays while the steps after it come.
    link: Option<Step>,
    #[serde(skip)]
    waits_for_code: bool,
}

/// All that go, one for a person, and those that are over since a moment.
pub(crate) struct SignIns {
    table: Mutex<Table>,
    starts: Rate<Arc<str>>,
}

#[derive(Default)]
struct Table {
    going: HashMap<Arc<str>, SignIn>,
    /// The first that ended is the first here.
    over: VecDeque<Over>,
}

struct Over {
    account: Arc<str>,
    id: String,
    until: Time,
    told: Told,
}

impl Default for SignIns {
    fn default() -> Self {
        Self { table: Mutex::default(), starts: Rate::new(STARTS.0, STARTS.1).forgetting() }
    }
}

impl SignIns {
    fn begins(&self, account: &Arc<str>, agent: Agent, now: Time) -> Answer<String> {
        let mut table = self.table();
        if table.going.contains_key(account) {
            return Err(Refusal::conflict("login_in_progress", "a sign-in is already running; finish or cancel it first"));
        }
        self.starts
            .take(Arc::clone(account), now)
            .map_err(|wait| Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_logins", "too many sign-ins started; try again in 10 minutes").retry_after(wait))?;
        let id = format!("lg_{}", secrets::random::<16>());
        table.going.insert(Arc::clone(account), SignIn { id: id.clone(), agent, started_at: now, step: None, link: None, waits_for_code: false });
        Ok(id)
    }

    /// Those that go, of all accounts: whose, which agent's, and since when.
    pub fn all_going(&self) -> Vec<(Arc<str>, Agent, Time)> {
        self.table().going.iter().map(|(account, one)| (Arc::clone(account), one.agent, one.started_at)).collect()
    }

    pub(super) fn going(&self, account: &str) -> Option<SignIn> {
        self.table().going.get(account).cloned()
    }

    /// How the account's last one ended.
    pub(super) fn last_end(&self, account: &str, now: Time) -> Option<Told> {
        self.table().over.iter().rev().find(|over| *over.account == *account && over.until > now).map(|over| over.told.clone())
    }

    /// Does something with the account's sign-in of this id: 404 `unknown_login` when there is none, and 409 `login_ended`
    /// when it is over.
    fn with<T>(&self, account: &str, id: &str, now: Time, what: impl FnOnce(&mut SignIn) -> T) -> Answer<T> {
        let Table { going, over } = &mut *self.table();
        if let Some(one) = going.get_mut(account).filter(|one| *one.id == *id) {
            return Ok(what(one));
        }
        let is_over = over.iter().any(|over| *over.account == *account && *over.id == *id && over.until > now);
        Err(if is_over { Refusal::conflict("login_ended", "this sign-in has ended") } else { Refusal::missing("unknown_login", "there is no such sign-in") })
    }

    /// It is over. What the page is told of that; nothing if it was over before.
    fn ends(&self, account: &str, id: &str, now: Time, step: Step) -> Option<Told> {
        let Table { going, over } = &mut *self.table();
        going.get(account).filter(|one| *one.id == *id)?;
        let (account, SignIn { id, agent, .. }) = going.remove_entry(account)?;
        let told = Told { login: id.clone(), agent, step };
        while over.front().is_some_and(|first| first.until <= now) {
            over.pop_front();
        }
        over.push_back(Over { account, id, until: now + REMEMBERED, told: told.clone() });
        Some(told)
    }

    /// One that never began.
    fn drops(&self, account: &str) {
        self.table().going.remove(account);
    }

    /// Nothing of the account is known any longer.
    pub fn forget(&self, account: &str) {
        let mut table = self.table();
        table.going.remove(account);
        table.over.retain(|over| *over.account != *account);
    }

    fn table(&self) -> MutexGuard<'_, Table> {
        self.table.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Chat {
    /// Has the runner begin a sign-in, and sees to its end. The answer is its id.
    pub(super) async fn begins_sign_in(&self, account: &Arc<str>, agent: Agent) -> Answer<String> {
        if !self.workspaces.wake(account, Why::SignIn).await {
            return Err(Refusal::workspace_offline());
        }
        let id = self.signing.begins(account, agent, self.kit.clock.now())?;
        let asked = self.workspaces.ask(account, Trigger::new("login-start").with("login", &id).with("agent", agent)).await;
        let asked = asked.inspect_err(|_| self.signing.drops(account))?;
        self.kit.log.info("sign-in", &[("id", &id), ("account", &format_args!("@{account}")), ("agent", &agent), ("how", &"started")]);

        let (chat, of, its) = (self.clone(), Arc::clone(account), id.clone());
        self.kit.work.stay(async move { chat.hears_whether_it_began(&of, &its, asked).await });
        let (limit, grace) = (self.kit.tuning.wait("login", LIMIT), self.kit.tuning.wait("login-grace", GRACE));
        let (chat, of, its) = (self.clone(), Arc::clone(account), id.clone());
        self.kit.work.stay(async move {
            sleep(limit + grace).await;
            if chat.ends_sign_in(&of, &its, say!("login.timeout", n = limit.as_secs().div_ceil(60).max(1)), "timed out") {
                chat.stops_sign_in(&of, &its);
            }
        });
        Ok(id)
    }

    /// The runner says at once whether it began. That it said nothing means nothing once a step came.
    async fn hears_whether_it_began(&self, account: &str, id: &str, asked: Asked) {
        let outcome = asked.outcome().await;
        let went_on = self.signing.with(account, id, self.kit.clock.now(), |one| one.step.is_some()).unwrap_or_default();
        if outcome.ok || outcome.timed_out && went_on {
            return;
        }
        let why = if outcome.message.text.is_empty() { say!("login.not_started") } else { outcome.message };
        self.ends_sign_in(account, id, why, if outcome.timed_out { "no answer from the workspace" } else { "refused by the workspace" });
    }

    /// Takes a step that the runner says, on the account's own thread.
    pub(super) fn goes_on_signing(&self, own: &Own<'_>, id: &str, step: Step) -> Answer<()> {
        let (account, now) = (own.id(), own.now());
        let agent = self.signing.with(account, id, now, |one| one.agent)?;
        match &step {
            Step::Done { ok, .. } => {
                let (chat, account, id, how) = (self.clone(), account.to_owned(), id.to_owned(), if *ok { "signed in" } else { "not signed in" });
                own.after(move || _ = chat.is_over(&account, &id, step, how));
                if how == "signed in" { self.is_signed_in(own, agent) } else { Ok(()) }
            }
            Step::Link { url, .. } if !agent.signs_in_at(&url.0) => {
                // It is shown to nobody.
                self.stops_sign_in(account, id);
                self.ends_sign_in(account, id, say!("login.link_not_allowed", agent = agent.label()), "link host not allowed");
                let why = "the link is not the vendor's sign-in page (its host, its path or where it returns to); the sign-in has ended";
                Err(Refusal::forbidden("link_host_not_allowed", why))
            }
            Step::Link { .. } | Step::NeedCode { .. } => {
                let told = self.signing.with(account, id, now, |one| {
                    if let Step::Link { .. } = step {
                        one.link = Some(step.clone());
                    } else {
                        // After a code that was wrong it asks again.
                        one.waits_for_code = true;
                    }
                    one.step = Some(step.clone());
                    Told { login: one.id.clone(), agent, step }
                })?;
                self.shows_sign_in(account, &told);
                Ok(())
            }
        }
    }

    /// Hands the runner the code that the page encrypted for it, once for each time that it asked. The answer is the id of
    /// what the page hears about it then.
    pub(super) async fn hands_code(&self, account: &str, id: &str, code: impl FnOnce(Trigger) -> Trigger) -> Answer<String> {
        let now = self.kit.clock.now();
        if !self.signing.with(account, id, now, |one| std::mem::take(&mut one.waits_for_code))? {
            return Err(Refusal::conflict("not_waiting_for_code", "this sign-in is not waiting for a code right now"));
        }
        let trigger = code(Trigger::new("login-code").with("login", id)).for_pages(serde_json::json!({ "login": id }));
        let asked = self.workspaces.ask(account, trigger).await;
        let asked = asked.inspect_err(|_| drop(self.signing.with(account, id, now, |one| one.waits_for_code = true)))?;
        Ok(asked.id)
    }

    /// Ends it as its person wants, so that they can begin another at once. The answer is the id of what the runner is
    /// asked, if it is there.
    pub(super) async fn cancels_sign_in(&self, account: &str, id: &str) -> Answer<Option<String>> {
        self.signing.with(account, id, self.kit.clock.now(), |_| ())?;
        let asked = self.workspaces.ask(account, stop(id)).await;
        self.ends_sign_in(account, id, say!("login.cancelled"), "cancelled");
        Ok(asked.ok().map(|asked| asked.id))
    }

    /// The account's workspace went away, and with it the program that signs in.
    pub(crate) fn loses_sign_in(&self, account: &str) {
        if let Some(SignIn { id, .. }) = self.signing.going(account) {
            self.ends_sign_in(account, &id, say!("login.offline"), "workspace offline");
        }
    }

    fn stops_sign_in(&self, account: &str, id: &str) {
        self.workspaces.tell(account, stop(id));
    }

    /// It is over without a sign-in; `how` is for the log. Whether it went until now.
    fn ends_sign_in(&self, account: &str, id: &str, why: Sentence, how: &str) -> bool {
        self.is_over(account, id, Step::Done { ok: false, message: Message(why.text), message_said: why.said }, how)
    }

    fn is_over(&self, account: &str, id: &str, end: Step, how: &str) -> bool {
        let Some(told) = self.signing.ends(account, id, self.kit.clock.now(), end) else { return false };
        self.kit.log.info("sign-in", &[("id", &id), ("how", &how)]);
        self.shows_sign_in(account, &told);
        true
    }

    fn shows_sign_in(&self, account: &str, told: &Told) {
        self.kit.live.tell(&Topic::Account(account.into()), &Event::new("login", told));
    }

    /// An agent is signed in, which its runner reports only after this: its time begins, also if it was signed in before, it
    /// answers the chat if it is the only one, and a conversation that waited for that hears of it.
    fn is_signed_in(&self, own: &Own<'_>, agent: Agent) -> Answer<()> {
        for conversation in conversations(own)? {
            if own.last_notice(&conversation.to_string(), &[Notice::Auth, Notice::SignedIn])?.as_deref() == Some("auth") {
                self.notice(own, conversation, Notice::SignedIn, say!("chat.signed_in", agent = agent.label()))?;
            }
        }
        let before = Report::of(own)?;
        self.chooses_the_only_one(own, &Report::of(own)?.with_signed_in(agent), &before)?;
        let mut access = Access::of(own, agent)?;
        access.signs_in(own.now());
        self.sets(own, &access)?;
        self.is_news(own, SignedIn { account: own.id().into(), agent, on_page: true });
        self.tell(own, Event::changed("agents"));
        Ok(())
    }
}

fn stop(id: &str) -> Trigger {
    Trigger::new("login-cancel").with("login", id)
}

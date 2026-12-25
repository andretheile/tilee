//! A program in a workspace that leads its person through something at another service: it gives them a link, asks for what
//! they got there, and says in the end whether it worked. So a tile's script connects a service, and an agent signs in at
//! its vendor.
//!
//! It is known only while it goes on, and kept nowhere: a hub that starts anew knows none, and the runner ends its own.
//! What the person gives is not even known here, as only the runner can read it. The log says that one began and how it
//! ended, and nothing of what was in it.

use std::collections::{HashMap, VecDeque};
use std::fmt::Display;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::post;
use schemars::JsonSchema;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use tilee_kit::limits::Rate;
use tilee_kit::live::{Event, Topic};
use tilee_kit::typed::{self, Body};
use tilee_kit::{Answer, Caller, Deleting, Kit, Own, Refusal, Routes, Sent, Time, Who, moment, secrets};
use tilee_rules::said::{Said, Sentence};
use tilee_rules::text::one_line;
use tilee_workspaces::{Left, Need, Outcome, Trigger, When, Why, Workspaces};
use tokio::sync::oneshot;
use tokio::time::sleep;

use crate::Told;
use crate::sealed::{Limit, PublicKey, Sealed};

/// Something of this kind, and what it is called.
pub trait Guide: Send + Sync + 'static {
    /// `connect`: the pages hear of it by this name, and its id has this name.
    const NAME: &'static str;
    /// What a runner is told to begin one, to hand it what the person gave, and to stop it.
    const TRIGGERS: Triggers;
    /// What a workspace that sleeps is woken for.
    const WAKES: Why;
    /// What its ids begin with.
    const ID: &'static str;
    /// `connection`, in a sentence and in the log.
    const CALLED: &'static str;
    /// `connected`, in the log.
    const WORKED: &'static str;
    /// The name of what it is [of](Self::Of).
    const OF: &'static str;
    /// The code and the message for a runner whose link is shown to nobody.
    const NOT_SHOWN: (&'static str, &'static str);
    /// The code for a runner whose step is none.
    const WRONG_STEP: &'static str;
    /// A page that opens in the middle of it is given the last link too when other steps came after it.
    const LINK_STAYS: bool;

    /// Whose program it is, such as a tile's.
    type Of: Clone + Display + Serialize + Send + Sync;
    /// The `url` that the person opens, with what is said beside it.
    type Link: Clone + Serialize + DeserializeOwned + Send + Sync;
    /// What is said beside the question for what they got there.
    type Question: Clone + Serialize + DeserializeOwned + Send + Sync;

    /// What an operator reads of whose program it is.
    fn whose(of: &Self::Of) -> String {
        of.to_string()
    }

    /// Whether the person may be shown this link.
    fn shows(of: &Self::Of, link: &Self::Link) -> bool;

    /// What the person is told of one that did not come to its own end.
    fn says(why: Stopped, of: &Self::Of) -> Sentence;
}

pub struct Triggers {
    pub start: &'static str,
    pub code: &'static str,
    pub cancel: &'static str,
}

/// Why one is over before its program said how it went.
pub enum Stopped {
    Cancelled,
    /// Its link is one that may not be shown.
    Link,
    /// The runner did not begin it, and did not say why.
    NotBegun,
    WorkspaceLeft,
    /// It took longer than so many minutes.
    TooLong(u64),
}

/// How long one may take, and how much later the hub ends it if the runner did not.
const LIMIT: Duration = Duration::from_secs(10 * 60);
const GRACE: Duration = Duration::from_secs(30);
/// How many a person may begin within how long.
const STARTS: (usize, Duration) = (5, Duration::from_secs(10 * 60));
/// How long one that is over is known, for a late step of it, and for a page that did not hear the end.
const REMEMBERED: Duration = Duration::from_secs(10 * 60);
const MESSAGE: usize = 500;

const GIVEN: Limit = Limit { most: 2048, too_large: ("code_too_large", "the encrypted text may have at most 2048 bytes"), invalid: "invalid_code" };

/// What a runner says of it, and a page gets.
#[derive(Clone, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "step", rename_all = "kebab-case", rename_all_fields = "camelCase")]
#[schemars(inline)]
pub(crate) enum Step<L, Q> {
    Link(L),
    /// The person pastes something, which the page encrypts for this key. Each key is for one.
    NeedCode {
        public_key: PublicKey,
        #[serde(flatten)]
        question: Q,
    },
    Done {
        ok: bool,
        #[serde(default)]
        message: Line<MESSAGE>,
        #[serde(default, deserialize_with = "from_outside", skip_serializing_if = "Option::is_none")]
        message_said: Option<Said>,
    },
}

type StepOf<G> = Step<<G as Guide>::Link, <G as Guide>::Question>;

/// What a program says, as one line of at most so many characters.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(from = "String")]
#[schemars(inline)]
pub(crate) struct Line<const MOST: usize>(String);

impl<const MOST: usize> From<String> for Line<MOST> {
    fn from(text: String) -> Self {
        Self(one_line(&text, MOST))
    }
}

impl<const MOST: usize> Line<MOST> {
    /// For a field that may be left out, where a line with nothing in it is none.
    pub(crate) fn if_any<'de, D: Deserializer<'de>>(from: D) -> Result<Option<Self>, D::Error> {
        Ok(Option::<Self>::deserialize(from)?.filter(|line| !line.0.is_empty()))
    }
}

/// The code of a sentence; what is none is left out.
fn from_outside<'de, D: Deserializer<'de>>(from: D) -> Result<Option<Said>, D::Error> {
    Ok(Said::from_outside(&Value::deserialize(from)?))
}

/// One that goes on.
struct Going<G: Guide> {
    id: String,
    of: G::Of,
    started_at: Time,
    /// The last step, and the last link.
    step: Option<StepOf<G>>,
    link: Option<StepOf<G>>,
    waits_for_code: bool,
    follows: Follows,
}

/// What is done once it worked, in the same step in which that is known.
type Follows = Arc<dyn Fn(&Own<'_>) -> Answer<()> + Send + Sync>;

/// How one ended, as the page was told.
struct Over {
    account: Arc<str>,
    id: String,
    until: Time,
    told: Value,
}

struct Table<G: Guide> {
    /// An account has one at a time.
    going: HashMap<Arc<str>, Going<G>>,
    /// The first that ended is the first here.
    over: VecDeque<Over>,
}

impl<G: Guide> Table<G> {
    /// The account's of this id: 404 when there is none, and 409 when it is over.
    fn get(&mut self, account: &str, id: &str, now: Time) -> Answer<&mut Going<G>> {
        if let Some(going) = self.going.get_mut(account).filter(|going| *going.id == *id) {
            return Ok(going);
        }
        let is_over = self.over.iter().any(|over| *over.account == *account && *over.id == *id && over.until > now);
        Err(if is_over {
            Refusal::conflict(&format!("{}_ended", G::NAME), format!("this {} has ended", G::CALLED))
        } else {
            Refusal::missing(&format!("unknown_{}", G::NAME), format!("there is no such {}", G::CALLED))
        })
    }
}

/// All of one kind that go on.
pub struct Guided<G: Guide> {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    table: Mutex<Table<G>>,
    starts: Rate<Arc<str>>,
}

impl<G: Guide> Guided<G> {
    #[must_use]
    pub fn new(kit: &Arc<Kit>, workspaces: &Workspaces) -> Arc<Self> {
        let table = Mutex::new(Table { going: HashMap::new(), over: VecDeque::new() });
        let this = Arc::new(Self { kit: Arc::clone(kit), workspaces: workspaces.clone(), table, starts: Rate::new(STARTS.0, STARTS.1).forgetting() });
        let weak = Arc::downgrade(&this);
        kit.on(move |Left { account }: &Left| {
            let Some(this) = weak.upgrade() else { return };
            let mut table = this.table();
            if let Some(id) = table.going.get(account).map(|going| going.id.clone()) {
                this.stops(&mut table, account, &id, Stopped::WorkspaceLeft, "workspace offline");
            }
        });
        let weak = Arc::downgrade(&this);
        kit.on(move |Deleting { account }: &Deleting| {
            let Some(this) = weak.upgrade() else { return };
            let mut table = this.table();
            table.going.remove(account);
            table.over.retain(|over| over.account != *account);
        });
        let weak = Arc::downgrade(&this);
        workspaces.keeps_awake(move |only, _| {
            let needs = weak.upgrade().map(|this| this.needs(only.as_ref())).unwrap_or_default();
            async { Ok(needs) }
        });
        this
    }

    /// Has the runner begin one, and sees to its end. The answer is its id. `follows` is done when it worked, before the
    /// pages hear that; if it cannot be done this one goes on, and its runner may say so again.
    ///
    /// # Errors
    /// The account has one that goes on, or began too many. Its workspace is not there.
    pub async fn begin(self: &Arc<Self>, account: &Arc<str>, of: G::Of, follows: impl Fn(&Own<'_>) -> Answer<()> + Send + Sync + 'static) -> Answer<String> {
        if !self.workspaces.wake(account, G::WAKES).await {
            return Err(Refusal::workspace_offline());
        }
        let id = format!("{}{}", G::ID, secrets::random::<16>());
        {
            let (mut table, now) = (self.table(), self.kit.clock.now());
            if table.going.contains_key(account) {
                return Err(Refusal::conflict(&format!("{}_in_progress", G::NAME), format!("a {} is already running; finish or cancel it first", G::CALLED)));
            }
            self.starts.take(Arc::clone(account), now).map_err(|wait| {
                let message = format!("too many {}s started; try again in 10 minutes", G::CALLED);
                Refusal::new(StatusCode::TOO_MANY_REQUESTS, &format!("too_many_{}s", G::NAME), message).retry_after(wait)
            })?;
            let going = Going { id: id.clone(), of: of.clone(), started_at: now, step: None, link: None, waits_for_code: false, follows: Arc::new(follows) };
            table.going.insert(Arc::clone(account), going);
        }
        // Its end is seen to also when the page that began it is gone.
        let (this, account, its) = (Arc::clone(self), Arc::clone(account), id.clone());
        let (says, begun) = oneshot::channel();
        self.kit.work.stay(async move {
            let names = json!({ G::NAME: its, G::OF: of });
            let trigger = Trigger::new(G::TRIGGERS.start).with(G::NAME, &its).with(G::OF, &of).for_pages(names);
            match this.workspaces.ask(&account, trigger).await {
                Ok(asked) => {
                    this.kit.log.info(G::CALLED, &[("id", &its), ("account", &format_args!("@{account}")), (G::OF, &of), ("how", &"started")]);
                    let _ = says.send(Ok(()));
                    let (hears, whose, id) = (Arc::clone(&this), Arc::clone(&account), its.clone());
                    asked.then(async move |outcome| hears.hears_whether_it_began(&whose, &id, outcome));
                    this.ends_in_time(&account, &its).await;
                }
                Err(refusal) => {
                    this.table().going.retain(|_, going| going.id != its);
                    let _ = says.send(Err(refusal));
                }
            }
        });
        begun.await.unwrap_or_else(|_| Err(Refusal::impossible("nobody said whether it began")))?;
        Ok(id)
    }

    /// Those that go on, of all accounts or of one, as what these need their workspaces for.
    fn needs(&self, only: Option<&Arc<str>>) -> Vec<Need> {
        let table = self.table();
        let going = table.going.iter().filter(|(account, _)| only.is_none_or(|only| only == *account));
        let needs = going.map(|(account, Going { of, started_at, .. })| Need {
            account: Arc::clone(account),
            when: When::Now,
            what: format!("a {} is in progress ({}, since {})", G::CALLED, G::whose(of), moment(Some(&started_at.to_string()))),
        });
        needs.collect()
    }

    /// Ends it if nobody did for so long.
    async fn ends_in_time(&self, account: &Arc<str>, id: &str) {
        let (limit, grace) = (self.kit.tuning.wait(G::NAME, LIMIT), self.kit.tuning.wait(&format!("{}-grace", G::NAME), GRACE));
        sleep(limit + grace).await;
        let minutes = (limit.as_secs() + 30) / 60;
        if self.stops(&mut self.table(), account, id, Stopped::TooLong(minutes.max(1)), "timed out") {
            self.runner_stops(account, id).await;
        }
    }

    /// The runner says at once whether it began. That it said nothing means nothing once a step came.
    fn hears_whether_it_began(&self, account: &Arc<str>, id: &str, outcome: Outcome) {
        let mut table = self.table();
        let went_on = table.get(account, id, self.kit.clock.now()).is_ok_and(|going| going.step.is_some());
        if outcome.ok || outcome.timed_out && went_on {
            return;
        }
        let how = if outcome.timed_out { "no answer from the workspace" } else { "refused by the workspace" };
        if outcome.message.text.is_empty() {
            self.stops(&mut table, account, id, Stopped::NotBegun, how);
        } else {
            self.ends(&mut table, account, id, done(false, outcome.message), how);
        }
    }

    /// Takes a step that the runner says.
    async fn goes_on(self: &Arc<Self>, caller: &Caller, id: &str, step: StepOf<G>) -> Answer<()> {
        let account = &caller.account;
        let follows = {
            let mut table = self.table();
            let going = table.get(account, id, self.kit.clock.now())?;
            match &step {
                Step::Done { ok: true, .. } => Some(Arc::clone(&going.follows)),
                Step::Done { ok: false, .. } => {
                    self.ends(&mut table, account, id, step, &format!("not {}", G::WORKED));
                    return Ok(());
                }
                Step::Link(link) if !G::shows(&going.of, link) => {
                    self.stops(&mut table, account, id, Stopped::Link, "link not allowed");
                    None
                }
                Step::Link(_) | Step::NeedCode { .. } => {
                    if let Step::Link(_) = step {
                        going.link = Some(step.clone());
                    } else {
                        // After something that was wrong it asks again, with another key.
                        going.waits_for_code = true;
                    }
                    self.shows(account, &told::<G>(going, &step));
                    going.step = Some(step);
                    return Ok(());
                }
            }
        };
        let Some(follows) = follows else {
            self.runner_stops(account, id).await;
            return Err(Refusal::forbidden(G::NOT_SHOWN.0, G::NOT_SHOWN.1));
        };
        let (this, its) = (Arc::clone(self), id.to_owned());
        let worked = self.kit.change_as(caller, move |own| {
            let account = Arc::from(own.id());
            own.after(move || _ = this.ends(&mut this.table(), &account, &its, step, G::WORKED));
            follows(own)
        });
        worked.await
    }

    /// Hands the runner what the page encrypted for it, once for each time that it asked. The answer is the id of what the
    /// pages hear about it then.
    async fn hands(&self, account: &Arc<str>, id: &str, given: Sealed) -> Answer<String> {
        if !std::mem::take(&mut self.table().get(account, id, self.kit.clock.now())?.waits_for_code) {
            return Err(Refusal::conflict("not_waiting_for_code", format!("this {} is not waiting for anything to be pasted right now", G::CALLED)));
        }
        let asked = self.workspaces.ask(account, given.on(about::<G>(G::TRIGGERS.code, id))).await;
        let asked = asked.inspect_err(|_| drop(self.table().get(account, id, self.kit.clock.now()).map(|going| going.waits_for_code = true)))?;
        Ok(asked.id)
    }

    /// Ends it as its person wants, who can begin another at once. The answer is the id of what the runner is asked, if it
    /// is there.
    async fn cancels(&self, account: &Arc<str>, id: &str) -> Answer<Option<String>> {
        {
            let mut table = self.table();
            table.get(account, id, self.kit.clock.now())?;
            self.stops(&mut table, account, id, Stopped::Cancelled, "cancelled");
        }
        Ok(self.runner_stops(account, id).await)
    }

    async fn runner_stops(&self, account: &str, id: &str) -> Option<String> {
        self.workspaces.ask(account, about::<G>(G::TRIGGERS.cancel, id)).await.ok().map(|asked| asked.id)
    }

    /// It is over without its program having said so; `how` is for the log. Whether it went until now.
    fn stops(&self, table: &mut Table<G>, account: &Arc<str>, id: &str, why: Stopped, how: &str) -> bool {
        let Some(of) = table.going.get(account).map(|going| going.of.clone()) else { return false };
        self.ends(table, account, id, done(false, G::says(why, &of)), how)
    }

    fn ends(&self, table: &mut Table<G>, account: &Arc<str>, id: &str, end: StepOf<G>, how: &str) -> bool {
        let Some(going) = table.going.get(account).filter(|going| *going.id == *id) else { return false };
        let (told, id, now) = (told::<G>(going, &end), going.id.clone(), self.kit.clock.now());
        table.going.remove(account);
        while table.over.front().is_some_and(|first| first.until <= now) {
            table.over.pop_front();
        }
        self.kit.log.info(G::CALLED, &[("id", &id), ("how", &how)]);
        self.shows(account, &told);
        table.over.push_back(Over { account: Arc::clone(account), id, until: now + REMEMBERED, told });
        true
    }

    fn shows(&self, account: &Arc<str>, told: &Value) {
        self.kit.live.tell(&Topic::Account(Arc::clone(account)), &Event::new(G::NAME, told));
    }

    /// What goes on, for a page that opens in the middle of it.
    pub fn now(&self, account: &str) -> Option<Value> {
        self.table().going.get(account).map(stands)
    }

    /// How the account's last one ended, for a page that did not hear it.
    pub fn last_end(&self, account: &str) -> Option<Value> {
        let now = self.kit.clock.now();
        self.table().over.iter().rev().find(|over| *over.account == *account && over.until > now).map(|over| over.told.clone())
    }

    fn table(&self) -> MutexGuard<'_, Table<G>> {
        self.table.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Where its person gives what they got and cancels it, below `pages`, and where the runner says its steps, below
    /// `runners`.
    pub fn routes(self: &Arc<Self>, pages: &str, runners: &str) -> Routes {
        let state = || Arc::clone(self);
        Routes::new()
            .at(&format!("{pages}/{{id}}/code"), Who::PERSON, typed::post(give::<G>).with_state(state()))
            .at(&format!("{pages}/{{id}}/cancel"), Who::PERSON, typed::post(cancel::<G>).with_state(state()))
            .at(&format!("{runners}/{{id}}/steps"), Who::WORKSPACE, post(step::<G>).with_state(state()))
    }
}

fn done<L, Q>(ok: bool, Sentence { text, said }: Sentence) -> Step<L, Q> {
    Step::Done { ok, message: text.into(), message_said: said }
}

/// One that goes on, as a page gets it that opens in the middle of it.
fn stands<G: Guide>(Going { id, of, started_at, step, link, .. }: &Going<G>) -> Value {
    let mut stands = json!({ "id": id, G::OF: of, "startedAt": started_at, "step": step });
    if G::LINK_STAYS {
        stands["link"] = json!(link);
    }
    stands
}

/// Both that a page gets of one that has come to this step, for a test of what an area says that they are.
#[cfg(test)]
pub(crate) fn written<G: Guide>(of: G::Of, step: StepOf<G>) -> [Value; 2] {
    let going = Going::<G> { id: "id".into(), of, started_at: Time(0), step: Some(step.clone()), link: None, waits_for_code: false, follows: Arc::new(|_| Ok(())) };
    [stands(&going), told(&going, &step)]
}

/// A step, as a page gets it.
fn told<G: Guide>(going: &Going<G>, step: &StepOf<G>) -> Value {
    let mut told = json!(step);
    told[G::NAME] = json!(going.id);
    told[G::OF] = json!(going.of);
    told
}

fn about<G: Guide>(kind: &'static str, id: &str) -> Trigger {
    Trigger::new(kind).with(G::NAME, id).for_pages(json!({ G::NAME: id }))
}

type This<G> = State<Arc<Guided<G>>>;

/// What came of a cancel: what the runner was asked, if it is there, or that it was over already.
#[derive(Serialize, JsonSchema)]
#[serde(untagged)]
enum Cancelled {
    Now { trigger: Option<String> },
    Before { ok: bool },
}

async fn give<G: Guide>(State(this): This<G>, caller: Caller, Path(id): Path<String>, sent: Body<Sealed>) -> Answer<(StatusCode, Json<Told>)> {
    let given = Sealed::read(sent, &GIVEN).await?;
    let trigger = this.hands(&caller.account, &id, given).await?;
    Ok((StatusCode::ACCEPTED, Json(Told { trigger })))
}

async fn cancel<G: Guide>(State(this): This<G>, caller: Caller, Path(id): Path<String>) -> Answer<(StatusCode, Json<Cancelled>)> {
    match this.cancels(&caller.account, &id).await {
        Ok(trigger) => Ok((StatusCode::ACCEPTED, Json(Cancelled::Now { trigger }))),
        // It is over, as they wish.
        Err(refusal) if refusal.status() == StatusCode::CONFLICT => Ok((StatusCode::OK, Json(Cancelled::Before { ok: true }))),
        Err(refusal) => Err(refusal),
    }
}

async fn step<G: Guide>(State(this): This<G>, caller: Caller, Path(id): Path<String>, sent: Sent) -> Answer<Json<Value>> {
    let step = sent.refused_as(G::WRONG_STEP).json(16 * 1024).await?;
    this.goes_on(&caller, &id, step).await?;
    Ok(Json(json!({ "ok": true })))
}

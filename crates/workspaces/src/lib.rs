//! The hub's side of the workspaces: whether an account's workspace is there, and what is asked of it.
//!
//! A workspace is a container of its own, on the server or on its person's computer. Its runner connects to the hub and
//! never the other way round. While it holds its [line](Lines), the hub asks on it, and the runner answers with a request of
//! its own.
//!
//! ```
//! use serde_json::json;
//! use tilee_kit::Answer;
//! use tilee_rules::names::TileName;
//! use tilee_rules::triggers::Refresh;
//! use tilee_workspaces::{Trigger, Workspaces};
//!
//! async fn refresh(workspaces: &Workspaces, account: &str, tile: TileName) -> Answer<String> {
//!     let names = json!({ "widget": tile });
//!     let trigger = Trigger::new(Refresh { widget: tile, sent: None }).for_pages(names);
//!     let asked = workspaces.ask(account, trigger).await?;
//!     Ok(asked.outcome().await.message.text)
//! }
//! ```

mod answers;
mod bell;
mod commands;
mod holds;
mod jobs;
mod leaving;
mod lines;
mod machines;
mod needs;
mod own;
mod places;
mod running;
mod sleep;
mod socket;
mod stand;
mod tokens;
mod trigger;
mod words;

use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use schemars::JsonSchema;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tilee_kit::limits::{Rate, Wait};
use tilee_kit::live::{Stream, Topic};
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::typed::{self, Body};
use tilee_kit::{Answer, By, Caller, Deleted, Everyone, Kit, Refusal, Routes, Sent, Time, Token, Who, secrets};
use tilee_mail::Post;
use tilee_rules::abilities::{Abilities, Ability};
use tilee_rules::said::Sentence;
use tilee_rules::triggers::Carried;
use tilee_storage::{Back, Profile, WorkspaceMode};
use tokio::net::UnixListener;

use jobs::Jobs;
use needs::Needs;
use running::Question;
use sleep::Sleep;
use tokens::Tokens;

pub use commands::commands;
pub use jobs::{Setup, SetupState};
pub use leaving::{Removal, RemovalsChanged};
pub use lines::{Heard, How, Lines};
pub use needs::{Need, When};
pub use own::Pairing;
pub use places::{Making, Mode};
pub use sleep::{PageOpen, SleepState, Sleeping, Trouble, Why};
pub use stand::Status;
pub use tilee_rules::provisioning::Printed;
pub use tokens::Trusted;
pub use trigger::{Asked, Outcome, Trigger, Unanswered};

/// News: the account's workspace connected. What it has to know at every connection can be sent to it now.
#[derive(Clone, Debug, PartialEq)]
pub struct Arrived {
    pub account: Arc<str>,
}

/// News: the account's workspace went away. It may come back in a moment, or not for months.
#[derive(Clone, Debug, PartialEq)]
pub struct Left {
    pub account: Arc<str>,
}

/// News: the token that a person made for a workspace of their own was used for the first time.
#[derive(Clone, Debug, PartialEq)]
pub struct Paired {
    pub account: Arc<str>,
}

/// News: what [`Workspaces::setup`] says of the account may be something else now.
#[derive(Clone, Debug, PartialEq)]
pub struct SetupChanged {
    pub account: Arc<str>,
}

/// News: the account has no workspace any more, or gets none after all, and its board is on the hub again.
#[derive(Clone, Debug, PartialEq)]
pub struct MovedToHub {
    pub account: Arc<str>,
    pub back: Back,
}

/// Whether something can be brought to a workspace.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Reachable {
    /// It is there.
    Now,
    /// It is there once it is [woken](Workspaces::wake).
    Woken,
    /// It sleeps, and is not woken for this before so long.
    After(Wait),
    /// It is away until its person starts it.
    No,
}

/// News: the server makes no workspace for a person who asked for one. The board is on the hub again.
#[derive(Clone, Debug, PartialEq)]
pub struct RequestEnded {
    pub account: Arc<str>,
    pub why: Ended,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ended {
    /// It could not be made.
    Failed,
    /// Nobody began to make it within a day.
    Expired,
}

impl Ended {
    const fn word(self) -> &'static str {
        match self {
            Self::Failed => "failed",
            Self::Expired => "expired",
        }
    }
}

/// It is noted so often that a workspace without a line was heard from.
const SEEN: Duration = Duration::from_secs(20);

/// What is due within this time counts as a use of the workspace for an operator who wants to stop it for a moment.
const BUSY: Duration = Duration::from_secs(2 * 60);

/// The workspaces of all accounts. Clones are the same ones.
#[derive(Clone)]
pub struct Workspaces {
    kit: Arc<Kit>,
    lines: Lines,
    needs: Needs,
    making: Making,
    tokens: Tokens,
    /// The tokens that people made for workspaces of their own.
    made: Arc<Rate<Arc<str>>>,
    /// Those that came with their token and without a line, a while ago at most.
    seen: Arc<Rate<Arc<str>>>,
    post: Post,
    leaving: leaving::Waits,
    /// The server's own machines, if it has any to make workspaces on.
    machines: Option<Machines>,
}

#[derive(Clone)]
struct Machines {
    jobs: Jobs,
    sleep: Sleep,
    socket: PathBuf,
}

impl Workspaces {
    pub fn new(kit: &Arc<Kit>, env: &Env, post: &Post) -> Result<Self, Wrong> {
        let socket = if kit.settings.is_local() { None } else { socket::place(env)? };
        // The lines tell the machines who came, and those end lines.
        let hears_who_came: Arc<OnceLock<Machines>> = Arc::default();
        let machines = Arc::clone(&hears_who_came);
        let tells = Arc::downgrade(kit);
        let lines = Lines::new(kit, "runners-seen", move |everyone, heard| {
            let Some(kit) = tells.upgrade() else { return Ok(()) };
            stand::seen(&kit, everyone, heard.account)?;
            let account: Arc<str> = heard.account.into();
            let online = match heard.how {
                How::Still => return Ok(()),
                How::Came | How::Again => true,
                How::Left => false,
            };
            let machines = machines.get();
            if let Some(Machines { jobs, sleep, .. }) = machines.filter(|_| online) {
                jobs.runner_came(everyone, &account)?;
                sleep.runner_came(everyone, &account)?;
            }
            let sleep = machines.map(|machines| machines.sleep.status(everyone, &account)).transpose()?.flatten();
            let status = (heard.how != How::Again).then(|| Status::of(everyone, &account, online, sleep)).transpose()?;
            everyone.after(move || {
                if let Some(status) = status {
                    bell::show(&kit, &account, &status);
                }
                if online { kit.tell(&Arrived { account }) } else { kit.tell(&Left { account }) }
            });
            Ok(())
        });
        lines.counted();
        let (needs, tokens) = (Needs::new(&kit.log), Tokens::new(kit, &lines));
        let machines = match socket {
            Some(socket) => {
                let jobs = Jobs::new(kit, &lines, &tokens, post);
                let sleep = Sleep::new(kit, env, &lines, &jobs, post, &needs)?;
                Some(hears_who_came.get_or_init(|| Machines { jobs, sleep, socket }).clone())
            }
            None => None,
        };
        let making = Making::read(env)?;
        let (made, seen, leaving) = (Arc::new(own::tokens_a_day()), Arc::new(Rate::new(1, SEEN).forgetting()), leaving::Waits::of(kit));
        let this = Self { kit: Arc::clone(kit), lines, needs, making, tokens, made, seen, post: post.clone(), leaving, machines };
        let shows = this.clone();
        kit.on(move |RequestEnded { account, .. }: &RequestEnded| shows.tell_pages(account));
        let forgets = this.clone();
        kit.on(move |Deleted { account }: &Deleted| forgets.forget(account));
        bell::tells(kit);
        Ok(this)
    }

    /// Tells the pages of an account how its workspace stands now.
    fn tell_pages(&self, account: &Arc<str>) {
        let (this, account) = (self.clone(), Arc::clone(account));
        _ = self.kit.look_at_all(move |everyone| {
            let status = this.status(everyone, &account)?;
            bell::show(&this.kit, &account, &status);
            Ok(())
        });
    }

    /// Hears the commands of an operator on this machine. If the server has machines, this is also the socket on which their
    /// provisioners reach the hub, with what answers there: of `commands`, which are those of the operator, the scripts on
    /// such a machine may use a few, for the workspaces that are there.
    pub async fn listen<F>(&self, commands: impl Fn(Vec<String>) -> F + Send + Sync + 'static) -> Result<Option<(UnixListener, Router)>, Wrong>
    where
        F: Future<Output = Printed> + Send + 'static,
    {
        if !self.kit.settings.is_local() {
            let all = self.clone();
            running::listen(&self.kit, move |question| all.clone().tells_operator(question));
        }
        match &self.machines {
            Some(Machines { jobs, socket, .. }) => socket::open(socket, &self.kit, jobs, commands).await.map(Some),
            None => Ok(None),
        }
    }

    /// Answers a command that asks the running hub.
    async fn tells_operator(self, question: Question) -> Result<Vec<String>, String> {
        let no_machines = || "this server has no provisioner (PROVISIONER_SOCKET is not set), so its workspaces neither sleep nor wake".to_owned();
        let sleep = self.machines.as_ref().map(|machines| &machines.sleep);
        match question {
            Question::Busy { account } => Ok(self.busy(account.map(Into::into).as_ref()).await),
            Question::Sleep { account, anyway } => sleep.ok_or_else(no_machines)?.put_to_sleep(&account.into(), anyway).await.map(|()| Vec::new()),
            Question::Wake { account } => sleep.ok_or_else(no_machines)?.wake_up(&account.into()).await.map(|()| Vec::new()),
            Question::Trusted { account } => {
                self.kit.tell(&Trusted { account: account.into() });
                Ok(Vec::new())
            }
        }
    }

    /// Has the account's workspace do something: 409 `workspace_offline` when it is not there. The answer is there once it
    /// was asked; how it goes is heard with [`Asked::outcome`]. A workspace that sleeps is woken first if the trigger
    /// [says so](Trigger::wakes).
    pub async fn ask(&self, account: &str, trigger: Trigger) -> Answer<Asked> {
        self.awake_for(account, &trigger).await;
        self.lines.ask(account, trigger).ok_or_else(Refusal::workspace_offline)
    }

    /// What the account's pages know by this id, and wait for, is not asked after all, as what comes before it did not go
    /// well. They hear why, as if the workspace had said it. `names` are what they hear [with it](Trigger::for_pages).
    pub fn gives_up<T: Carried>(&self, account: &Arc<str>, id: &str, names: Value, why: Sentence) {
        let names = if let Value::Object(names) = names { names } else { Map::new() };
        self.kit.live.tell(&Topic::Account(Arc::clone(account)), &Outcome::without(why).event(id, T::KIND, names));
    }

    /// Asks the workspace something that it answers in a form of its own, `T`, which is what the kind of trigger says. An
    /// answer that is no `T` is none.
    ///
    /// A runner answers at `/api/workspace/{notes,assistant,kept,db,action}-answers/{id}`, whichever its kind is told.
    pub async fn ask_for<T: DeserializeOwned + Send + 'static>(&self, account: &str, trigger: Trigger) -> Result<T, Unanswered> {
        self.awake_for(account, &trigger).await;
        self.lines.ask_for(account, trigger).await
    }

    async fn awake_for(&self, account: &str, trigger: &Trigger) {
        if let Some(why) = trigger.wakes {
            self.wake(account, why).await;
        }
    }

    /// Wakes the account's workspace if it sleeps, and waits until it is there: whether it is. That takes a minute at the
    /// longest. Whoever gives up before drops this, and the workspace goes on to wake.
    ///
    /// For somebody else than its account ([`Why::Viewer`], [`Why::Publish`]) one is woken every 10 minutes at most, and
    /// this is `false` in between.
    pub async fn wake(&self, account: &str, why: Why) -> bool {
        match &self.machines {
            Some(machines) => machines.sleep.wake(account, why).await.is_ok(),
            None => self.is_there(account),
        }
    }

    /// Whether the account's workspace could be given something now, for whoever would have to send much before they
    /// [wake](Self::wake) it for that.
    pub fn reachable(&self, everyone: &Everyone<'_>, account: &str, why: Why) -> Answer<Reachable> {
        match &self.machines {
            Some(machines) => machines.sleep.reachable(everyone, account, why),
            None => Ok(if self.is_there(account) { Reachable::Now } else { Reachable::No }),
        }
    }

    /// The same for whoever does not wait until it woke, and goes on when it [arrived](Arrived): whether it is there now.
    /// One that was about to sleep is, and stays. One that did not wake a while ago is not tried again for a routine at once,
    /// but later, if that still [needs](Self::keeps_awake) it.
    pub async fn is_awake_for(&self, account: &str, why: Why) -> bool {
        match &self.machines {
            Some(machines) => machines.sleep.is_awake_for(account, why).await,
            None => self.is_there(account),
        }
    }

    /// Whether the account's workspace is stopped, or on its way to that or back. What is for it may wait: it can be woken.
    #[must_use]
    pub fn sleeps(&self, account: &str) -> bool {
        self.machines.as_ref().is_some_and(|machines| machines.sleep.is_asleep(account))
    }

    /// Whether the account's workspace is on its way: it wakes, or falls asleep first.
    #[must_use]
    pub fn is_waking(&self, account: &str) -> bool {
        self.machines.as_ref().is_some_and(|machines| machines.sleep.is_waking(account))
    }

    /// Whether what waits for the account's workspace is done there without anybody seeing to it: it is there, or sleeps and
    /// is woken for what waits ([`When::Waits`]).
    #[must_use]
    pub fn takes_what_waits(&self, account: &str) -> bool {
        self.is_there(account) || self.machines.as_ref().is_some_and(|machines| machines.sleep.can_wake(account))
    }

    /// Whether the account's workspace sleeps at times. What it finds out for a tile is then worth keeping for when it does.
    #[must_use]
    pub fn may_sleep(&self, account: &str) -> bool {
        self.machines.as_ref().is_some_and(|machines| machines.sleep.is_possible(account))
    }

    /// A page of the account is open for as long as this is kept. It wakes the workspace, which does not sleep meanwhile.
    #[must_use]
    pub fn page(&self, account: &Arc<str>) -> Option<PageOpen> {
        self.machines.as_ref().map(|machines| machines.sleep.page(account))
    }

    /// Has an area say what accounts need their workspaces for, so that none is stopped while it is used, and one that
    /// sleeps is woken in time. `says` is asked every few seconds for all accounts, and often for one: what each needs now
    /// or until the given time. It may say more than that.
    ///
    /// ```
    /// # use tilee_kit::Refusal;
    /// use tilee_workspaces::{Need, When, Why, Workspaces};
    ///
    /// fn routines(workspaces: &Workspaces) {
    ///     workspaces.keeps_awake(|only, until| async move {
    ///         // Those that are due until then, of all accounts or of only one.
    ///         let due = vec![Need { account: "42".into(), when: When::Due(until, Why::Routine), what: format!("a routine is due at {until} (rt_1)") }];
    ///         Ok(due.into_iter().filter(|need| only.as_ref().is_none_or(|only| *only == need.account)).collect())
    ///     });
    /// }
    /// ```
    pub fn keeps_awake<F>(&self, says: impl Fn(Option<Arc<str>>, Time) -> F + Send + Sync + 'static)
    where
        F: Future<Output = Answer<Vec<Need>>> + Send + 'static,
    {
        self.needs.add(says);
    }

    /// What workspaces are used for now or in the next minutes, for an operator: of one a line for each use, and of all a
    /// line for each account.
    async fn busy(&self, account: Option<&Arc<str>>) -> Vec<String> {
        let until = self.kit.clock.now() + BUSY;
        let needed = self.needs.ask(account, until).await;
        if let Some(account) = account {
            return needed.uses(account, until).map(ToOwned::to_owned).collect();
        }
        let accounts: Vec<_> = needed.accounts().cloned().collect();
        let handles = self.kit.look_at_all(move |everyone| {
            let handle = |account: Arc<str>| Ok(everyone.account(&account)?.map(|found| (found.handle, account)));
            accounts.into_iter().filter_map(|account| handle(account).transpose()).collect::<Answer<Vec<_>>>()
        });
        let mut handles = handles.await.unwrap_or_default();
        handles.sort();
        let uses = |account: &Arc<str>| needed.uses(account, until).collect::<Vec<_>>().join("; ");
        handles.iter().map(|(handle, account)| (handle, uses(account))).filter(|(_, uses)| !uses.is_empty()).map(|(handle, uses)| format!("{handle}: {uses}")).collect()
    }

    /// Tells the workspace something, and waits for nothing. `false` when it is not there.
    pub fn tell(&self, account: &str, trigger: Trigger) -> bool {
        self.lines.tell(account, trigger)
    }

    /// Whether the account's workspace is there, and can be asked.
    #[must_use]
    pub fn is_there(&self, account: &str) -> bool {
        self.lines.is_open(account)
    }

    /// Whether it is there, and new enough to do this.
    #[must_use]
    pub fn can(&self, account: &str, ability: Ability) -> bool {
        self.lines.can(account, ability)
    }

    /// How the account's workspace stands, for its pages.
    pub fn status(&self, everyone: &Everyone<'_>, account: &str) -> Answer<Status> {
        let sleep = self.machines.as_ref().map(|machines| machines.sleep.status(everyone, account)).transpose()?.flatten();
        Status::of(everyone, account, self.is_there(account), sleep)
    }

    /// For whom the server makes workspaces, and how many.
    #[must_use]
    pub fn making(&self) -> Making {
        self.making
    }

    /// Has the server make a workspace for the account, whose board is to be in one that the server makes. It is told about
    /// with [`SetupChanged`], and in the end with [`Arrived`]. Without machines, an administrator makes it by hand.
    pub fn make(&self, everyone: &Everyone<'_>, account: &Profile) -> Answer<()> {
        self.machines.as_ref().map_or(Ok(()), |machines| machines.jobs.make(everyone, account))
    }

    /// Has the server make a workspace for a person whose board is on the hub, as it does for whoever is invited, while it has
    /// a place. Whether it does.
    pub fn give(&self, everyone: &Everyone<'_>, person: &Profile) -> Answer<bool> {
        if !self.making.for_the_invited() || person.workspace_mode != WorkspaceMode::Hub || self.making.places(everyone)?.left < 1 {
            return Ok(false);
        }
        everyone.move_workspace(&person.id, WorkspaceMode::Provisioned)?;
        let now = everyone.account(&person.id)?.ok_or_else(|| Refusal::impossible("an account that was moved is gone"))?;
        self.make(everyone, &now)?;
        let (this, account) = (self.clone(), person.id.as_str().into());
        everyone.after(move || this.tell_pages(&account));
        Ok(true)
    }

    /// Where the workspace of an account is on its way, from nothing to one that is ready.
    pub fn setup(&self, everyone: &Everyone<'_>, account: &Profile) -> Answer<Setup> {
        if let Some(setup) = self.machines.as_ref().map(|machines| machines.jobs.setup(everyone, account)).transpose()?.flatten() {
            return Ok(setup);
        }
        // Its board is on the hub, or somebody made one by hand.
        let is_ready = account.workspace_mode == WorkspaceMode::Hub || self.is_there(&account.id) || stand::last_seen(everyone, &account.id)?.is_some();
        Ok(if is_ready { SetupState::Ready.since(None) } else { SetupState::None.since(Some(account.created_at.parse().map_err(Refusal::broken)?)) })
    }

    /// Since when it is believed when the account's workspace itself says that it runs with separate users: since it has the
    /// token that it has now. `None` for a workspace that is not believed at all, as an agent there could say it: one that is
    /// neither on its person's own computer nor marked by whoever made it. [`Trusted`] tells when this may have changed.
    pub fn believed_since(everyone: &Everyone<'_>, account: &str) -> Answer<Option<Time>> {
        tokens::believed_since(everyone, account)
    }

    async fn signed_in(self, Token { secret, route }: Token) -> Answer<Caller> {
        let (token, leaving): (Arc<str>, _) = (secrets::hash(&secret).into(), route.has(Who::LEAVING_WORKSPACE));
        let of = Arc::clone(&token);
        let found = self.kit.look_at_all(move |everyone| Ok(everyone.token(&of, leaving)?)).await?;
        let Some(found) = found else {
            return Err(Refusal::unknown("invalid_token", "the workspace token is not valid (it may have been replaced or revoked)"));
        };
        if found.first_use {
            self.paired(&found.account).await?;
        }
        let account: Arc<str> = found.account.as_str().into();
        // Of those that hold a line it is heard there.
        if !self.is_there(&account) && self.seen.take(Arc::clone(&account), self.kit.clock.now()).is_ok() {
            let (kit, account) = (Arc::clone(&self.kit), Arc::clone(&account));
            // Nobody waits for that.
            drop(self.kit.change_all(move |everyone| stand::seen(&kit, everyone, &account)));
        }
        Ok(workspace(&account, token, leaving))
    }

    /// What the runners ask for, and the tokens they do it with. A hub without accounts has no workspaces.
    #[must_use]
    pub fn routes(&self) -> Routes {
        if self.kit.settings.is_local() {
            return Routes::new();
        }
        let signs_in = self.clone();
        Routes::new()
            .at("/api/workspace/triggers", Who::WORKSPACE, get(line).with_state(self.clone()))
            .at("/api/workspace/triggers/{trigger}/result", Who::LEAVING_WORKSPACE, post(outcome).with_state(self.clone()))
            .and(answers::routes(&self.lines))
            .at("/api/wake", Who::PERSON, typed::post(try_again).with_state(self.clone()))
            .at("/api/account", Who::PERSON, typed::patch(allow_sleep).with_state(self.clone()))
            .at("/api/admin/workspaces/{handle}/retry", Who::OPERATOR, typed::post(make_again).with_state(self.clone()))
            .and(own::routes(self))
            .takes("bw_", move |token| signs_in.clone().signed_in(token))
    }
}

async fn line(State(workspaces): State<Workspaces>, caller: Caller, headers: HeaderMap) -> Stream {
    let can = headers.get("x-board-knows").and_then(|said| said.to_str().ok()).unwrap_or_default();
    // It stays while the account is being deleted, as it is asked then to sign its agents out.
    let caller = if let By::Workspace { token } = &caller.by { workspace(&caller.account, Arc::clone(token), true) } else { caller };
    workspaces.lines.open(&caller.account, &caller, Abilities::said_in(can))
}

async fn outcome(State(workspaces): State<Workspaces>, caller: Caller, Path(trigger): Path<String>, sent: Sent) -> Answer<Json<Value>> {
    workspaces.lines.take_outcome(&caller.account, &trigger, sent).await
}

/// How the workspace of whoever wants it awake stands now.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "WakeResponse")]
struct Waking {
    workspace: Status,
}

/// "Try again", after the workspace did not wake. The page hears the rest as events.
async fn try_again(State(workspaces): State<Workspaces>, caller: Caller) -> Answer<(StatusCode, Json<Waking>)> {
    let workspace = workspaces.kit.clone().change_all(move |everyone| {
        if let Some(machines) = &workspaces.machines {
            machines.sleep.try_again(everyone, &caller.account)?;
        }
        workspaces.status(everyone, &caller.account)
    });
    Ok((StatusCode::ACCEPTED, Json(Waking { workspace: workspace.await? })))
}

/// The job that makes the workspace again.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "WorkspaceJob")]
struct MadeAgain {
    job: String,
}

/// Whoever runs the server has a workspace made again that could not be made.
async fn make_again(State(workspaces): State<Workspaces>, Path(handle): Path<String>) -> Answer<(StatusCode, Json<MadeAgain>)> {
    let queued = workspaces.kit.clone().change_all(move |everyone| {
        let handle = handle.trim().to_lowercase();
        let unknown = || Refusal::missing("unknown_account", format!("there is no account \"{}\"", handle.chars().take(40).collect::<String>()));
        let account = everyone.called(&handle)?.ok_or_else(unknown)?;
        let Some(machines) = &workspaces.machines else {
            let why = format!("this server has no provisioner (PROVISIONER_SOCKET is not set): make the workspace on the server with scripts/add-workspace {handle}");
            return Err(Refusal::conflict("no_provisioner", why));
        };
        let failed = "the last try to make this workspace has not failed: it is still going, it ended well, or there was none";
        machines.jobs.make_again(everyone, &account)?.ok_or_else(|| Refusal::conflict("not_failed", failed))
    });
    Ok((StatusCode::ACCEPTED, Json(MadeAgain { job: queued.await? })))
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "AccountSettings")]
struct Settings {
    /// Whether the account's workspace may sleep.
    sleep: bool,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "AccountSettingsResponse")]
struct SettingsNow {
    sleep: bool,
    workspace: Status,
}

/// The account lets its workspace sleep, or no longer.
async fn allow_sleep(State(workspaces): State<Workspaces>, caller: Caller, sent: Body<Settings>) -> Answer<Json<SettingsNow>> {
    let Settings { sleep: on } = sent.json(1024).await?;
    let workspace = workspaces.kit.clone().change_all(move |everyone| {
        match &workspaces.machines {
            Some(machines) => machines.sleep.allow(everyone, &caller.account, on)?,
            // It is kept for when there are some.
            None => sleep::allow(everyone, &caller.account, on)?,
        }
        workspaces.status(everyone, &caller.account)
    });
    Ok(Json(SettingsNow { sleep: on, workspace: workspace.await? }))
}

/// The account's workspace with this token. `leaving`: also while the account is being deleted.
fn workspace(account: &str, token: Arc<str>, leaving: bool) -> Caller {
    let (of, holds): (Arc<str>, _) = (account.into(), Arc::clone(&token));
    Caller::new(account, By::Workspace { token }, move |everyone| Ok(everyone.holds(&of, &holds, leaving)?))
}

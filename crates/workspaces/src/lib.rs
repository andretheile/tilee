//! The hub's side of the workspaces: whether an account's workspace is there, and what is asked of it.
//!
//! A workspace is a container of its own, on the server or on its person's computer. Its runner connects to the hub and
//! never the other way round. While it holds its [line](Lines), the hub asks on it, and the runner answers with a request of
//! its own.
//!
//! ```
//! use serde_json::json;
//! use tilee_kit::Answer;
//! use tilee_workspaces::{Trigger, Workspaces};
//!
//! async fn refresh(workspaces: &Workspaces, account: &str, tile: &str) -> Answer<String> {
//!     let trigger = Trigger::new("refresh").with("widget", tile).for_pages(json!({ "widget": tile }));
//!     let asked = workspaces.ask(account, trigger).await?;
//!     Ok(asked.outcome().await.message.text)
//! }
//! ```

mod answers;
mod holds;
mod jobs;
mod lines;
mod machines;
mod socket;
mod stand;
mod tokens;
mod trigger;

use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use serde::de::DeserializeOwned;
use serde_json::Value;
use tilee_kit::live::{Event, Stream, Topic};
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, By, Caller, Everyone, Kit, Refusal, Routes, Sent, Time, Token, Who, secrets};
use tilee_rules::abilities::{Abilities, Ability};
use tilee_rules::mails::{Mail, Report};
use tilee_storage::{Back, Profile, WorkspaceMode};

use jobs::Jobs;
use tokens::Tokens;

pub use jobs::{Setup, SetupState};
pub use lines::{Heard, How, Lines};
pub use socket::Printed;
pub use stand::Status;
pub use tokens::Trusted;
pub use trigger::{Asked, Outcome, Trigger, Unanswered};

/// News: the account's workspace connected. What it has to know at every connection can be sent to it now.
#[derive(Clone, Debug, PartialEq)]
pub struct Arrived {
    pub account: Arc<str>,
    /// No workspace of the account was ever there before.
    pub first: bool,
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

/// What is written to people about workspaces. It is queued in the very change that it tells of, and so it is sent exactly
/// when that is kept.
pub trait Writes: Send + Sync + 'static {
    fn to_person(&self, everyone: &Everyone<'_>, account: &str, mail: &Mail<'_>) -> Answer<()>;

    /// To those who run the server.
    fn to_operators(&self, everyone: &Everyone<'_>, report: &Report<'_>) -> Answer<()>;
}

/// The workspaces of all accounts. Clones are the same ones.
#[derive(Clone)]
pub struct Workspaces {
    kit: Arc<Kit>,
    lines: Lines,
    /// The server's own machines, if it has any to make workspaces on.
    machines: Option<Machines>,
}

#[derive(Clone)]
struct Machines {
    jobs: Jobs,
    socket: PathBuf,
}

impl Workspaces {
    pub fn new(kit: &Arc<Kit>, env: &Env, writes: impl Writes) -> Result<Self, Wrong> {
        let socket = if kit.settings.is_local() { None } else { socket::place(env)? };
        // The lines tell the jobs who came, and the jobs end lines.
        let hears_who_came: Arc<OnceLock<Jobs>> = Arc::default();
        let jobs = Arc::clone(&hears_who_came);
        let tells = Arc::downgrade(kit);
        let lines = Lines::new(kit, "runners-seen", move |everyone, heard| {
            let first = stand::seen(everyone, heard.account)?;
            let Some(kit) = tells.upgrade() else { return Ok(()) };
            let account: Arc<str> = heard.account.into();
            let online = match heard.how {
                How::Still => return Ok(()),
                How::Came | How::Again => true,
                How::Left => false,
            };
            if let Some(jobs) = jobs.get().filter(|_| online) {
                jobs.runner_came(everyone, &account)?;
            }
            let status = (heard.how != How::Again).then(|| Status::of(everyone, &account, online)).transpose()?;
            everyone.after(move || {
                if let Some(status) = status {
                    kit.live.tell(&Topic::Account(Arc::clone(&account)), &Event::new("workspace", &status));
                }
                if online { kit.tell(&Arrived { account, first }) } else { kit.tell(&Left { account }) }
            });
            Ok(())
        });
        let machines = socket.map(|socket| {
            let jobs = Jobs::new(kit, &lines, &Tokens::new(kit, &lines), Arc::new(writes));
            Machines { jobs: hears_who_came.get_or_init(|| jobs).clone(), socket }
        });
        Ok(Self { kit: Arc::clone(kit), lines, machines })
    }

    /// Has the provisioners of the server's machines reach the hub, if it has machines. `commands` is an administrator's
    /// command, of which the scripts on such a machine may use a few, for the workspaces that are there.
    pub async fn listen<F>(&self, commands: impl Fn(Vec<String>) -> F + Send + Sync + 'static) -> Result<(), Wrong>
    where
        F: Future<Output = Printed> + Send + 'static,
    {
        match &self.machines {
            Some(Machines { jobs, socket }) => socket::serve(socket, &self.kit, jobs, commands).await,
            None => Ok(()),
        }
    }

    /// Has the account's workspace do something: 409 `workspace_offline` when it is not there. The answer is there once it
    /// was asked; how it goes is heard with [`Asked::outcome`].
    pub async fn ask(&self, account: &str, trigger: Trigger) -> Answer<Asked> {
        self.lines.ask(account, trigger).ok_or_else(Refusal::workspace_offline)
    }

    /// Asks the workspace something that it answers in a form of its own, `T`, which is what the kind of trigger says. An
    /// answer that is no `T` is none.
    ///
    /// A runner answers at `/api/workspace/{notes,assistant,kept,db}-answers/{id}`, whichever its kind is told.
    pub async fn ask_for<T: DeserializeOwned + Send + 'static>(&self, account: &str, trigger: Trigger) -> Result<T, Unanswered> {
        self.lines.ask_for(account, trigger).await
    }

    /// Tells the workspace something, and waits for nothing. `false` when it is not there.
    pub fn tell(&self, account: &str, trigger: &Trigger) -> bool {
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
        Status::of(everyone, account, self.is_there(account))
    }

    /// Has the server make a workspace for the account, whose board is to be in one that the server makes. It is told about
    /// with [`SetupChanged`], and in the end with [`Arrived`]. Without machines, an administrator makes it by hand.
    pub fn make(&self, everyone: &Everyone<'_>, account: &Profile) -> Answer<()> {
        self.machines.as_ref().map_or(Ok(()), |machines| machines.jobs.make(everyone, account).map(drop))
    }

    /// Tries once more to make a workspace that could not be made; the id of what is done for it. 409 `not_failed` when that
    /// is not how it stands, and 409 `no_provisioner` without machines.
    pub fn make_again(&self, everyone: &Everyone<'_>, account: &Profile) -> Answer<String> {
        self.jobs(&format!(": make the workspace on the server with scripts/add-workspace {}", account.handle))?.make_again(everyone, account)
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

    /// Makes a token for the provisioner of the machine of this name, which lets it in. The one it has counts no more.
    pub fn let_in(&self, everyone: &Everyone<'_>, machine: &str) -> Answer<String> {
        self.jobs("")?.let_in(everyone, machine)
    }

    /// Nothing waits any more for a machine that is gone for good: 409 `machine_connected` when it is there.
    pub fn forget_machine(&self, everyone: &Everyone<'_>, machine: &str) -> Answer<()> {
        self.jobs("")?.forget(everyone, machine)
    }

    /// `otherwise`: what can be done without machines.
    fn jobs(&self, otherwise: &str) -> Answer<&Jobs> {
        let without = || Refusal::conflict("no_provisioner", format!("this server has no provisioner (PROVISIONER_SOCKET is not set){otherwise}"));
        self.machines.as_ref().map(|machines| &machines.jobs).ok_or_else(without)
    }

    /// Since when it is believed when the account's workspace itself says that it runs with separate users: since it has the
    /// token that it has now. `None` for a workspace that is not believed at all, as an agent there could say it: one that is
    /// neither on its person's own computer nor marked by whoever made it. [`Trusted`] tells when this may have changed.
    pub fn believed_since(everyone: &Everyone<'_>, account: &str) -> Answer<Option<Time>> {
        tokens::believed_since(everyone, account)
    }

    /// What the runners ask for, and the tokens they do it with. A hub without accounts has no workspaces.
    #[must_use]
    pub fn routes(&self) -> Routes {
        if self.kit.settings.is_local() {
            return Routes::new();
        }
        let kit = Arc::clone(&self.kit);
        Routes::new()
            .at("/api/workspace/triggers", Who::WORKSPACE, get(line).with_state(self.clone()))
            .at("/api/workspace/triggers/{trigger}/result", Who::LEAVING_WORKSPACE, post(outcome).with_state(self.clone()))
            .and(answers::routes(&self.lines))
            .takes("bw_", move |token| signed_in(Arc::clone(&kit), token))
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

async fn signed_in(kit: Arc<Kit>, Token { secret, route }: Token) -> Answer<Caller> {
    let (token, leaving): (Arc<str>, _) = (secrets::hash(&secret).into(), route.has(Who::LEAVING_WORKSPACE));
    let (of, tells) = (Arc::clone(&token), Arc::clone(&kit));
    let found = kit.look_at_all(move |everyone| {
        let found = everyone.token(&of, leaving)?;
        if let Some(found) = found.as_ref().filter(|found| found.first_use) {
            tells.tell(&Paired { account: found.account.as_str().into() });
        }
        Ok(found)
    });
    match found.await? {
        Some(found) => Ok(workspace(&found.account, token, leaving)),
        None => Err(Refusal::unknown("invalid_token", "the workspace token is not valid (it may have been replaced or revoked)")),
    }
}

/// The account's workspace with this token. `leaving`: also while the account is being deleted.
fn workspace(account: &str, token: Arc<str>, leaving: bool) -> Caller {
    let (of, holds): (Arc<str>, _) = (account.into(), Arc::clone(&token));
    Caller::new(account, By::Workspace { token }, move |everyone| Ok(everyone.holds(&of, &holds, leaving)?))
}

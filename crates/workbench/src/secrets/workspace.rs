//! The secrets of a workspace. Its runner says which there are, whenever it connects and when one changed.
//!
//! Only a workspace with separate users has any: elsewhere an agent could read them. As an agent there could also say
//! that there are separate users, the runner's word counts only from when on [`Workspaces::believed_since`] says.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use axum::Json;
use axum::extract::{Path, State as Has};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::get;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_boards::{Boards, View};
use tilee_kit::archive::{self, About, With};
use tilee_kit::live::{Event, Topic};
use tilee_kit::typed::{self, Body};
use tilee_kit::{Account, Answer, Caller, Deleted, Kit, Refusal, Routes, Sent, Who};
use tilee_rules::secrets::MAX;
use tilee_storage::{Record, Time};
use tilee_workspaces::{Left, Status, Trigger, Trusted, Why, Workspaces};

use super::{Held, Report};
use crate::Told;
use crate::connectors;
use crate::sealed::{self, PublicKey, Sealed};

pub(crate) struct Secrets {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    boards: Boards,
    runners: Runners,
}

/// What the runner of a workspace with separate users said last.
#[derive(Serialize, Deserialize)]
struct Reported {
    secrets: Vec<Held>,
    at: Time,
}

impl Record for Reported {
    const KIND: &'static str = "secrets-report";

    /// There is one of an account.
    fn id(&self) -> &str {
        ""
    }
}

/// The names in their person's account's archive. Their values never leave the workspace, and are in the archive's part of
/// that. An import puts none here: the runner that comes with the workspace says what there is.
#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Archived {
    secrets: Names,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Names {
    names: Vec<Held>,
}

impl archive::Archived for Archived {
    const FIELDS: &'static [&'static str] = &["secrets"];

    fn take_own(&mut self, own: &Account<'_>, _: With) -> Answer<()> {
        self.secrets.names = own.get::<Reported>("")?.map(|reported| reported.secrets).unwrap_or_default();
        Ok(())
    }

    fn is_right(&self) -> Result<(), String> {
        if self.secrets.names.len() > MAX { Err(format!("secrets.names: more than {MAX}")) } else { Ok(()) }
    }

    fn about(&self, _: With, _: Time) -> About {
        let names: Vec<_> = self.secrets.names.iter().map(|held| &*held.name).collect();
        About { counts: vec![("secrets", names.len().into())], told: vec![("secrets", names.into())], ..About::default() }
    }
}

/// What is known of the runners since the hub started, by their accounts.
#[derive(Clone, Default)]
struct Runners(Arc<Mutex<HashMap<Arc<str>, Runner>>>);

#[derive(Clone, Default)]
struct Runner {
    /// For what its person types for it. It makes a new one whenever it starts.
    key: Option<PublicKey>,
    /// When it said that it has no separate users.
    without: Option<Time>,
}

/// Whether the workspace keeps secrets.
#[derive(Debug, PartialEq)]
pub(crate) enum State {
    /// These, by name. The key is that of the runner that is connected.
    Keeps(Vec<Held>, Option<PublicKey>),
    /// It has no separate users.
    NotProtected,
    /// It did not say yet whether it has.
    NotReported,
}

/// Why the workspace is given no secrets.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "SecretsUnavailable")]
pub(crate) enum WhyNot {
    NotProtected,
    NotReported,
}

impl State {
    /// `since` is from when on the runner is believed.
    fn of(since: Option<Time>, reported: Option<Reported>, runner: Runner) -> Self {
        let counts = |at: Time| since.is_some_and(|since| at >= since);
        match reported.filter(|reported| counts(reported.at)) {
            _ if since.is_none() || runner.without.is_some_and(counts) => Self::NotProtected,
            Some(reported) => Self::Keeps(reported.secrets, runner.key),
            None => Self::NotReported,
        }
    }

    pub fn keeps(&self) -> bool {
        matches!(self, Self::Keeps(..))
    }

    /// Those that are set.
    pub fn held(self) -> Vec<Held> {
        if let Self::Keeps(held, _) = self { held } else { Vec::new() }
    }

    /// Why it keeps none, for its person's page.
    pub fn why_not(&self) -> Option<WhyNot> {
        match self {
            Self::Keeps(..) => None,
            Self::NotProtected => Some(WhyNot::NotProtected),
            Self::NotReported => Some(WhyNot::NotReported),
        }
    }

    /// For what its person types for it alone.
    pub fn key(&self) -> Option<&PublicKey> {
        if let Self::Keeps(_, key) = self { key.as_ref() } else { None }
    }
}

impl Secrets {
    pub fn new(kit: &Arc<Kit>, workspaces: &Workspaces, boards: &Boards) -> Arc<Self> {
        let runners = Runners::default();
        let (left, deleted) = (runners.clone(), runners.clone());
        kit.on(move |Left { account }: &Left| {
            if let Some(runner) = left.all().get_mut(account) {
                runner.key = None;
            }
        });
        kit.on(move |Deleted { account }: &Deleted| _ = deleted.all().remove(account));
        let live = kit.live.clone();
        kit.on(move |Trusted { account }: &Trusted| {
            for what in ["secrets", "agents"] {
                live.tell(&Topic::Account(Arc::clone(account)), &Event::changed(what));
            }
        });
        Arc::new(Self { kit: Arc::clone(kit), workspaces: workspaces.clone(), boards: boards.clone(), runners })
    }

    pub async fn state(&self, account: &str) -> Answer<State> {
        let of = account.to_owned();
        let since = self.kit.look_at_all(move |everyone| Workspaces::believed_since(everyone, &of)).await?;
        let runner = self.runners.get(account);
        self.kit.look(account, move |own| Ok(State::of(since, own.get("")?, runner))).await
    }

    pub async fn is_protected(&self, account: &str) -> Answer<bool> {
        Ok(self.state(account).await?.keeps())
    }

    /// The secrets that are set, or why the workspace is given none.
    pub async fn held(&self, account: &str) -> Answer<Vec<Held>> {
        match self.state(account).await? {
            State::Keeps(held, _) => Ok(held),
            // It would say so once it is there.
            State::NotReported if !self.workspaces.is_there(account) => Err(Refusal::workspace_offline()),
            State::NotReported | State::NotProtected => Err(Refusal::conflict(
                "workspace_not_protected",
                "your workspace does not run with separate users yet, so it cannot keep secrets; it needs an update by your administrator first",
            )),
        }
    }

    /// Has the workspace do something with a secret. The account's pages hear how it went.
    async fn ask(&self, account: &str, trigger: Trigger, secret: &str) -> Answer<(StatusCode, Json<Told>)> {
        let asked = self.workspaces.ask(account, trigger.for_pages(json!({ "name": secret })).wakes(Why::Secret)).await?;
        Ok((StatusCode::ACCEPTED, Json(Told { trigger: asked.id })))
    }
}

impl Runners {
    fn get(&self, account: &str) -> Runner {
        self.all().get(account).cloned().unwrap_or_default()
    }

    fn all(&self) -> MutexGuard<'_, HashMap<Arc<str>, Runner>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

type This = Has<Arc<Secrets>>;

pub(crate) fn routes(this: &Arc<Secrets>) -> Routes {
    let state = || Arc::clone(this);
    Routes::new()
        .at("/api/secrets", Who::PERSON, typed::get(list).with_state(state()))
        .at("/api/secrets/{name}", Who::PERSON, typed::put(set).delete(delete).with_state(state()))
        .at("/api/workspace/secrets", Who::WORKSPACE, get(names).put(report).with_state(state()))
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "Secrets")]
struct Shown {
    /// Whether the workspace can keep secrets.
    available: bool,
    reason: Option<WhyNot>,
    /// Null while its runner is not there, or did not say it yet.
    public_key: Option<PublicKey>,
    workspace: Status,
    secrets: Vec<super::Shown>,
    wanted: Vec<super::Wanted>,
}

async fn list(Has(this): This, caller: Caller) -> Answer<Json<Shown>> {
    let account = &caller.account;
    let state = this.state(account).await?;
    let used = super::used(&*this.boards.board(account, View::Draft).await?, None);
    let (workspaces, of) = (this.workspaces.clone(), Arc::clone(account));
    let workspace = this.kit.look_at_all(move |everyone| workspaces.status(everyone, &of)).await?;
    let (available, reason, public_key) = (state.keeps(), state.why_not(), state.key().cloned());
    let (secrets, wanted) = super::beside(state.held(), used);
    Ok(Json(Shown { available, reason, public_key, workspace, secrets, wanted }))
}

async fn set(Has(this): This, caller: Caller, Path(name): Path<String>, sent: Body<Sealed>) -> Answer<(StatusCode, Json<Told>)> {
    let name = super::name(&name)?;
    let value = sealed::read(sent, &super::VALUE).await?;
    if super::is_full(&this.held(&caller.account).await?, &name) {
        return Err(Refusal::conflict("too_many_secrets", format!("your workspace keeps at most {MAX} secrets; delete one first")));
    }
    this.ask(&caller.account, super::sets(&name, value), &name).await
}

async fn delete(Has(this): This, caller: Caller, Path(name): Path<String>) -> Answer<(StatusCode, Json<Told>)> {
    let name = super::name(&name)?;
    this.held(&caller.account).await?;
    this.ask(&caller.account, super::deletes(&name), &name).await
}

/// For the agent that writes tiles: which secrets there are for their scripts, and which are missing.
async fn names(Has(this): This, caller: Caller) -> Answer<impl IntoResponse> {
    let account = Arc::clone(&caller.account);
    let state = this.state(&account).await?;
    let draft = this.boards.board(&account, View::Draft).await?;
    let connectors = this.kit.look_at_all(move |everyone| connectors::held(everyone, &account)).await?;
    let of = |held: Vec<Held>, connector: Option<&str>| (super::names(&held), super::beside(held, super::used(&draft, connector)).1);
    let connectors = connectors.into_iter().map(|(name, held)| {
        let (secrets, wanted) = of(held, Some(&name));
        json!({ "name": name, "secrets": secrets, "wanted": wanted })
    });
    let connectors: Vec<Value> = connectors.collect();
    let available = state.keeps();
    let (secrets, wanted) = of(state.held(), None);
    Ok(Json(json!({ "available": available, "secrets": secrets, "wanted": wanted, "connectors": connectors })))
}

async fn report(Has(this): This, caller: Caller, sent: Sent) -> Answer<impl IntoResponse> {
    let Report { secrets, public_key, is_protected } = Report::read(sent).await?;
    let account = Arc::clone(&caller.account);
    let believed = move |everyone: &tilee_kit::Everyone<'_>| {
        caller.still(everyone)?;
        Workspaces::believed_since(everyone, &caller.account)
    };
    let (of, saw) = (Arc::clone(&account), Arc::clone(&this));
    let keep = this.kit.change_if(&account, believed, move |own, since| {
        let before = State::of(since, own.get("")?, saw.runners.get(&of));
        let at = own.now();
        // Of a workspace without separate users nothing is kept, and what one said before goes.
        let runner = if is_protected {
            own.put(&Reported { secrets, at })?;
            Runner { key: Some(public_key), without: None }
        } else {
            own.delete::<Reported>("")?;
            Runner { key: None, without: Some(at) }
        };
        let now = State::of(since, own.get("")?, runner.clone());
        own.after(move || {
            saw.runners.all().insert(Arc::clone(&of), runner);
            let changed = [(before != now, "secrets"), (before.keeps() != now.keeps(), "agents")];
            for (_, what) in changed.into_iter().filter(|(changed, _)| *changed) {
                saw.kit.live.tell(&Topic::Account(Arc::clone(&of)), &Event::changed(what));
            }
        });
        Ok(())
    });
    keep.await?;
    // To a workspace without separate users this says that its report was heard, and that it has no secrets.
    Ok(Json(json!({ "ok": true, "stored": is_protected })))
}

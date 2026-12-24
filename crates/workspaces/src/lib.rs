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
mod commands;
mod lines;
mod stand;
mod trigger;

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use serde::de::DeserializeOwned;
use serde_json::Value;
use tilee_kit::live::{Event, Stream, Topic};
use tilee_kit::{Answer, By, Caller, Everyone, Kit, Refusal, Routes, Sent, Time, Token, Who, secrets};
use tilee_rules::abilities::{Abilities, Ability};

pub use commands::commands;
pub use lines::{Heard, How, Lines};
pub use stand::Status;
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

/// The workspaces of all accounts. Clones are the same ones.
#[derive(Clone)]
pub struct Workspaces {
    kit: Arc<Kit>,
    lines: Lines,
}

impl Workspaces {
    #[must_use]
    pub fn new(kit: &Arc<Kit>) -> Self {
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
            let status = (heard.how != How::Again).then(|| Status::of(everyone, &account, online)).transpose()?;
            everyone.after(move || {
                if let Some(status) = status {
                    kit.live.tell(&Topic::Account(Arc::clone(&account)), &Event::new("workspace", &status));
                }
                if online { kit.tell(&Arrived { account, first }) } else { kit.tell(&Left { account }) }
            });
            Ok(())
        });
        Self { kit: Arc::clone(kit), lines }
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

    /// Since when it is believed when the account's workspace itself says that it runs with separate users: always, once an
    /// administrator marked it; since its token was made, for one on its person's own computer; `None` for any other, as an
    /// agent there could say it.
    pub fn believed_since(everyone: &Everyone<'_>, account: &str) -> Answer<Option<Time>> {
        stand::believed_since(everyone, account)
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

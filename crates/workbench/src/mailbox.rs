//! The mailbox that a person connects for their assistant, which reads it in their workspace (`MAILBOXES`). The page
//! encrypts the user name and the password for the runner, which alone has them; none of it is kept or logged here.
//!
//! What is kept is what the runner says that it holds, whenever it connects and when that changed: the server's name, since
//! when, and whether the server refused the password. The page asks for it anew then.

use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use axum::routing::put;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_kit::live::{Event, Topic};
use tilee_kit::typed::{self, Body};
use tilee_kit::{Answer, Caller, Kit, Own, Refusal, Routes, Sent, Who};
use tilee_rules::addresses::MailServer;
use tilee_rules::said::Said;
use tilee_rules::triggers::{MailDelete, MailSet, MailTest};
use tilee_storage::{Record, Time};
use tilee_workspaces::{Outcome, Status, Trigger, Why, Workspaces};
use tokio::sync::oneshot;

use crate::is_on_hub;
use crate::sealed::{self, Limit, PublicKey, Sealed};
use crate::secrets::{Secrets, WhyNot};

pub(crate) struct Mailboxes {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    secrets: Arc<Secrets>,
}

/// What the runner holds.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Mailbox {
    server: MailServer,
    set_at: Time,
    /// Since when it is known that the server refuses the user name or the password.
    refused_at: Option<Time>,
}

impl Record for Mailbox {
    const KIND: &'static str = "mailbox";

    /// There is one of an account.
    fn id(&self) -> &str {
        ""
    }
}

/// How the runner says it, and the page gets it.
#[derive(Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[schemars(rename = "MailboxHeld")]
struct Shown {
    server: MailServer,
    set_at: Time,
    refused: bool,
}

impl From<Mailbox> for Shown {
    fn from(Mailbox { server, set_at, refused_at }: Mailbox) -> Self {
        Self { server, set_at, refused: refused_at.is_some() }
    }
}

/// What a person wants of their mailbox, which counts once their runner did it.
enum Wish {
    Set(MailServer),
    Test,
    Delete,
}

impl Wish {
    /// What the runner holds after this answer.
    fn after(self, outcome: &Outcome, before: Option<Mailbox>, now: Time) -> Option<Mailbox> {
        let code = outcome.message.said.as_ref().map(|said| said.code.as_str());
        match self {
            Self::Set(server) if outcome.ok => Some(Mailbox { server, set_at: now, refused_at: None }),
            Self::Delete if outcome.ok => None,
            Self::Test if outcome.ok => before.map(|before| before.refused(false, now)),
            Self::Test if code == Some("mail.failed.auth") => before.map(|before| before.refused(true, now)),
            // What was kept is not so.
            Self::Test if code == Some("mail.not_connected") => None,
            _ => before,
        }
    }
}

impl Mailbox {
    fn refused(self, refused: bool, now: Time) -> Self {
        Self { refused_at: refused.then(|| self.refused_at.unwrap_or(now)), ..self }
    }
}

/// The runner's word, and the mailbox as it is after it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "MailboxAnswer")]
struct Answered {
    ok: bool,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    message_said: Option<Said>,
    mailbox: Option<Shown>,
}

const SIGN_IN: Limit = Limit { most: 4096, too_large: ("mailbox_too_large", "the user name and the password may have at most 4 KB together"), invalid: "invalid_mailbox" };

impl Mailboxes {
    pub fn new(kit: &Arc<Kit>, workspaces: &Workspaces, secrets: &Arc<Secrets>) -> Arc<Self> {
        Arc::new(Self { kit: Arc::clone(kit), workspaces: workspaces.clone(), secrets: Arc::clone(secrets) })
    }

    /// Refuses whoever acts for a page account, as the assistant of each of its managers would read it, and whoever has no
    /// workspace.
    async fn is_for(&self, caller: &Caller) -> Answer<()> {
        if caller.person() != Some(&caller.account) {
            return Err(Refusal::forbidden("mailbox_not_for_page_account", "a mailbox is for your own account only: stop acting for the page account first"));
        }
        let account = Arc::clone(&caller.account);
        if self.kit.look_at_all(move |everyone| is_on_hub(everyone, &account)).await? {
            return Err(Refusal::conflict("no_workspace", "your board has no workspace, and a mailbox is read in one"));
        }
        Ok(())
    }

    async fn kept(&self, account: &Arc<str>) -> Answer<Option<Shown>> {
        self.kit.look(account, |own| Ok(own.get::<Mailbox>("")?.map(Shown::from))).await
    }

    /// Asks the runner, and keeps what follows from its answer, also when whoever wanted it does not wait for that.
    async fn asks(self: Arc<Self>, account: &Arc<str>, wish: Wish, trigger: Trigger) -> Answer<Json<Answered>> {
        let asked = self.workspaces.ask(account, trigger.wakes(Why::Secret)).await?;
        let (this, account) = (Arc::clone(&self), Arc::clone(account));
        let (says, said) = oneshot::channel();
        self.kit.work.stay(async move {
            let outcome = asked.outcome().await;
            let answer = this.kit.change(&account, {
                let this = Arc::clone(&this);
                move |own| {
                    let before = own.get::<Mailbox>("")?;
                    let now = this.keeps(own, before.clone(), wish.after(&outcome, before, own.now()))?;
                    Ok(Answered { ok: outcome.ok, message: outcome.message.text, message_said: outcome.message.said, mailbox: now.map(Shown::from) })
                }
            });
            let answer = answer.await;
            if let Err(Err(refusal)) = says.send(answer) {
                this.kit.log.warn("mailbox.answer", &[("account", &format_args!("@{account}")), ("error", &refusal)]);
            }
        });
        said.await.unwrap_or_else(|_| Err(Refusal::workspace_offline())).map(Json)
    }

    /// Keeps what the runner holds, and tells the pages when it is something else than before.
    fn keeps(self: &Arc<Self>, own: &Own<'_>, before: Option<Mailbox>, now: Option<Mailbox>) -> Answer<Option<Mailbox>> {
        if now != before {
            match &now {
                Some(now) => own.put(now)?,
                None => _ = own.delete::<Mailbox>("")?,
            }
            let (this, account) = (Arc::clone(self), own.id().into());
            own.after(move || this.kit.live.tell(&Topic::Account(account), &Event::changed("mailbox")));
        }
        Ok(now)
    }
}

type This = State<Arc<Mailboxes>>;

pub(crate) fn routes(this: &Arc<Mailboxes>) -> Routes {
    // Where the server does not offer them, nobody is told that there could be any.
    if !this.kit.settings.mailboxes {
        return Routes::new();
    }
    let state = || Arc::clone(this);
    Routes::new()
        .at("/api/mailbox", Who::PERSON, typed::get(show).put(set).delete(delete).with_state(state()))
        .at("/api/mailbox/test", Who::PERSON, typed::post(test).with_state(state()))
        .at("/api/workspace/mailbox", Who::WORKSPACE, put(held).with_state(state()))
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "MailboxStands")]
struct Stands {
    available: bool,
    reason: Option<WhyNot>,
    mailbox: Option<Shown>,
    public_key: Option<PublicKey>,
    workspace: Status,
}

async fn show(State(this): This, caller: Caller) -> Answer<Json<Stands>> {
    this.is_for(&caller).await?;
    let account = caller.account;
    let (state, mailbox) = (this.secrets.state(&account).await?, this.kept(&account).await?);
    let workspaces = this.workspaces.clone();
    let workspace = this.kit.look_at_all(move |everyone| workspaces.status(everyone, &account)).await?;
    Ok(Json(Stands { available: state.keeps(), reason: state.why_not(), mailbox, public_key: state.key().cloned(), workspace }))
}

/// The name of the server, and beside it the user name and the password for the runner alone.
#[derive(JsonSchema)]
#[schemars(rename = "MailboxSignIn")]
struct SignIn {
    #[schemars(flatten)]
    sealed: Sealed,
    server: MailServer,
}

impl SignIn {
    async fn read(sent: Body<Self>) -> Answer<Self> {
        let (sealed, server) = sealed::read_beside(sent, Some("server"), &SIGN_IN).await?;
        let server = serde_json::from_value(server).map_err(|_| Refusal::invalid("invalid_server", "the server is a host name in lower case, such as imap.example.org"))?;
        Ok(Self { sealed, server })
    }
}

async fn set(State(this): This, caller: Caller, sent: Body<SignIn>) -> Answer<Json<Answered>> {
    let SignIn { sealed, server } = SignIn::read(sent).await?;
    this.is_for(&caller).await?;
    this.secrets.held(&caller.account).await?;
    let trigger = Trigger::new(MailSet { server: server.clone(), sign_in: sealed });
    this.asks(&caller.account, Wish::Set(server), trigger).await
}

async fn test(State(this): This, caller: Caller) -> Answer<Json<Answered>> {
    this.is_for(&caller).await?;
    this.secrets.held(&caller.account).await?;
    if this.kept(&caller.account).await?.is_none() {
        return Err(Refusal::conflict("no_mailbox", "no mailbox is connected"));
    }
    this.asks(&caller.account, Wish::Test, Trigger::new(MailTest {})).await
}

async fn delete(State(this): This, caller: Caller) -> Answer<Json<Answered>> {
    this.is_for(&caller).await?;
    this.secrets.held(&caller.account).await?;
    this.asks(&caller.account, Wish::Delete, Trigger::new(MailDelete {})).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Report {
    /// Said also when there is none.
    #[serde(deserialize_with = "Option::deserialize")]
    mailbox: Option<Shown>,
}

async fn held(State(this): This, caller: Caller, sent: Sent) -> Answer<Json<Value>> {
    let Report { mailbox } = sent.json(1024).await?;
    let kit = Arc::clone(&this.kit);
    let keep = kit.change_as(&caller, move |own| {
        let before = own.get::<Mailbox>("")?;
        let known = before.as_ref().and_then(|before| before.refused_at);
        let now = mailbox.map(|Shown { server, set_at, refused }| Mailbox { server, set_at, refused_at: known }.refused(refused, own.now()));
        this.keeps(own, before, now)
    });
    keep.await?;
    Ok(Json(json!({ "ok": true })))
}

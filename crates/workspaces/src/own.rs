//! What a person chooses for their board, on a server that leaves it to them: a workspace of their own, which they connect
//! with a token that they make here, or one that the server makes, which they ask for here. Otherwise the board is on the
//! hub.

use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::limits::Rate;
use tilee_kit::typed::{Body, post};
use tilee_kit::{Answer, Asks, Caller, Confirmed, Everyone, Place, Refusal, Routes, Time, Who, WithPassword};
use tilee_rules::mails::Mail;
use tilee_storage::{self as storage, Profile, WorkspaceMode, WorkspaceRequest};

use crate::{Mode, MovedToHub, Paired, Workspaces};

/// The first use of each is mailed about, and nobody is to fill the mailbox of whose password they have.
const TOKENS_A_DAY: usize = 10;
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

pub(crate) fn tokens_a_day() -> Rate<Arc<str>> {
    Rate::new(TOKENS_A_DAY, DAY)
}

/// What a person has chosen for their board, and what else they may choose.
#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Pairing {
    mode: WorkspaceMode,
    server_mode: Mode,
    has_token: bool,
    /// The person made it.
    own_token: bool,
    token_created_at: Option<String>,
    online: bool,
    last_seen: Option<Time>,
    /// Whether the server makes workspaces for those who ask.
    managed_available: bool,
    /// How many more it can make for them.
    managed_slots_left: i64,
    /// The person asked for one, and waits.
    request: Option<WorkspaceRequest>,
}

pub(crate) fn routes(workspaces: &Workspaces) -> Routes {
    let state = || workspaces.clone();
    Routes::new().at("/api/me/workspace/token", Who::PERSON, post(make_token).delete(end_token).with_state(state())).at(
        "/api/me/workspace/request-managed",
        Who::PERSON,
        post(ask_for_one).with_state(state()),
    )
}

impl Workspaces {
    /// How the workspace of the caller is paired, who is a person that acts for themselves: 403 `acting_for_another` for
    /// anybody else, and 404 `not_offered` where the server makes all workspaces, or has no boards.
    pub fn pairing(&self, everyone: &Everyone<'_>, caller: &Caller) -> Answer<Pairing> {
        let person = self.may_choose(everyone, caller)?;
        let token = everyone.workspace_token(&person.id)?;
        let status = self.status(everyone, &person.id)?;
        let managed_available = self.makes_for_those_who_ask();
        Ok(Pairing {
            mode: person.workspace_mode,
            server_mode: self.making.mode,
            has_token: token.is_some(),
            own_token: token.as_ref().is_some_and(|token| token.own),
            token_created_at: token.map(|token| token.created_at),
            online: status.online,
            last_seen: status.last_seen,
            managed_available,
            managed_slots_left: if managed_available { self.making.places(everyone)?.left } else { 0 },
            request: everyone.requested(&person.id)?,
        })
    }

    fn makes_for_those_who_ask(&self) -> bool {
        self.machines.is_some() && self.making.mode == Mode::Hybrid
    }

    /// The account of a person who acts for themselves and has a choice.
    fn may_choose(&self, everyone: &Everyone<'_>, caller: &Caller) -> Answer<Profile> {
        let why = match self.making.mode {
            Mode::Provisioned => Some("this server makes the workspaces itself (WORKSPACE_MODE=provisioned): there is no workspace of your own to connect here"),
            Mode::None => Some("this server is the chat alone (BOARDS=off): there is no board here that could have a workspace"),
            Mode::Byo | Mode::Hybrid => None,
        };
        if let Some(why) = why {
            return Err(Refusal::missing("not_offered", why));
        }
        if caller.person() != Some(&caller.account) {
            return Err(Refusal::forbidden("acting_for_another", "a workspace of your own is for your own account only: stop acting for the page account first"));
        }
        everyone.account(&caller.account)?.ok_or_else(not_signed_in)
    }

    /// The same, of somebody whose workspace is not the server's.
    fn may_have_own(&self, everyone: &Everyone<'_>, caller: &Caller) -> Answer<Profile> {
        let person = self.may_choose(everyone, caller)?;
        if person.workspace_mode == WorkspaceMode::Provisioned {
            let why = "this account's workspace is made and run by the server: there is no token of your own to make, replace or remove";
            return Err(Refusal::conflict("managed_workspace", why));
        }
        Ok(person)
    }

    /// Has the person show again that it is them, as whoever has the token has their board.
    async fn confirms(&self, asks: Asks, sent: Body<WithPassword>) -> Answer<Confirmed> {
        let (this, caller) = (self.clone(), asks.caller.clone());
        self.kit.look_at_all(move |everyone| this.may_have_own(everyone, &caller)).await?;
        let WithPassword { password } = sent.json_if_any(16 * 1024).await?;
        self.kit.confirm(asks, password, Place::Workspace).await
    }

    /// The token that a person made is used for the first time. It may be somebody else who has their password, so they
    /// are told by mail as well.
    pub(crate) async fn paired(&self, person: &str) -> Answer<()> {
        let (person, post, kit): (Arc<str>, _, _) = (person.into(), self.post.clone(), Arc::clone(&self.kit));
        let told = self.kit.change_all(move |everyone| {
            if let Some(handle) = everyone.handle(&person)? {
                let time = everyone.now().to_string()[..19].replace('T', " ");
                post.tell(everyone, &person, &Mail::WorkspaceConnected { handle: &handle, time: &time })?;
            }
            kit.log.info("workspace.own-token-first-use", &[("account", &format_args!("@{person}"))]);
            everyone.after(move || kit.tell(&Paired { account: person }));
            Ok(())
        });
        told.await
    }
}

/// The one answer that has the token in it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "WorkspaceToken")]
struct Made {
    token: String,
    hub_url: String,
    created_at: Time,
    mode: WorkspaceMode,
}

/// Where the board lives from now on.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "WorkspaceMoved")]
struct Moved {
    ok: bool,
    mode: WorkspaceMode,
}

/// Makes a token for a workspace of the person's own, or a new one. Whoever is connected with the one before goes at once.
async fn make_token(State(workspaces): State<Workspaces>, asks: Asks, sent: Body<WithPassword>) -> Answer<(StatusCode, Confirmed, Json<Made>)> {
    let (caller, kit) = (asks.caller.clone(), Arc::clone(&workspaces.kit));
    let confirmed = workspaces.confirms(asks, sent).await?;
    workspaces.made.take(Arc::clone(&caller.account), kit.clock.now()).map_err(|wait| {
        let message = format!("at most {TOKENS_A_DAY} workspace tokens a day are made for one account; try again tomorrow");
        Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_tokens", message).retry_after(wait)
    })?;
    let made = kit.change_all(move |everyone| {
        caller.still(everyone)?;
        let person = workspaces.may_have_own(everyone, &caller)?;
        let token = workspaces.tokens.make_own(everyone, &person.id)?;
        // A board on the hub waits then for the workspace to take it over.
        everyone.move_workspace(&person.id, WorkspaceMode::Byo)?;
        everyone.after(move || workspaces.tell_pages(&caller.account));
        Ok((token, everyone.now()))
    });
    let (token, created_at) = made.await?;
    let made = Made { token, hub_url: kit.settings.origin.as_str().to_owned(), created_at, mode: WorkspaceMode::Byo };
    Ok((StatusCode::CREATED, confirmed, Json(made)))
}

/// Ends it, and the board is on the hub again.
async fn end_token(State(workspaces): State<Workspaces>, asks: Asks, sent: Body<WithPassword>) -> Answer<(Confirmed, Json<Moved>)> {
    let (caller, kit) = (asks.caller.clone(), Arc::clone(&workspaces.kit));
    let confirmed = workspaces.confirms(asks, sent).await?;
    let ended = kit.change_all(move |everyone| {
        caller.still(everyone)?;
        let person = workspaces.may_have_own(everyone, &caller)?;
        workspaces.tokens.end_any(everyone, &person.id)?;
        let moved = everyone.move_workspace(&person.id, WorkspaceMode::Hub)?;
        everyone.after(move || {
            if let Some(back) = moved.and_then(|moved| moved.back) {
                workspaces.kit.tell(&MovedToHub { account: Arc::clone(&caller.account), back });
            }
            workspaces.tell_pages(&caller.account);
        });
        Ok(())
    });
    ended.await?;
    Ok((confirmed, Json(Moved { ok: true, mode: WorkspaceMode::Hub })))
}

/// Has the server make a workspace for the person, while it has places left.
async fn ask_for_one(State(workspaces): State<Workspaces>, caller: Caller) -> Answer<(StatusCode, Json<Moved>)> {
    let kit = Arc::clone(&workspaces.kit);
    let asked = kit.change_all(move |everyone| {
        let person = workspaces.may_choose(everyone, &caller)?;
        let Some(machines) = workspaces.machines.as_ref().filter(|_| workspaces.makes_for_those_who_ask()) else {
            return Err(Refusal::conflict("managed_unavailable", "this server makes no workspaces; you can run one on your own computer instead"));
        };
        machines.jobs.request(everyone, &person, workspaces.making.most)?.map_err(|why| match why {
            storage::Refusal::NoPlacesLeft => {
                Refusal::conflict("no_places_left", "every place for a workspace on this server is taken; you can run one on your own computer instead")
            }
            storage::Refusal::NotHub => Refusal::conflict("already_has_workspace", "this account has a workspace already: disconnect your own workspace first"),
            _ => not_signed_in(),
        })?;
        everyone.after(move || workspaces.tell_pages(&caller.account));
        Ok(())
    });
    asked.await?;
    Ok((StatusCode::ACCEPTED, Json(Moved { ok: true, mode: WorkspaceMode::Provisioned })))
}

fn not_signed_in() -> Refusal {
    Refusal::unknown("not_signed_in", "sign in first")
}

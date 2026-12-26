//! `/api/other-servers`: what a person shares with people on other servers, and what they are offered there and take. It is
//! for their session alone, so that no agent, script or app shares anything with another server or takes anything from one.
//!
//! To share takes two steps. The first says what would be shared with whom, and the second confirms that and nothing else.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_boards::View;
use tilee_kit::typed::{Body, delete, get, post};
use tilee_kit::{Answer, By, Caller, Refusal, Routes, Time, Who};
use tilee_rules::addresses::Person;
use tilee_rules::manifest::{Manifest, Words};
use tilee_rules::names::TileName;
use tilee_servers::keys::Random;
use tilee_servers::{Account, Given, No, Proposal, Reason, Received, ServerName, Servers, Standing, State as Stands, Title, Titles, Trouble, Wish};
use tilee_storage::Named;

use super::taken::{From, address_of, owner_of};
use super::{OtherServers, refused, travels};

/// Two short texts.
const BODY_MOST: usize = 4 * 1024;

pub(super) fn routes(servers: &Arc<OtherServers>) -> Routes {
    let this = || Arc::clone(servers);
    Routes::new()
        .at("/api/other-servers", Who::PERSON, get(all).with_state(this()))
        .at("/api/other-servers/given", Who::PERSON, post(propose).with_state(this()))
        .at("/api/other-servers/given/confirm", Who::PERSON, post(confirm).with_state(this()))
        .at("/api/other-servers/given/{share}", Who::PERSON, delete(stop).with_state(this()))
        .at("/api/other-servers/received/{server}/{share}/accept", Who::PERSON, post(accept).with_state(this()))
        .at("/api/other-servers/received/{server}/{share}", Who::PERSON, delete(leave).with_state(this()))
}

/// What both sides of a share say of it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "FarShare")]
struct Share {
    share: Random,
    title: Titles,
    state: Stands,
    /// For one that ended.
    why: Option<Reason>,
    offered_at: Time,
    answered_at: Option<Time>,
    ended_at: Option<Time>,
}

/// A tile that somebody here shares with a person on another server, or offers to them.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct GivenAway {
    #[serde(flatten)]
    share: Share,
    widget: String,
    /// By their whole address.
    person: String,
    /// What they call themselves, once they took it.
    name: Option<String>,
    /// Their server has yet to hear of it, or of its end.
    on_its_way: bool,
}

/// A tile that somebody on another server shares with a person here, or offers to them.
#[derive(Serialize, JsonSchema)]
pub(crate) struct TakenIn {
    #[serde(flatten)]
    share: Share,
    #[serde(rename = "ref")]
    address: String,
    owner: Named,
    server: From,
}

impl GivenAway {
    fn of(given: Given) -> Self {
        let Given { share, widget, titles, server, handle, name, state, why, offered_at, answered_at, ended_at, on_its_way, .. } = given;
        let share = Share { share, title: titles, state, why, offered_at: Time(offered_at), answered_at: answered_at.map(Time), ended_at: ended_at.map(Time) };
        Self { share, widget, person: format!("{handle}@{server}"), name, on_its_way }
    }
}

impl TakenIn {
    pub fn of(servers: &Servers, received: &Received) -> tilee_servers::Result<Self> {
        let Received { share, titles, server, state, why, offered_at, answered_at, ended_at, .. } = received;
        let share = Share {
            share: *share,
            title: titles.clone(),
            state: *state,
            why: *why,
            offered_at: Time(*offered_at),
            answered_at: answered_at.map(Time),
            ended_at: ended_at.map(Time),
        };
        Ok(Self { share, address: address_of(received), owner: owner_of(received), server: From::of(servers, server)? })
    }
}

/// What a tile is called in each language that it has.
fn titles(manifest: &Manifest) -> Titles {
    let title = |words: &Option<Words>| Some(Title { title: words.as_ref()?.title.clone()? });
    Titles { title: manifest.title.clone(), en: title(&manifest.en), de: title(&manifest.de) }
}

impl OtherServers {
    /// What a tile is called that can go to another server.
    async fn titles(&self, owner: &str, tile: &str) -> Answer<Titles> {
        let board = self.boards.board(owner, View::Published).await?;
        let not_published = || Refusal::conflict("not_published", format!("\"{tile}\" is not in your published board: a widget can be shared once your agent has committed it"));
        let manifest = &board.tiles.get(tile).ok_or_else(not_published)?.manifest;
        if !travels(manifest) {
            return Err(Refusal::conflict("stays_here", format!("\"{tile}\" cannot be shared with another server: only a tile with a page of its own can")));
        }
        Ok(titles(manifest))
    }

    /// Somebody of this server, as the other one learns them.
    async fn person(&self, account: &Arc<str>) -> Answer<Account> {
        let id = Arc::clone(account);
        let account = self.kit.look_at_all(move |everyone| Ok(everyone.account(&id)?)).await?;
        account.map(|account| Account { id: account.id, handle: account.handle, name: account.name }).ok_or_else(gone)
    }
}

fn gone() -> Refusal {
    refused(No::Gone, "that server")
}

/// A code holds for the session that asked for it, and for no other one of the same person.
fn session_of(caller: &Caller) -> Answer<String> {
    match &caller.by {
        By::Session { session, .. } => Ok(session.to_string()),
        _ => Err(Refusal::impossible("somebody without a session shares with another server")),
    }
}

/// The newest first, with what ended within the last year.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "OtherServers")]
struct All {
    given: Vec<GivenAway>,
    received: Vec<TakenIn>,
}

async fn all(State(this): State<Arc<OtherServers>>, caller: Caller) -> Answer<Json<All>> {
    let look = this.records(move |servers| {
        let given = servers.given(&caller.account)?.into_iter().map(GivenAway::of).collect();
        let received = servers.received(&caller.account)?.iter().map(|share| TakenIn::of(servers, share)).collect::<tilee_servers::Result<_>>()?;
        Ok(All { given, received })
    });
    look.await.map(Json)
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "FarShareWanted")]
struct Wanted {
    widget: TileName,
    /// By their whole address.
    person: String,
}

/// What would be shared, for the person to look at, and the code that confirms exactly this.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ShareProposal")]
struct Proposed {
    code: Random,
    until: Time,
    widget: String,
    title: Titles,
    person: String,
    server: ServerName,
    standing: Standing,
}

async fn propose(State(this): State<Arc<OtherServers>>, caller: Caller, sent: Body<Wanted>) -> Answer<(StatusCode, Json<Proposed>)> {
    let Wanted { widget, person } = sent.json(BODY_MOST).await?;
    let Some(Person { handle, server: Some(server) }) = Person::read(&person, &this.name) else {
        return Err(Refusal::invalid("no_address", "name somebody on another server by their full address, such as mira@tilee.example"));
    };
    let titles = this.titles(&caller.account, &widget).await?;
    let too_many = |wait| Refusal::too_many(wait, "you named many people on other servers within an hour; try again later");
    this.proposals.take(Arc::clone(&caller.account), this.kit.clock.now()).map_err(too_many)?;
    let to = ServerName::parse(&server).map_err(|_| refused(No::Server(Trouble::Unknown), &server))?;
    // Whoever wants to share with somebody there wants to know now whether that server can be reached.
    let meets = to.clone();
    if let Some(card) = this.records(move |servers| servers.meet(&meets)).await? {
        this.carry(card).await;
    }
    let wish = Wish { session: session_of(&caller)?, owner: this.person(&caller.account).await?, widget: widget.into(), titles, handle: handle.into(), server: to };
    let Proposal { code, until, widget, titles, handle, server, standing } = this.records_about(&server, move |servers| servers.propose(wish)).await?;
    let person = format!("{handle}@{server}");
    Ok((StatusCode::CREATED, Json(Proposed { code, until: Time(until), widget, title: titles, person, server, standing })))
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "ShareConfirmed")]
struct Confirmed {
    code: String,
}

async fn confirm(State(this): State<Arc<OtherServers>>, caller: Caller, sent: Body<Confirmed>) -> Answer<(StatusCode, Json<GivenAway>)> {
    let Confirmed { code } = sent.json(BODY_MOST).await?;
    let code = Random::parse(&code).map_err(|_| Refusal::invalid("invalid_body", "the body is { \"code\" }"))?;
    let (session, owner) = (session_of(&caller)?, Arc::clone(&caller.account));
    let tile = this.records(move |servers| Ok(servers.proposed(&session, &owner, &code).map(str::to_owned))).await?;
    let titles = this.titles(&caller.account, &tile.ok_or_else(|| refused(No::Code, "that server"))?).await?;
    let session = session_of(&caller)?;
    let given = this.records(move |servers| servers.confirm(&session, &caller.account, &code, &titles)).await?;
    this.given_is(&given);
    this.send_soon();
    Ok((StatusCode::CREATED, Json(GivenAway::of(given))))
}

/// Takes a share or an offer back.
async fn stop(State(this): State<Arc<OtherServers>>, caller: Caller, Path(share): Path<String>) -> Answer<Json<GivenAway>> {
    let share = Random::parse(&share).map_err(|_| gone())?;
    let given = this.records(move |servers| servers.stop(&caller.account, &share)).await?;
    this.given_is(&given);
    this.send_soon();
    Ok(Json(GivenAway::of(given)))
}

async fn accept(State(this): State<Arc<OtherServers>>, caller: Caller, Path(which): Path<(String, String)>) -> Answer<Json<TakenIn>> {
    let person = this.person(&caller.account).await?;
    this.answers(which, move |servers, server, share| servers.accept(&person, server, share)).await
}

/// Declines an offer, or gives a tile back.
async fn leave(State(this): State<Arc<OtherServers>>, caller: Caller, Path(which): Path<(String, String)>) -> Answer<Json<TakenIn>> {
    this.answers(which, move |servers, server, share| servers.leave(&caller.account, server, share)).await
}

impl OtherServers {
    async fn answers(
        &self,
        (server, share): (String, String),
        answer: impl FnOnce(&mut Servers, &ServerName, &Random) -> tilee_servers::Result<Received> + Send + 'static,
    ) -> Answer<Json<TakenIn>> {
        let (Ok(from), Ok(share)) = (ServerName::parse(&server), Random::parse(&share)) else { return Err(gone()) };
        let answered = self.records_about(&server, move |servers| {
            let received = answer(servers, &from, &share)?;
            let shown = TakenIn::of(servers, &received)?;
            Ok((received, shown))
        });
        let (received, shown) = answered.await?;
        self.received_is(&received);
        self.send_soon();
        Ok(Json(shown))
    }
}

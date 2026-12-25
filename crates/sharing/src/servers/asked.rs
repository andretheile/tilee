//! What other servers ask of this one, without a sign-in and judged by their signatures alone: its card, and its inbox. No
//! cookie or token that comes with a message is looked at.

use std::sync::Arc;

use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, StatusCode, Uri, header};
use axum::response::{IntoResponse as _, Response};
use axum::routing::{MethodRouter, get, post};
use tilee_boards::View;
use tilee_kit::clients::Client;
use tilee_kit::{Answer, Refusal, Routes, Sent, Who};
use tilee_rules::names::TileName;
use tilee_servers::signed::INBOX;
use tilee_servers::{About, Account, CARD, DataText, Fact, Page, Step};
use tilee_storage::State as Stands;

use super::carrying::{as_headers, signature_in};
use super::{OtherServers, travels};

/// What another server says is short; the tiles are in the answers to what this one asks.
const MESSAGE_MOST: usize = 64 * 1024;
/// How the contents of a tile that holds nothing yet are called.
const NOTHING: &str = "none";

pub(super) fn routes(servers: &Arc<OtherServers>) -> Routes {
    let this = || Arc::clone(servers);
    Routes::new()
        .at(CARD, Who::SERVICE, get(card).with_state(this()))
        .at(CARD, Who::SERVICE, MethodRouter::new().post(only_get).put(only_get).patch(only_get).delete(only_get))
        .at(INBOX, Who::SERVICE, post(inbox).with_state(this()))
        .at(INBOX, Who::SERVICE, MethodRouter::new().get(only_post).put(only_post).patch(only_post).delete(only_post))
}

async fn card(State(this): State<Arc<OtherServers>>, client: Client) -> Answer<Response> {
    this.count(client)?;
    Ok(as_said(this.records(|servers| Ok(servers.card())).await?))
}

async fn inbox(State(this): State<Arc<OtherServers>>, client: Client, headers: HeaderMap, sent: Sent) -> Answer<Response> {
    this.count(client)?;
    let is_too_large = |refusal: &Refusal| refusal.status() == StatusCode::PAYLOAD_TOO_LARGE;
    let too_large = || Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "a message has at most 64 KB");
    let body = sent.bytes(MESSAGE_MOST).await.map_err(|refusal| if is_too_large(&refusal) { too_large() } else { refusal })?;
    this.receive(&headers, String::from_utf8_lossy(&body).into_owned()).await
}

async fn only_get(uri: Uri) -> Refusal {
    takes(&uri, "GET")
}

async fn only_post(uri: Uri) -> Refusal {
    takes(&uri, "POST")
}

fn takes(uri: &Uri, method: &'static str) -> Refusal {
    let refusal = Refusal::new(StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed", format!("{} takes {method}", uri.path()));
    refusal.header(header::ALLOW, HeaderValue::from_static(method))
}

/// An answer as the records have it, which signed it.
fn as_said(tilee_servers::Answer { status, headers, body }: tilee_servers::Answer) -> Response {
    let kept = [(header::CONTENT_TYPE, HeaderValue::from_static("application/json")), (header::CACHE_CONTROL, HeaderValue::from_static("no-store"))];
    (StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR), as_headers(&headers), kept, body).into_response()
}

impl OtherServers {
    fn count(&self, client: Client) -> Answer<()> {
        self.requests.take(client, self.kit.clock.now()).map_err(|wait| Refusal::too_many(wait, "too many requests; try again in a minute"))
    }

    async fn receive(self: &Arc<Self>, headers: &HeaderMap, body: String) -> Answer<Response> {
        let headers = signature_in(headers);
        let mut step = self.records(move |servers| servers.receive(&headers, body)).await?;
        loop {
            match step {
                Step::Answer { answer, news } => {
                    self.tell(news);
                    // To hear from a server may be what something waited for.
                    self.send_soon();
                    return Ok(as_said(answer));
                }
                Step::Ask { question, about } => {
                    let fact = self.find_out(about).await?;
                    let Some(next) = self.records(move |servers| servers.reply(&question, fact)).await? else {
                        // It waited for too long, and whoever asked is gone by now.
                        return Ok((StatusCode::SERVICE_UNAVAILABLE, axum::Json(serde_json::json!({}))).into_response());
                    };
                    step = next;
                }
            }
        }
    }

    async fn find_out(self: &Arc<Self>, about: About) -> Answer<Fact> {
        match about {
            About::Card { sending } => {
                self.carry(sending).await;
                Ok(Fact::Asked)
            }
            About::Person { handle } => {
                let find = self.kit.look_at_all(move |everyone| {
                    let Some(person) = everyone.called(&handle)?.filter(|account| account.is_person()) else { return Ok(None) };
                    Ok((everyone.state(&person.id)? == Stands::Served).then_some(person.id))
                });
                Ok(Fact::Person { id: find.await? })
            }
            About::Tile { owner, widget, have } => match TileName::try_from(widget) {
                Ok(tile) => self.published(owner, tile, have.page.as_deref(), have.data.as_deref()).await,
                Err(_) => Ok(Fact::Gone),
            },
        }
    }

    /// A tile as its owner has it published now, without what the other server has already.
    async fn published(&self, owner: String, name: TileName, page: Option<&str>, data: Option<&str>) -> Answer<Fact> {
        let account = owner.clone();
        let look = self.kit.look_at_all(move |everyone| Ok((everyone.account(&account)?, everyone.state(&account)?)));
        let (Some(account), state) = look.await? else { return Ok(Fact::Gone) };
        let board = self.boards.board(&owner, View::Published).await?;
        if state != Stands::Served || !board.is_sent() {
            return Ok(Fact::NotNow);
        }
        let Some((tile, html)) = board.tiles.get(&name).filter(|tile| travels(&tile.manifest)).and_then(|tile| Some((tile, tile.page()?))) else { return Ok(Fact::Gone) };
        let held = self.kit.look(&owner, move |own| Ok(own.contents(&name)?)).await?;
        let held = held.map_or_else(
            || DataText { version: NOTHING.to_owned(), at: None, value: "null".to_owned() },
            |held| DataText { version: held.updated_at.to_string(), at: Some(held.updated_at.to_string()), value: held.json },
        );
        Ok(Fact::Tile {
            from: Account { id: account.id, handle: account.handle, name: account.name },
            manifest: serde_json::to_string(&tile.manifest.for_others())?,
            page: (page != Some(&tile.revision)).then(|| Page { version: tile.revision.clone(), html: html.to_owned() }),
            data: Some(held).filter(|held| data != Some(&held.version)),
        })
    }
}

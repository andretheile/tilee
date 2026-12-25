//! What every socket of `bin/board` does alike, in a workspace and at a connector: it looks at whose the program is that
//! asks, and passes on to the hub what that one may ask for there.

use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use axum::body::{Body, Bytes, to_bytes};
use axum::extract::connect_info::{ConnectInfo, Connected};
use axum::extract::{Request, State};
use axum::http::header::{CONTENT_LENGTH, CONTENT_TYPE};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::serve::IncomingStream;
use axum::{Json, Router};
use serde::Serialize;
use serde_json::json;
use tilee_clock::Time;
use tilee_log::Log;
use tilee_rules::names::TileName;
use tokio::net::UnixListener;

use crate::callers::{Caller, Callers, Does, Place, Script};
use crate::hub::{Hub, HubFailure, Passed};
use crate::scripts::Refreshes;

/// How long the hub has for what is asked of it.
pub(super) const WITHIN: Duration = Duration::from_secs(30);
/// The builder waits for a script that it has the hub run.
const SCRIPT_WITHIN: Duration = Duration::from_secs(170);
const BODY_MAX: usize = 2 * 1024 * 1024;
/// More lines a minute than this about what programs do are left out of the log.
const LINES: u32 = 60;

/// Who is at the other end of a connection, as the kernel says.
#[derive(Clone)]
pub(super) struct Peer {
    pub user: u32,
    process: i32,
    place: Place,
}

impl Connected<IncomingStream<'_, UnixListener>> for Peer {
    fn connect_info(stream: IncomingStream<'_, UnixListener>) -> Self {
        let who = stream.io().peer_cred().ok();
        let (user, process) = (who.map_or(u32::MAX, |who| who.uid()), who.and_then(|who| who.pid()).unwrap_or_default());
        Self { user, process, place: Place::of(user, process) }
    }
}

/// Why something is not done: a word for programs and a sentence for whoever wrote the script.
#[derive(Debug)]
pub(super) struct No {
    status: StatusCode,
    code: &'static str,
    pub said: String,
    /// The caller may not do this, and why, for the log.
    is_forbidden: Option<String>,
}

pub(super) fn no(status: StatusCode, code: &'static str, said: impl Into<String>) -> No {
    No { status, code, said: said.into(), is_forbidden: None }
}

pub(super) fn forbidden(code: &'static str, why: impl Into<String>, said: String) -> No {
    No { is_forbidden: Some(why.into()), ..no(StatusCode::FORBIDDEN, code, said) }
}

impl IntoResponse for No {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "error": { "code": self.code, "message": self.said } }))).into_response()
    }
}

impl From<HubFailure> for No {
    fn from(_: HubFailure) -> Self {
        no(StatusCode::BAD_GATEWAY, "hub_unreachable", "The runner cannot reach the hub right now.")
    }
}

impl IntoResponse for Passed {
    fn into_response(self) -> Response {
        let kind = self.content_type.unwrap_or(HeaderValue::from_static("application/json"));
        (self.status, [(CONTENT_TYPE, kind)], self.body).into_response()
    }
}

/// What programs find at a socket.
pub(super) trait Answers: Clone + Send + Sync + 'static {
    fn answer(&self, peer: &Peer, path: &str, request: Request) -> impl Future<Output = Result<Response, No>> + Send;

    fn log(&self) -> &Log;
}

/// Answers there for as long as this is held.
pub(super) async fn serve<A: Answers>(answers: A, listener: UnixListener) -> Infallible {
    let answers = Router::new().fallback(answer::<A>).with_state(answers);
    // It has no end, and each connection has its own faults.
    let _ = axum::serve(listener, answers.into_make_service_with_connect_info::<Peer>()).await;
    std::future::pending().await
}

async fn answer<A: Answers>(State(answers): State<A>, ConnectInfo(peer): ConnectInfo<Peer>, request: Request) -> Response {
    let (method, path) = (request.method().clone(), request.uri().path().to_owned());
    answers.answer(&peer, &path, request).await.unwrap_or_else(|no| {
        if let Some(why) = &no.is_forbidden {
            let path: String = path.chars().take(120).collect();
            answers.log().warn("socket.refused", &[("uid", &peer.user), ("pid", &peer.process), ("method", &method), ("path", &path), ("reason", why)]);
        }
        no.into_response()
    })
}

/// The way through a socket to the hub.
#[derive(Clone)]
pub struct Door {
    callers: Callers,
    refreshes: Refreshes,
    pub(super) hub: Hub,
    pub(super) log: Log,
}

impl Door {
    pub fn new(callers: Callers, refreshes: Refreshes, hub: Hub, log: &Log) -> Self {
        Self { callers, refreshes, hub, log: log.limited(LINES) }
    }

    /// Whose a program is.
    pub(super) async fn caller(&self, peer: &Peer) -> Option<Arc<Caller>> {
        self.callers.at(&peer.place).await
    }

    /// The refresh window of the script's own tile is over for the day.
    pub(super) fn end_window(&self, caller: &Caller, method: &Method) -> Result<Response, No> {
        #[derive(Serialize)]
        struct Ended {
            ended: bool,
            already: bool,
            until: Time,
        }
        let Caller::Script(Script { tile, does: Does::Refresh, .. }) = caller else {
            let said = format!(
                "Only a widget's refresh script ends that widget's refresh window, and this request came from {caller}. To try it, run the script with bin/board refresh <widget>."
            );
            return Err(forbidden("not_a_refresh_script", format!("window end: {caller}"), said));
        };
        is(method, &Method::POST)?;
        let (until, already) = self.refreshes.end_window(tile).map_err(|why| no(StatusCode::CONFLICT, why.code, why.message))?;
        Ok(Json(Ended { ended: true, already, until }).into_response())
    }

    /// Passes the request on as it is. `with` says for whom, unless it goes in the name of whose the runner's token is.
    pub(super) async fn pass_on(&self, caller: &Caller, path: &str, mut with: HeaderMap, request: Request) -> Result<Response, No> {
        let method = request.method().clone();
        let is_script_run =
            path.starts_with("/api/workspace/refresh/") && request.uri().query().is_some_and(|query| query.split('&').any(|part| part.split('=').next() == Some("wait")));
        let within = if is_script_run { SCRIPT_WITHIN } else { WITHIN };
        let whole = request.uri().path_and_query().map_or(path, |whole| whole.as_str()).to_owned();
        let kind = request.headers().get(CONTENT_TYPE).cloned();
        let body = body(request, BODY_MAX, || no(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "the request is larger than 2 MB")).await?;
        if !body.is_empty() {
            with.insert(CONTENT_TYPE, kind.unwrap_or(HeaderValue::from_static("application/json")));
        }
        Ok(self.to_hub(caller, method, &whole, with, body, within).await?.into_response())
    }

    pub(super) async fn to_hub(&self, caller: &Caller, method: Method, path: &str, headers: HeaderMap, body: Bytes, within: Duration) -> Result<Passed, No> {
        let passed = self.hub.pass_on(method, path, headers, body.into(), within).await;
        passed.map_err(|failure| {
            self.log.warn("socket.forward-failed", &[("caller", caller), ("error", &failure)]);
            failure.into()
        })
    }
}

/// The data of a script's own tile and its lines in Today: nothing else of the hub is a script's.
pub(super) fn is_of_script(tile: &TileName, method: &Method, path: &str) -> bool {
    if path == format!("/api/data/{tile}") {
        matches!(*method, Method::GET | Method::HEAD | Method::PUT)
    } else {
        path == format!("/api/tile-lines/{tile}") && method == Method::PUT
    }
}

pub(super) fn is(method: &Method, only: &Method) -> Result<(), No> {
    if method == only { Ok(()) } else { Err(no(StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed", format!("{only} only"))) }
}

/// What is sent, which is not read when it says that it is too large. Whoever breaks off reads no answer.
pub(super) async fn body(request: Request<Body>, most: usize, too_large: impl Fn() -> No) -> Result<Bytes, No> {
    let says = request.headers().get(CONTENT_LENGTH).and_then(|length| length.to_str().ok()?.parse::<u64>().ok());
    if says.is_some_and(|says| says > most as u64) {
        return Err(too_large());
    }
    to_bytes(request.into_body(), most).await.map_err(|_| too_large())
}

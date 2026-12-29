//! The page, on an address of this computer alone, for the window or the browser that the program opens it in. Whoever talks to it can set Docker to work, so every
//! call but for the page's own three files needs the token, which only the address that the installer opened has (after
//! its #, where no server is told of it), and the name that a page of another site cannot have led here.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpStream;
use tokio::sync::Notify;

use crate::computer::Computer;
use crate::setup;
use crate::talk::Talk;

const TOKEN: &str = "x-tilee-token";
/// Everything is from here, and pictures are in the events themselves.
const POLICY: &str =
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

pub struct Installer {
    pub talk: Talk,
    pub computer: Computer,
    /// The ready server's image is the newest one: it was fetched since this program was opened.
    pub has_newest: AtomicBool,
    /// Where backups go.
    pub home: PathBuf,
    /// Somebody pressed "Close".
    pub closed: Notify,
    /// Somebody opened the program once more, and wants to see the page.
    pub wanted: Notify,
    token: String,
    host: String,
}

/// Whether the program that gave this address is still there. It then stays for the page that is opened there now, or
/// `shows` it itself.
pub async fn is_here(address: &str, shows: bool) -> bool {
    let Some((host, token)) = address.trim().strip_prefix("http://").and_then(|rest| rest.split_once("/#")) else { return false };
    let is_ours = host.parse::<SocketAddr>().is_ok_and(|host| host.ip().is_loopback()) && token.chars().all(|c| c.is_ascii_alphanumeric());
    let what = if shows { "show" } else { "here" };
    let ask = async {
        let mut line = TcpStream::connect(host).await?;
        line.write_all(format!("POST /api/{what} HTTP/1.1\r\nhost: {host}\r\n{TOKEN}: {token}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").as_bytes()).await?;
        let mut status = [0; 12];
        line.read_exact(&mut status).await.map(|_| &status == b"HTTP/1.1 204")
    };
    is_ours && matches!(tokio::time::timeout(Duration::from_secs(3), ask).await, Ok(Ok(true)))
}

impl Installer {
    /// Answering at `address`, for whoever has the token.
    pub fn new(computer: Computer, home: PathBuf, address: SocketAddr, token: String) -> Arc<Self> {
        Arc::new(Self { talk: Talk::default(), computer, has_newest: AtomicBool::new(false), home, closed: Notify::new(), wanted: Notify::new(), token, host: address.to_string() })
    }

    pub fn address(&self) -> String {
        format!("http://{}/#{}", self.host, self.token)
    }
}

pub fn router(installer: Arc<Installer>) -> Router {
    let api = Router::new()
        .route("/api/looks", post(looks))
        .route("/api/begin", post(begin))
        .route("/api/news", post(news))
        .route("/api/answer", post(answer))
        .route("/api/back", post(back))
        .route("/api/close", post(close))
        .route("/api/here", post(here))
        .route("/api/show", post(show))
        .layer(middleware::from_fn_with_state(installer.clone(), with_the_token));
    Router::new()
        .route("/", get(|| file("text/html; charset=utf-8", include_str!("../page/index.html"))))
        .route("/page.js", get(|| file("text/javascript; charset=utf-8", include_str!("../page/page.js"))))
        .route("/style.css", get(|| file("text/css; charset=utf-8", include_str!("../page/style.css"))))
        .route("/icon.svg", get(|| file("image/svg+xml", include_str!("../../../shell/public/favicon.svg"))))
        // Sent while the page closes, which can set no header.
        .route("/api/leaves", post(leaves))
        .merge(api)
        .layer(middleware::from_fn_with_state(installer.clone(), by_its_address))
        .with_state(installer)
}

async fn file(kind: &'static str, content: &'static str) -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, kind),
            (header::CONTENT_SECURITY_POLICY, POLICY),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::CACHE_CONTROL, "no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        content,
    )
}

/// Another site can have a name of its own lead to this computer, but not call it by its address.
async fn by_its_address(State(installer): State<Arc<Installer>>, request: Request, next: Next) -> Response {
    let host = request.headers().get(header::HOST).and_then(|host| host.to_str().ok());
    if host == Some(&installer.host) { next.run(request).await } else { StatusCode::FORBIDDEN.into_response() }
}

async fn with_the_token(State(installer): State<Arc<Installer>>, headers: HeaderMap, request: Request, next: Next) -> Response {
    let token = headers.get(TOKEN).and_then(|token| token.to_str().ok());
    if token == Some(&installer.token) { next.run(request).await } else { StatusCode::UNAUTHORIZED.into_response() }
}

/// Whether there is a Tilee to manage here, or one to set up.
async fn looks(State(installer): State<Arc<Installer>>) -> impl IntoResponse {
    let (has_tilee, needs_docker) = installer.computer.looks().await;
    installer.talk.knows_of_tilee(has_tilee);
    Json(json!({ "hasTilee": has_tilee, "needsDocker": needs_docker }))
}

#[derive(Deserialize)]
struct Begin {
    german: bool,
}

async fn begin(State(installer): State<Arc<Installer>>, Json(begin): Json<Begin>) -> StatusCode {
    if installer.talk.begin(begin.german) {
        tokio::spawn(async move { setup::round(&installer).await });
    }
    StatusCode::NO_CONTENT
}

#[derive(Deserialize)]
struct Seen {
    round: u64,
    seen: usize,
}

async fn news(State(installer): State<Arc<Installer>>, Json(Seen { round, seen }): Json<Seen>) -> impl IntoResponse {
    Json(installer.talk.news(round, seen, Duration::from_secs(20)).await)
}

#[derive(Deserialize)]
struct Answer {
    round: u64,
    to: usize,
    text: String,
}

async fn answer(State(installer): State<Arc<Installer>>, Json(answer): Json<Answer>) -> StatusCode {
    if installer.talk.answer(answer.round, answer.to, &answer.text) { StatusCode::NO_CONTENT } else { StatusCode::CONFLICT }
}

#[derive(Deserialize)]
struct Back {
    round: u64,
    from: usize,
    german: bool,
}

async fn back(State(installer): State<Arc<Installer>>, Json(back): Json<Back>) -> StatusCode {
    if installer.talk.goes_back(back.round, back.from, back.german) { StatusCode::NO_CONTENT } else { StatusCode::CONFLICT }
}

async fn close(State(installer): State<Arc<Installer>>) -> StatusCode {
    installer.closed.notify_one();
    StatusCode::NO_CONTENT
}

/// Asked by the same program that was opened once more: somebody opens this one's page.
async fn here(State(installer): State<Arc<Installer>>) -> StatusCode {
    installer.talk.is_awaited();
    StatusCode::NO_CONTENT
}

/// The same, and this one is to open it.
async fn show(State(installer): State<Arc<Installer>>) -> StatusCode {
    installer.talk.is_awaited();
    installer.wanted.notify_one();
    StatusCode::NO_CONTENT
}

async fn leaves(State(installer): State<Arc<Installer>>, token: String) -> StatusCode {
    if token != installer.token {
        return StatusCode::UNAUTHORIZED;
    }
    installer.talk.leaves();
    StatusCode::NO_CONTENT
}

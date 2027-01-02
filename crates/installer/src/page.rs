//! The page, on an address of this computer alone, for the window or the browser that the program opens it in. Whoever
//! talks to it can set Docker to work, so every call but for the page's own files needs the token, which only the address
//! that the installer opened has (after its #, where no server is told of it), and the name that a page of another site
//! cannot have led here. The other accounts of the computer do not get that far (`own_account`).

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;
use tilee_setup::Way;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpStream;
use tokio::sync::Notify;

use crate::computer::{self, Computer, Docker, said};
use crate::look::{self, Look};
use crate::official::{self, Unsigned};
use crate::own_linux::OwnLinux;
use crate::own_place::VERSION;
use crate::setup::{self, image};
use crate::talk::{Talk, Task};

const TOKEN: &str = "x-tilee-token";
/// For so long after the newest image could not be fetched, nobody waits for it again. It is tried meanwhile (look.rs).
const LATELY: Duration = Duration::from_secs(10 * 60);
/// Everything is from here, and pictures are in the events themselves.
const POLICY: &str = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

pub struct Installer {
    pub talk: Talk,
    pub look: Look,
    pub computer: Computer,
    /// The ready server's image was fetched since this program was opened.
    was_fetched: AtomicBool,
    /// When it could not be fetched, for another reason than its signature, and has not been since.
    was_missed: Mutex<Option<Instant>>,
    fetching: tokio::sync::Mutex<()>,
    /// This program is where the person finds it later.
    pub is_kept: AtomicBool,
    /// The person's folder.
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
        Arc::new(Self {
            talk: Talk::default(),
            look: Look::default(),
            computer,
            was_fetched: AtomicBool::new(false),
            was_missed: Mutex::default(),
            fetching: tokio::sync::Mutex::default(),
            is_kept: AtomicBool::new(false),
            home,
            closed: Notify::new(),
            wanted: Notify::new(),
            token,
            host: address.to_string(),
        })
    }

    pub fn address(&self) -> String {
        format!("http://{}/#{}", self.host, self.token)
    }

    /// Where backups go.
    pub fn backups(&self) -> PathBuf {
        self.home.join("Tilee Backups")
    }

    /// Whether the newest image of the ready server is here, and checked. One that somebody named is taken as it is.
    pub async fn has_newest(&self, docker: &Docker) -> bool {
        (setup::own_image().is_some() || self.was_fetched.load(Ordering::Relaxed)) && docker.has_image(&image()).await
    }

    /// Sees to it, once while this program is open.
    pub async fn fetches_newest(&self, docker: &Docker) -> anyhow::Result<()> {
        let _one_at_a_time = self.fetching.lock().await;
        if !self.has_newest(docker).await {
            let fetched = match setup::own_image() {
                Some(image) => said(&mut docker.command(&["pull", "--quiet", &image])).await.map(drop),
                None => official::fetch(docker).await,
            };
            let is_missed = fetched.as_ref().is_err_and(|why| !why.is::<Unsigned>());
            *self.was_missed.lock().unwrap_or_else(PoisonError::into_inner) = is_missed.then(Instant::now);
            fetched?;
            self.was_fetched.store(true, Ordering::Relaxed);
        }
        Ok(())
    }

    /// Whether it could not be fetched a moment ago, as on a computer without a connection.
    pub fn missed_newest_lately(&self) -> bool {
        self.was_missed.lock().unwrap_or_else(PoisonError::into_inner).is_some_and(|at| at.elapsed() < LATELY)
    }
}

pub fn router(installer: Arc<Installer>) -> Router {
    let api = Router::new()
        .route("/api/state", post(state))
        .route("/api/logs", post(logs))
        .route("/api/backups", post(backups))
        .route("/api/folder", post(folder))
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
        .route("/conversation.js", get(|| file("text/javascript; charset=utf-8", include_str!("../page/conversation.js"))))
        .route("/setup.js", get(|| file("text/javascript; charset=utf-8", include_str!("../page/setup.js"))))
        .route("/panels.js", get(|| file("text/javascript; charset=utf-8", include_str!("../page/panels.js"))))
        .route("/kit.js", get(|| file("text/javascript; charset=utf-8", include_str!("../page/kit.js"))))
        .route("/style.css", get(|| file("text/css; charset=utf-8", include_str!("../page/style.css"))))
        .route("/icon.svg", get(|| file("image/svg+xml", include_str!("../../../page/public/favicon.svg"))))
        .route("/OFL.txt", get(|| file("text/plain; charset=utf-8", include_str!("../../../page/src/looks/fonts/OFL.txt"))))
        .route("/rubik.woff2", get(|| file("font/woff2", include_bytes!("../../../page/src/looks/fonts/rubik-tilee.woff2"))))
        .route("/rubik-ext.woff2", get(|| file("font/woff2", include_bytes!("../../../page/src/looks/fonts/rubik-tilee-ext.woff2"))))
        // Sent while the page closes, which can set no header.
        .route("/api/leaves", post(leaves))
        .merge(api)
        .layer(middleware::from_fn_with_state(installer.clone(), by_its_address))
        .with_state(installer)
}

async fn file(kind: &'static str, content: impl IntoResponse) -> impl IntoResponse {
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

#[derive(Deserialize)]
struct Known {
    seen: u64,
}

/// How this computer and its Tilee are, once that is something else than what the page has seen.
async fn state(State(installer): State<Arc<Installer>>, Json(Known { seen }): Json<Known>) -> impl IntoResponse {
    let (number, known) = Look::after(&installer, seen, Duration::from_secs(20)).await;
    let computer = &installer.computer;
    let (desktop, linux) = (computer.desktop_starts().await, computer.own_linux());
    Json(json!({
        "number": number,
        "program": VERSION,
        "newAddress": known.state.as_ref().filter(|state| matches!(state.way, Way::Home | Way::HomeEncrypted)).and_then(|state| computer::moved_to(&state.url)),
        "bringsAi": computer.brings_ai(),
        "dockerStarts": computer.docker_starts(desktop),
        "desktop": desktop,
        // On a Windows it can do without Docker Desktop, and does not; or it moved out of there, and left all of it.
        "canLeaveDesktop": linux.as_ref().is_some_and(|linux| !linux.is_used()),
        "hasOwnLinux": linux.as_ref().is_some_and(OwnLinux::is_used),
        "hasLeftOne": linux.is_some_and(|linux| linux.has_left_one()),
        "known": known,
    }))
}

#[derive(Deserialize)]
struct Read {
    of: String,
    run: u64,
    seen: u64,
}

async fn logs(State(installer): State<Arc<Installer>>, Json(Read { of, run, seen }): Json<Read>) -> Response {
    let lines = look::log(&installer, &of, run, seen, Duration::from_secs(20)).await;
    lines.map_or_else(|| StatusCode::NOT_FOUND.into_response(), |lines| Json(lines).into_response())
}

async fn backups(State(installer): State<Arc<Installer>>) -> impl IntoResponse {
    Json(look::backups(&installer.backups()))
}

/// Shows the folder of the backups.
async fn folder(State(installer): State<Arc<Installer>>) -> StatusCode {
    let folder = installer.backups();
    let shown = std::fs::create_dir_all(&folder).map_err(Into::into).and_then(|()| computer::open_folder(installer.computer.system, &folder));
    if shown.is_ok() { StatusCode::NO_CONTENT } else { StatusCode::INTERNAL_SERVER_ERROR }
}

#[derive(Deserialize)]
struct Begin {
    german: bool,
    #[serde(flatten)]
    task: Task,
}

/// What the page can have done, and how many words may stand behind it. A shell is not among them.
const TASKS: [(&str, std::ops::RangeInclusive<usize>); 24] = [
    ("", 0..=1),
    ("move", 0..=0),
    ("left", 0..=0),
    ("renew", 0..=0),
    ("docker", 0..=1),
    ("setup", 0..=0),
    ("address", 0..=0),
    ("check", 0..=0),
    ("own", 0..=0),
    ("invite", 0..=1),
    ("password", 1..=1),
    ("suspend", 1..=1),
    ("unsuspend", 1..=1),
    ("ai", 1..=1),
    ("computer", 1..=1),
    ("set", 1..=20),
    ("start", 0..=0),
    ("stop", 0..=0),
    ("restart", 0..=0),
    ("update", 0..=0),
    ("backup", 0..=0),
    ("restore", 0..=1),
    ("copies", 0..=1),
    ("remove", 0..=0),
];

async fn begin(State(installer): State<Arc<Installer>>, Json(Begin { german, task }): Json<Begin>) -> StatusCode {
    if !TASKS.iter().any(|(does, words)| *does == task.does && words.contains(&task.with.len())) || task.with.iter().any(|word| word.contains(char::is_control)) {
        return StatusCode::BAD_REQUEST;
    }
    if !installer.talk.begin(german, task.clone()) {
        return StatusCode::CONFLICT;
    }
    tokio::spawn(async move { setup::round(&installer, &task).await });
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
    /// Not to the start, but out of it.
    #[serde(default)]
    leaves: bool,
}

async fn back(State(installer): State<Arc<Installer>>, Json(back): Json<Back>) -> StatusCode {
    if installer.talk.goes_back(back.round, back.from, back.german, back.leaves) { StatusCode::NO_CONTENT } else { StatusCode::CONFLICT }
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

//! A small hub: its boards, two people and a page account, and what they are asked.

use std::path::Path;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{HeaderValue, Request, header};
use axum::response::Response;
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_boards::{Board, Boards, Full, Stored, TileId, View, Written};
use tilee_kit::settings::Env;
use tilee_kit::{By, Caller, Clock, Kit, Log, Refusal, Routes, Run, RunKind, Token, Tuning, secrets};
use tilee_mail::Post;
use tilee_net::{Net, Parts};
use tilee_storage::State;
use tilee_views::{File, Head, Views};
use tilee_workspaces::Workspaces;
use tower_service::Service as _;

const PAGE: &str = "https://tilee.example";

pub struct Hub {
    pub kit: Arc<Kit>,
    pub boards: Boards,
    pub clock: Clock,
    /// Every news.
    news: Arc<Mutex<Vec<String>>>,
    log: Arc<Mutex<Vec<String>>>,
    router: Router,
    data: TempDir,
}

impl Hub {
    /// Anna and Ben, signed in with sessions of their names. Anna shares `todo` with Ben to change and `plan` to look at.
    pub async fn with_people() -> Self {
        let hub = Self::new(&[("MODE", "server"), ("DATA_LIMIT_MB", "1")]);
        hub.add_people().await;
        hub
    }

    pub async fn add_people(&self) {
        let sessions = ["anna", "ben"].map(|who| format!("('{}', '{who}', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z')", secrets::hash(who))).join(",");
        self.sql(&format!(
            "INSERT INTO users (id, handle, name, password, created_at) VALUES
               ('anna', 'anna', 'Anna', '', '2026-01-01T00:00:00.000Z'), ('ben', 'ben', 'Ben', '', '2026-01-01T00:00:00.000Z');
             INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES {sessions};
             INSERT INTO person_shares (owner_id, widget, person_id, access, shared_at) VALUES
               ('anna', 'todo', 'ben', 'edit', '2026-01-01T00:00:00.000Z'), ('anna', 'plan', 'ben', 'view', '2026-01-01T00:00:00.000Z');"
        ))
        .await;
    }

    pub fn new(env: &[(&str, &str)]) -> Self {
        let data = tempfile::tempdir().unwrap();
        let mut env: std::collections::HashMap<&str, &str> = env.iter().copied().collect();
        env.extend([("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", PAGE)]);
        let env: Env = env.into_iter().collect();
        let clock = Clock::new();
        let log = Arc::new(Mutex::new(Vec::new()));
        let writes = {
            let log = Arc::clone(&log);
            Log::new(Box::new(move |line: String| log.lock().unwrap().push(line.split_once(' ').unwrap().1.to_owned())))
        };
        let kit = Kit::open(&env, Tuning::default(), clock.clone(), writes).unwrap();
        let news = Arc::new(Mutex::new(Vec::new()));
        let hears = Arc::clone(&news);
        kit.on(move |written: &Written| {
            let run = written.run.as_ref().map(|run| format!(" in {} of {}", run.id, run.account)).unwrap_or_default();
            let line = format!("{}/{} by {:?}{run}: {}", written.tile.owner, written.tile.name, written.kind, json!(written.data));
            hears.lock().unwrap().push(line);
        });
        let hears = Arc::clone(&news);
        kit.on(move |Stored { account, view, before, now, other }: &Stored| {
            let tiles = |board: &Board| board.tiles.keys().map(|name| &**name).collect::<Vec<_>>().join(" ");
            hears.lock().unwrap().push(format!("{account}'s {view}: [{}], was [{}], beside [{}]", tiles(now), tiles(before), tiles(other)));
        });
        let hears = Arc::clone(&news);
        kit.on(move |Full { account, would_be, most }: &Full| hears.lock().unwrap().push(format!("{account} is full: {} of {most}", would_be > most)));
        let post = Post::open(&kit, &env, &Net::new(Parts::default()).unwrap()).unwrap();
        let boards = Boards::new(&kit, &env, &Workspaces::new(&kit, &env, &post).unwrap()).unwrap();
        let router = boards.routes().and(tokens()).serve(&kit);
        Self { kit, boards, clock, news, log, router, data }
    }

    pub async fn sql(&self, sql: &str) {
        let sql = sql.to_owned();
        self.kit.change_all(move |everyone| Ok(everyone.db().execute_batch(&sql)?)).await.unwrap();
    }

    /// Stores a view of an account's board, as the hub before this one left it.
    pub fn has(&self, account: &str, view: View, files: &[(&str, &str)]) {
        store(self.data.path(), account, view, files, "[]");
    }

    /// Tiles with a page, of these names, in both views.
    pub fn has_tiles(&self, account: &str, tiles: &[&str]) {
        let files: Vec<_> =
            tiles.iter().flat_map(|tile| [(format!("widgets/{tile}/widget.json"), r#"{ "version": 1, "title": "T" }"#), (format!("widgets/{tile}/index.html"), "<p>")]).collect();
        let files: Vec<_> = files.iter().map(|(path, text)| (path.as_str(), *text)).collect();
        self.has(account, View::Draft, &files);
        self.has(account, View::Published, &files);
    }

    pub fn data(&self) -> &Path {
        self.data.path()
    }

    /// The status, and the JSON.
    pub async fn asks(&self, who: &str, method: &str, path: &str, body: impl Into<Body>) -> (u16, Value) {
        let response = self.answers(who, method, path, body).await;
        let status = response.status().as_u16();
        let body = to_bytes(response.into_body(), 10_000_000).await.unwrap();
        (status, serde_json::from_slice(&body).unwrap_or_else(|_| String::from_utf8_lossy(&body).into()))
    }

    /// `who`: a token of the workspace, a run, a connector or an app of Anna's (`bw_…`), or whose session it is.
    pub async fn answers(&self, who: &str, method: &str, path: &str, body: impl Into<Body>) -> Response {
        let request = Request::builder().method(method).uri(path).header(header::HOST, "tilee.example").header(header::ORIGIN, HeaderValue::from_static(PAGE));
        let request = match who {
            "" => request,
            token if token.contains('_') => request.header(header::AUTHORIZATION, format!("Bearer {token}")),
            session => request.header(header::COOKIE, format!("__Host-board_session={session}")),
        };
        self.router.clone().call(request.body(body.into()).unwrap()).await.unwrap()
    }

    pub fn news(&self) -> Vec<String> {
        std::mem::take(&mut self.news.lock().unwrap())
    }

    /// What the log says since it was asked last, without the times.
    pub fn log(&self) -> Vec<String> {
        std::mem::take(&mut self.log.lock().unwrap())
    }
}

/// Whatever is in the log is expected: a test asks for it.
impl Drop for Hub {
    fn drop(&mut self) {
        if !std::thread::panicking() {
            assert_eq!(self.log(), Vec::<String>::new());
        }
    }
}

/// What a page is told, up to and with a piece that has this in it.
pub async fn hears(stream: &mut Response, last: &str) -> String {
    let mut heard = String::new();
    while !heard.contains(last) {
        let frame = stream.body_mut().frame().await.unwrap().unwrap();
        heard.push_str(std::str::from_utf8(&frame.into_data().unwrap()).unwrap());
    }
    heard
}

/// The status and the code of a refusal.
pub fn code(answer: &(u16, Value)) -> (u16, &str) {
    (answer.0, answer.1["error"]["code"].as_str().unwrap_or_default())
}

pub fn store(data: &Path, account: &str, view: View, files: &[(&str, &str)], problems: &str) {
    let head = Head { commit: None, uploaded_at: "2026-01-01T00:00:00.000Z".into(), problems: problems.into() };
    let files: Vec<_> = files.iter().map(|(path, text)| File { path: (*path).into(), text: (*text).into() }).collect();
    std::fs::create_dir_all(data.join("users")).unwrap();
    Views::new(data).write(account, view, &head, &files).unwrap().put_in_place().unwrap().remove().unwrap();
}

/// What acts for Anna besides herself. Her workspace does as long as she is there.
fn tokens() -> Routes {
    let of = |by| Ok(Caller::new("anna", by, |_| Ok(true)));
    let run = move |id: &'static str, kind| of(By::Run(Run { id: id.into(), kind }));
    Routes::new()
        .takes("bw_", |_| async { Ok(Caller::new("anna", By::Workspace { token: "w".into() }, |everyone| Ok(everyone.state("anna")? == State::Served))) })
        .takes("bc_", move |_| async move { of(By::Connector { id: "c".into(), name: "Home".into(), token: "t".into() }) })
        .takes("br_", move |Token { secret, .. }| async move {
            match secret.as_str() {
                "br_chat" => run("r1", RunKind::Assistant),
                "br_routine" => run("r2", RunKind::Routine("water".into())),
                _ => Err(Refusal::unknown("invalid_token", "no")),
            }
        })
        .takes("ba_", move |_| async move { of(By::App { scopes: Arc::new(["board:read".into(), "board:write".into()]) }) })
}

pub fn tile(owner: &str, name: &str) -> TileId {
    TileId { owner: owner.into(), name: name.try_into().unwrap() }
}

/// The session of somebody, as they come with it.
pub fn session(who: &str) -> Caller {
    Caller::new(who, By::Session { person: who.into(), session: secrets::hash(who).into() }, |_| Ok(true))
}

//! A small hub: two people with a board each, and what they are asked.

use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{HeaderValue, Request, header};
use axum::response::Response;
use http_body_util::BodyExt as _;
use serde_json::{Map, Value, json};
use tempfile::TempDir;
use tilee_boards::Boards;
use tilee_channels::Channels;
use tilee_chat::Chat;
use tilee_day::Day;
use tilee_kit::settings::Env;
use tilee_kit::{By, Caller, Clock, Kit, Log, Refusal, Routes, Run, RunKind, Token, Tuning, secrets};
use tilee_mail::Post;
use tilee_net::{Net, Parts};
use tilee_workbench::Workbench;
use tilee_workspaces::Workspaces;
use tower_service::Service as _;

const PAGE: &str = "https://tilee.example";
pub const NOON: &str = "2026-12-24T12:00:00.000Z";

pub struct Hub {
    pub kit: Arc<Kit>,
    pub clock: Clock,
    log: Arc<Mutex<Vec<String>>>,
    router: Router,
    _data: TempDir,
}

impl Hub {
    /// Anna and Ben, signed in with sessions of their names, on the day of [`NOON`]. Each has `todo`, `notes` and `plan`
    /// on their board; Anna shares `todo` with Ben to change and `plan` to look at, and Ben has both on his. Anna's
    /// connector runs her `plan`.
    pub async fn new() -> Self {
        let hub = Self::with(&[("MODE", "server"), ("DATA_LIMIT_MB", "1")]);
        let sessions = ["anna", "ben"].map(|who| format!("('{}', '{who}', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z')", secrets::hash(who))).join(",");
        hub.sql(&format!(
            "INSERT INTO users (id, handle, name, password, created_at) VALUES
               ('anna', 'anna', 'Anna', '', '2026-01-01T00:00:00.000Z'), ('ben', 'ben', 'Ben', '', '2026-01-01T00:00:00.000Z');
             INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES {sessions};
             INSERT INTO person_shares (owner_id, widget, person_id, access, shared_at) VALUES
               ('anna', 'todo', 'ben', 'edit', '2026-01-01T00:00:00.000Z'), ('anna', 'plan', 'ben', 'view', '2026-01-01T00:00:00.000Z');
             INSERT INTO connectors (id, user_id, name, hash, created_at) VALUES ('c', 'anna', 'home', 't', '2026-01-01T00:00:00.000Z');
             INSERT INTO tile_runs (user_id, widget, connector, digest, bytes, uploaded_at) VALUES ('anna', 'plan', 'home', 'files', 1, '2026-01-01T00:00:00.000Z');
             INSERT INTO tile_run_approvals (connector_id, widget, digest, reaches, approved_at, approved_by) VALUES
               ('c', 'plan', 'files', '[]', '2026-01-01T00:00:00.000Z', 'anna');"
        ))
        .await;
        hub.has_board("anna", &["todo", "notes", "plan"]).await;
        hub.has_board("ben", &["todo", "notes", "plan", "@anna/todo", "@anna/plan"]).await;
        hub
    }

    pub fn with(env: &[(&str, &str)]) -> Self {
        let data = tempfile::tempdir().unwrap();
        let mut env: std::collections::HashMap<&str, &str> = env.iter().copied().collect();
        env.extend([("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", PAGE)]);
        let env: Env = env.into_iter().collect();
        let clock = Clock::new();
        clock.set(Some(NOON.parse().unwrap()));
        let log = Arc::new(Mutex::new(Vec::new()));
        let writes = {
            let log = Arc::clone(&log);
            Log::new(Box::new(move |line: String| log.lock().unwrap().push(line)))
        };
        let kit = Kit::open(&env, Tuning::default(), clock.clone(), writes).unwrap();
        let net = Net::new(Parts::default()).unwrap();
        let post = Post::open(&kit, &env, &net).unwrap();
        let channels = Channels::open(&kit, &env, &net, &post).unwrap();
        let workspaces = Workspaces::new(&kit, &env, &post).unwrap();
        let boards = Boards::new(&kit, &env, &workspaces).unwrap();
        let workbench = Arc::new(Workbench::new(&kit, &env, &channels, &workspaces, &boards).unwrap());
        let day = Day::new(&kit, &channels, &boards, &Chat::new(&kit, &workspaces, &boards, &channels, &workbench));
        let router = boards.routes().and(channels.routes()).and(day.routes()).and(tokens()).serve(&kit);
        Self { kit, clock, log, router, _data: data }
    }

    /// Everyone's sessions and shares may be changed behind the hub's back.
    pub async fn sql(&self, sql: &str) {
        let sql = sql.to_owned();
        self.kit.change_all(move |everyone| Ok(everyone.db().execute_batch(&sql)?)).await.unwrap();
    }

    /// Somebody's workspace sends their board, in both views: these tiles stand on it, and their own have a page.
    pub async fn has_board(&self, person: &str, tiles: &[&str]) {
        let entries: Vec<_> = tiles.iter().enumerate().map(|(at, tile)| json!({ "widget": tile, "x": 0, "y": at * 2, "w": 4, "h": 2 })).collect();
        let mut files = Map::new();
        files.insert("board.json".into(), json!({ "version": 1, "title": "Board", "pinned": entries }).to_string().into());
        for tile in tiles.iter().filter(|tile| !tile.starts_with('@')) {
            let mut manifest = json!({ "version": 1, "title": tile });
            if *tile == "plan" {
                manifest["refresh"] = json!({ "command": "./refresh.mjs", "every": "1h" });
                manifest["runsAt"] = "home".into();
            }
            files.insert(format!("widgets/{tile}/widget.json"), manifest.to_string().into());
            files.insert(format!("widgets/{tile}/index.html"), "<p>".into());
        }
        for view in ["draft", "published"] {
            self.does(&format!("bw_{person}"), "PUT", &format!("/api/workspace/snapshot/{view}"), json!({ "commit": "abc1234", "files": files })).await;
        }
    }

    /// The status, and the JSON.
    pub async fn asks(&self, who: &str, method: &str, path: &str, body: Value) -> (u16, Value) {
        let response = self.answers(who, method, path, if body.is_null() { Body::empty() } else { body.to_string().into() }).await;
        let status = response.status().as_u16();
        let body = to_bytes(response.into_body(), 10_000_000).await.unwrap();
        (status, serde_json::from_slice(&body).unwrap_or_else(|_| String::from_utf8_lossy(&body).into()))
    }

    /// The same for what is to be taken.
    pub async fn does(&self, who: &str, method: &str, path: &str, body: Value) -> Value {
        let (status, answer) = self.asks(who, method, path, body).await;
        assert_eq!(status, 200, "{method} {path}: {answer}");
        answer
    }

    /// The status and the code of what is to be refused.
    pub async fn refuses(&self, who: &str, method: &str, path: &str, body: Value) -> String {
        let (status, answer) = self.asks(who, method, path, body).await;
        format!("{status} {}", answer["error"]["code"].as_str().unwrap_or_default())
    }

    /// `who`: the token of somebody's workspace (`bw_anna`), of a run, a connector or an app of Anna's, `page` for the page of
    /// a hub without accounts, or whose session it is.
    pub async fn answers(&self, who: &str, method: &str, path: &str, body: Body) -> Response {
        let request = Request::builder().method(method).uri(path).header(header::HOST, "tilee.example");
        let on_the_page = |request: axum::http::request::Builder| request.header(header::ORIGIN, HeaderValue::from_static(PAGE));
        let request = match who {
            "" => request,
            "page" => on_the_page(request),
            token if token.contains('_') => request.header(header::AUTHORIZATION, format!("Bearer {token}")),
            session => on_the_page(request).header(header::COOKIE, format!("__Host-board_session={session}")),
        };
        self.router.clone().call(request.body(body).unwrap()).await.unwrap()
    }

    /// What a page of somebody's gets of a board, in a view.
    pub async fn board(&self, who: &str, view: &str) -> Value {
        self.does(who, "GET", &format!("/api/board?view={view}"), Value::Null).await
    }

    /// The lines of all tiles on somebody's board.
    pub async fn lines(&self, who: &str) -> Vec<Value> {
        self.board(who, "draft").await["nowLines"].as_array().unwrap().clone()
    }

    pub async fn holds(&self, who: &str, tile: &str, data: Value) {
        self.does(who, "PUT", &format!("/api/data/{tile}"), data).await;
    }

    pub async fn data(&self, who: &str, tile: &str) -> Value {
        self.does(who, "GET", &format!("/api/data/{tile}"), Value::Null).await["data"].clone()
    }

    pub fn passes(&self, minutes: i64) {
        self.clock.move_by(minutes * 60_000);
    }

    /// So much time passes, and the hub looks whose rules are due.
    pub async fn passes_with_a_look(&self, minutes: i64) {
        self.passes(minutes);
        assert!(self.kit.work.round("fits").await);
        self.settles().await;
    }

    /// All that anybody was told of is done.
    async fn settles(&self) {
        self.kit.look_at_all(|_| Ok(())).await.unwrap();
        self.kit.work.settled().await;
    }
}

/// Nothing breaks without a test knowing it.
impl Drop for Hub {
    fn drop(&mut self) {
        if !std::thread::panicking() {
            assert_eq!(*self.log.lock().unwrap(), Vec::<String>::new());
        }
    }
}

/// How many times a page is told of something, up to an event that is told now.
pub async fn hears(hub: &Hub, who: &str, stream: &mut Response, what: &str) -> usize {
    use tilee_kit::live::{Event, Topic};
    hub.kit.live.tell(&Topic::Account(who.into()), &Event::changed("that-is-all"));
    let mut heard = String::new();
    while !heard.contains("that-is-all") {
        let frame = stream.body_mut().frame().await.unwrap().unwrap();
        heard.push_str(std::str::from_utf8(&frame.into_data().unwrap()).unwrap());
    }
    heard.matches(&format!("event: {what}\n")).count()
}

/// What acts for Anna besides herself; and the workspace of whoever is named, `bw_ben`.
fn tokens() -> Routes {
    let for_account = |account: &str, by| Ok(Caller::new(account, by, |_| Ok(true)));
    let of = move |by| for_account("anna", by);
    let run = move |id: &'static str, kind| of(By::Run(Run { id: id.into(), kind }));
    Routes::new()
        .takes("bw_", move |Token { secret, .. }| async move { for_account(&secret["bw_".len()..], By::Workspace { token: "w".into() }) })
        .takes("bc_", move |_| async move { of(By::Connector { id: "c".into(), name: "Home".into(), token: "t".into() }) })
        .takes("br_", move |Token { secret, .. }| async move {
            match secret.as_str() {
                "br_chat" => run("r1", RunKind::Assistant),
                "br_routine" => run("r2", RunKind::Routine("water".into())),
                "br_builder" => run("r3", RunKind::Builder),
                _ => Err(Refusal::unknown("invalid_token", "no")),
            }
        })
        .takes("ba_", move |_| async move { of(By::App { scopes: Arc::new(["board:read".into(), "board:write".into()]) }) })
}

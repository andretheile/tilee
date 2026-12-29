//! A small hub: two people with a board each, and what they are asked.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{HeaderValue, Request, header};
use axum::response::Response;
use futures_util::future::{BoxFuture, ready};
use http_body_util::BodyExt as _;
use serde_json::{Map, Value, json};
use tempfile::TempDir;
use tilee_boards::{Boards, Elsewhere, Far, FarPage};
use tilee_channels::Channels;
use tilee_chat::Chat;
use tilee_day::Day;
use tilee_kit::settings::Env;
use tilee_kit::{Answer, By, Caller, Clock, Kit, Log, Refusal, Routes, Run, RunKind, Token, Tuning, secrets};
use tilee_mail::Post;
use tilee_net::{Net, Parts};
use tilee_rules::addresses::Tile;
use tilee_rules::manifest::Manifest;
use tilee_rules::problems::Problems;
use tilee_storage::Named;
use tilee_workbench::Workbench;
use tilee_workspaces::Workspaces;
use tokio::time::timeout;
use tower_service::Service as _;

const PAGE: &str = "https://tilee.example";
pub const NOON: &str = "2026-12-24T12:00:00.000Z";

pub struct Hub {
    pub kit: Arc<Kit>,
    pub boards: Boards,
    pub clock: Clock,
    pub day: Day,
    log: Arc<Mutex<Vec<String>>>,
    router: Router,
    routes: Routes,
    _data: TempDir,
}

/// Dora on another server, who shares `todo` with Ben as long as this says so.
pub struct Dora(pub Arc<AtomicBool>);

impl Elsewhere for Dora {
    fn tile<'a>(&'a self, viewer: &'a Arc<str>, tile: &'a Tile) -> BoxFuture<'a, Answer<Option<Far>>> {
        let is_there = self.0.load(Ordering::Relaxed) && **viewer == *"ben" && tile.to_string() == "@dora@far.example/todo";
        let manifest = || Manifest::of(&json!({ "version": 1, "title": "To do", "de": { "title": "Zu tun" }, "dataVersion": 4 }), "", &mut Problems::default()).unwrap();
        let far = is_there.then(|| Far { owner: Named { handle: tile.owner.to_string(), name: "Dora".into() }, manifest: manifest(), revision: "1".into() });
        Box::pin(ready(Ok(far)))
    }

    fn page<'a>(&'a self, _: &'a Arc<str>, _: &'a Tile) -> BoxFuture<'a, Answer<Option<FarPage>>> {
        Box::pin(ready(Ok(None)))
    }
}

impl Hub {
    /// Anna and Ben, signed in with sessions of their names, on the day of [`NOON`]. Each has `todo`, `notes` and `plan`
    /// on their board; Anna shares `todo` with Ben to change and `plan` to look at, and Ben has both on his. Anna's
    /// connector runs her `plan`.
    pub async fn new() -> Self {
        Self::with_people(|_, _| tokens().and(runs())).await
    }

    /// The same with Anna's workspace, which is there and whose Claude is signed in: what it is told to do.
    pub async fn with_workspace() -> (Self, Workspace) {
        let hub = Self::with_people(|chat, workspaces| tokens().and(chat.routes()).and(workspaces.routes())).await;
        hub.does(
            "bw_anna",
            "PUT",
            "/api/workspace/agents",
            json!({ "agents": { "claude": { "installed": true, "signedIn": true, "internetLevels": ["off", "search", "sites", "open"], "separationRev": 1, "models": [] } } }),
        )
        .await;
        hub.does("anna", "PUT", "/api/agents/active", json!({ "agent": "claude" })).await;
        let workspace = hub.workspace_comes().await;
        (hub, workspace)
    }

    pub async fn workspace_comes(&self) -> Workspace {
        let workspace = Workspace(self.answers("bw_anna", "GET", "/api/workspace/triggers", Body::empty()).await);
        self.settles().await;
        workspace
    }

    async fn with_people(acts: impl FnOnce(&Chat, &Workspaces) -> Routes) -> Self {
        let hub = Self::on(&[("MODE", "server"), ("DATA_LIMIT_MB", "1")], acts);
        let sessions = ["anna", "ben"].map(|who| format!("('{}', '{who}', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z')", secrets::hash(who))).join(",");
        let workspaces = ["anna", "ben"].map(|who| format!("('{who}', '{}', '2026-01-01T00:00:00.000Z', 0)", secrets::hash(&format!("bw_{who}")))).join(",");
        hub.sql(&format!(
            "INSERT INTO users (id, handle, name, password, created_at) VALUES
               ('anna', 'anna', 'Anna', '', '2026-01-01T00:00:00.000Z'), ('ben', 'ben', 'Ben', '', '2026-01-01T00:00:00.000Z');
             INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES {sessions};
             INSERT INTO workspace_tokens (user_id, hash, created_at, own) VALUES {workspaces};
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
        Self::on(env, |_, _| tokens())
    }

    fn on(env: &[(&str, &str)], acts: impl FnOnce(&Chat, &Workspaces) -> Routes) -> Self {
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
        let chat = Chat::new(&kit, &workspaces, &boards, &channels, &workbench, None);
        let day = Day::new(&kit, &channels, &boards, &workspaces, &workbench, &chat);
        let routes = boards.routes().and(channels.routes()).and(day.routes()).and(acts(&chat, &workspaces));
        Self { router: routes.clone().serve(&kit), routes, kit, boards, clock, day, log, _data: data }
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

    /// The status, and the JSON. It is what its route says that it gives.
    pub async fn asks(&self, who: &str, method: &str, path: &str, body: Value) -> (u16, Value) {
        let response = self.answers(who, method, path, if body.is_null() { Body::empty() } else { body.to_string().into() }).await;
        let status = response.status();
        let body = to_bytes(response.into_body(), 10_000_000).await.unwrap();
        let body = serde_json::from_slice(&body).unwrap_or_else(|_| String::from_utf8_lossy(&body).into());
        if status.is_success() {
            self.routes.gives(method, path, &body).unwrap_or_else(|why| panic!("{method} {path}: {why}"));
        }
        (status.as_u16(), body)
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

    /// So much time passes, and the hub looks which routines are due, and whose rules.
    pub async fn passes_with_a_look(&self, minutes: i64) {
        self.passes(minutes);
        for what in ["routines", "fits"] {
            assert!(self.kit.work.round(what).await);
        }
        self.settles().await;
    }

    /// All that anybody was told of is done.
    pub async fn settles(&self) {
        self.kit.look_at_all(|_| Ok(())).await.unwrap();
        self.kit.work.settled().await;
    }

    /// Somebody makes a routine; its path.
    pub async fn has(&self, who: &str, routine: Value) -> String {
        let (status, made) = self.asks(who, "POST", "/api/routines", routine).await;
        assert_eq!(status, 201, "{made}");
        format!("/api/routines/{}", made["id"].as_str().unwrap())
    }

    /// Anna's routines, by their titles.
    pub async fn routine(&self, title: &str) -> Value {
        let all = self.does("anna", "GET", "/api/routines", Value::Null).await;
        all["routines"].as_array().unwrap().iter().find(|routine| routine["title"] == title).unwrap().clone()
    }

    /// A run of Anna's ends well.
    pub async fn ends(&self, run: &Value) {
        let path = format!("/api/workspace/runs/{}/events", run["run"].as_str().unwrap());
        self.does("bw_anna", "POST", &path, json!({ "events": [{ "type": "end", "ok": true, "text": "Done." }] })).await;
        self.settles().await;
    }
}

/// Nothing breaks without a test knowing it.
impl Drop for Hub {
    fn drop(&mut self) {
        if !std::thread::panicking() {
            let log = self.log.lock().unwrap();
            assert_eq!(log.iter().filter(|line| !line.contains(" info ")).collect::<Vec<_>>(), Vec::<&String>::new());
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

/// A routine for each day, at this time.
pub fn daily(title: &str, time: &str) -> Value {
    json!({ "title": title, "prompt": format!("Do {title}."), "schedule": { "kind": "daily", "times": [time] }, "quiet": false })
}

pub fn with(mut routine: Value, more: Value) -> Value {
    routine.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    routine
}

/// What acts for Anna besides herself, and is let in by areas that are not here.
fn tokens() -> Routes {
    let of = move |by| Ok(Caller::new("anna", by, |_| Ok(true)));
    Routes::new()
        .takes("bc_", move |_| async move { of(By::Connector { id: "c".into(), name: "Home".into(), token: "t".into() }) })
        .takes("ba_", move |_| async move { of(By::App { scopes: Arc::new(["board:read".into(), "board:write".into()]) }) })
}

/// Runs of hers, and the workspace of whoever is named, `bw_ben`, in a hub where neither is there.
fn runs() -> Routes {
    let for_account = |account: &str, by| Ok(Caller::new(account, by, |_| Ok(true)));
    let run = move |id: &'static str, kind| for_account("anna", By::Run(Run { id: id.into(), kind }));
    Routes::new().takes("bw_", move |Token { secret, .. }| async move { for_account(&secret["bw_".len()..], By::Workspace { token: "w".into() }) }).takes(
        "br_",
        move |Token { secret, .. }| async move {
            match secret.as_str() {
                "br_chat" => run("r1", RunKind::Assistant),
                "br_routine" => run("r2", RunKind::Routine("water".into())),
                "br_builder" => run("r3", RunKind::Builder),
                _ => Err(Refusal::unknown("invalid_token", "no")),
            }
        },
    )
}

/// A workspace that is there, for as long as this is kept.
pub struct Workspace(Response);

impl Workspace {
    /// The next run that it is told to do.
    pub async fn run(&mut self) -> Value {
        loop {
            let frame = timeout(Duration::from_secs(5), self.0.body_mut().frame()).await.expect("it is told of a run").unwrap().unwrap();
            let text = String::from_utf8(frame.into_data().unwrap().to_vec()).unwrap();
            let told = text.strip_prefix("event: trigger\ndata: ").map(|data| serde_json::from_str::<Value>(data).unwrap());
            if let Some(run) = told.filter(|told| told["type"] == "agent-run") {
                return run;
            }
        }
    }
}

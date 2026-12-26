//! A small hub: its boards, two people and a page account, and what they are asked.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{HeaderValue, Request, header};
use axum::response::Response;
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_boards::{Board, Boards, Notice, Stored, TileId, View, Written, commands};
use tilee_kit::settings::Env;
use tilee_kit::{By, Caller, Clock, Console, Kit, Log, Refusal, Routes, Run, RunKind, Token, Tuning, secrets};
use tilee_mail::Post;
use tilee_net::{Net, Parts};
use tilee_views::{File, Head, Views};
use tilee_workspaces::Workspaces;
use tower_service::Service as _;

const PAGE: &str = "https://tilee.example";

/// What a tile of that name holds.
pub const TODO: &str = "/api/data/todo";

pub struct Hub {
    pub kit: Arc<Kit>,
    pub boards: Boards,
    pub clock: Clock,
    /// Every news.
    news: Arc<Mutex<Vec<String>>>,
    log: Arc<Mutex<Vec<String>>>,
    router: Router,
    routes: Routes,
    data: TempDir,
    env: HashMap<String, String>,
}

/// The folder of a board, for a hub without accounts.
pub struct Folder(pub TempDir);

impl Folder {
    pub fn has(&self, path: &str, text: &str) {
        let path = self.0.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
}

impl Hub {
    /// Anna, Ben and Cara, signed in with sessions of their names. Anna shares `todo` with Ben to change and `plan` to look
    /// at, and has a workspace with the token `bw_1`. Cara's board is on the hub.
    pub async fn with_people() -> Self {
        let hub = Self::new(&[("MODE", "server"), ("WORKSPACE_MODE", "hybrid"), ("DATA_LIMIT_MB", "1")]);
        hub.add_people().await;
        hub
    }

    pub async fn add_people(&self) {
        let sessions = ["anna", "ben", "cara"].map(|who| format!("('{}', '{who}', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z')", secrets::hash(who))).join(",");
        let token = secrets::hash("bw_1");
        self.sql(&format!(
            "INSERT INTO users (id, handle, name, password, created_at, workspace_mode) VALUES
               ('anna', 'anna', 'Anna', '', '2026-01-01T00:00:00.000Z', 'provisioned'), ('ben', 'ben', 'Ben', '', '2026-01-01T00:00:00.000Z', 'provisioned'),
               ('cara', 'cara', 'Cara', '', '2026-01-01T00:00:00.000Z', 'hub');
             INSERT INTO workspace_tokens (user_id, hash, created_at) VALUES ('anna', '{token}', '2026-01-01T00:00:00.000Z');
             INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES {sessions};
             INSERT INTO person_shares (owner_id, widget, person_id, access, shared_at) VALUES
               ('anna', 'todo', 'ben', 'edit', '2026-01-01T00:00:00.000Z'), ('anna', 'plan', 'ben', 'view', '2026-01-01T00:00:00.000Z');"
        ))
        .await;
    }

    /// One without accounts, whose board is this folder.
    pub fn of_folder(files: &[(&str, &str)]) -> (Self, Folder) {
        let folder = Folder(tempfile::tempdir().unwrap());
        files.iter().for_each(|(path, text)| folder.has(path, text));
        (Self::new(&[("MODE", "local"), ("WORKSPACE_DIR", folder.0.path().to_str().unwrap())]), folder)
    }

    pub fn new(env: &[(&str, &str)]) -> Self {
        Self::at(tempfile::tempdir().unwrap(), env.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect())
    }

    fn at(data: TempDir, settings: HashMap<String, String>) -> Self {
        let env = env_of(&data, &settings);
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
            let line = format!("{}/{} by {:?}{run}: {}", written.tile.owner, written.tile.name, written.kind, serde_json::to_string(&written.data).unwrap());
            hears.lock().unwrap().push(line);
        });
        let hears = Arc::clone(&news);
        kit.on(move |Stored { account, view, before, now, other }: &Stored| {
            let tiles = |board: &Board| board.tiles.keys().map(|name| &**name).collect::<Vec<_>>().join(" ");
            hears.lock().unwrap().push(format!("{account}'s {view}: [{}], was [{}], beside [{}]", tiles(now), tiles(before), tiles(other)));
        });
        let hears = Arc::clone(&news);
        kit.on(move |Notice { account, what }: &Notice| hears.lock().unwrap().push(format!("{account} is told: {}", what.text)));
        let post = Post::open(&kit, &env, &Net::new(Parts::default()).unwrap()).unwrap();
        let workspaces = Workspaces::new(&kit, &env, &post).unwrap();
        let boards = Boards::new(&kit, &env, &workspaces).unwrap();
        let routes = boards.routes().and(workspaces.routes()).and(tokens());
        Self { router: routes.clone().serve(&kit), routes, kit, boards, clock, news, log, data, env: settings }
    }

    pub async fn sql(&self, sql: &str) {
        let sql = sql.to_owned();
        self.kit.change_all(move |everyone| Ok(everyone.db().execute_batch(&sql)?)).await.unwrap();
    }

    /// Stores a view of an account's board as it lies on the disk, past the hub.
    pub fn has(&self, account: &str, view: View, files: &[(&str, &str)]) {
        store(self.data.path(), account, view, files, "[]");
    }

    /// Tiles with a page, of these names, in both views.
    pub fn has_tiles(&self, account: &str, tiles: &[&str]) {
        self.has_tiles_in(account, View::Draft, tiles);
        self.has_tiles_in(account, View::Published, tiles);
    }

    pub fn has_tiles_in(&self, account: &str, view: View, tiles: &[&str]) {
        let files: Vec<_> =
            tiles.iter().flat_map(|tile| [(format!("widgets/{tile}/widget.json"), r#"{ "version": 1, "title": "T" }"#), (format!("widgets/{tile}/index.html"), "<p>")]).collect();
        let files: Vec<_> = files.iter().map(|(path, text)| (path.as_str(), *text)).collect();
        self.has(account, view, &files);
    }

    /// What Anna shares of `todo` with Ben from now on.
    pub async fn shares(&self, access: Option<&str>) {
        self.sql("DELETE FROM person_shares WHERE widget = 'todo'").await;
        if let Some(access) = access {
            self.sql(&format!("INSERT INTO person_shares (owner_id, widget, person_id, access, shared_at) VALUES ('anna', 'todo', 'ben', '{access}', '2026-01-01T00:00:00.000Z')"))
                .await;
        }
    }

    /// Stores something in Anna's `todo`, and answers the version it got.
    pub async fn puts(&self, who: &str, data: &Value) -> String {
        let (status, stored) = self.asks(who, "PUT", TODO, data.to_string()).await;
        assert_eq!(status, 200, "{stored}");
        stored["updatedAt"].as_str().unwrap().to_owned()
    }

    /// The same hub once it was started anew, with nothing in its memory.
    pub fn again(mut self) -> Self {
        let data = std::mem::replace(&mut self.data, tempfile::tempdir().unwrap());
        let env = std::mem::take(&mut self.env);
        assert_eq!(self.log(), Vec::<String>::new());
        Self::at(data, env)
    }

    pub fn env(&self) -> Env {
        env_of(&self.data, &self.env)
    }

    /// An operator gives a command beside the hub: its exit code, and all that it says.
    pub async fn admin(&self, words: &[&str]) -> (u8, String) {
        let terminal = Arc::new(Terminal::default());
        let words: Vec<_> = words.iter().map(|word| (*word).to_owned()).collect();
        let code = commands().run(&words, &self.env(), Arc::<Terminal>::clone(&terminal), || Ok(self.open())).await;
        let said = terminal.0.lock().unwrap().join("\n");
        (code, said)
    }

    /// The same data for another process.
    pub fn open(&self) -> Arc<Kit> {
        Kit::open(&self.env(), Tuning::default(), self.clock.clone(), Log::new(Box::new(|line| panic!("{line}")))).unwrap()
    }

    pub fn data(&self) -> &Path {
        self.data.path()
    }

    /// The status, and the JSON. It is what its route says that it gives, where it is not
    /// nested too deep to be read.
    pub async fn asks(&self, who: &str, method: &str, path: &str, body: impl Into<Body>) -> (u16, Value) {
        self.asks_with(who, method, path, &[], body).await
    }

    /// The same with more headers.
    pub async fn asks_with(&self, who: &str, method: &str, path: &str, headers: &[(&str, &str)], body: impl Into<Body>) -> (u16, Value) {
        let response = self.sends(who, method, path, headers, body).await;
        let status = response.status();
        let body = to_bytes(response.into_body(), 10_000_000).await.unwrap();
        let Ok(body) = serde_json::from_slice(&body) else {
            return (status.as_u16(), String::from_utf8_lossy(&body).into());
        };
        if status.is_success() {
            self.routes.gives(method, path, &body).unwrap_or_else(|why| panic!("{method} {path}: {why}"));
        }
        (status.as_u16(), body)
    }

    /// `who`: a token of the workspace, a run, a connector or an app of Anna's (`bw_…`), or whose session it is.
    pub async fn answers(&self, who: &str, method: &str, path: &str, body: impl Into<Body>) -> Response {
        self.sends(who, method, path, &[], body).await
    }

    async fn sends(&self, who: &str, method: &str, path: &str, headers: &[(&str, &str)], body: impl Into<Body>) -> Response {
        let request = Request::builder().method(method).uri(path).header(header::HOST, "tilee.example").header(header::ORIGIN, HeaderValue::from_static(PAGE));
        let request = headers.iter().fold(request, |request, (name, value)| request.header(*name, *value));
        let request = match who {
            "" => request,
            token if token.contains('_') => request.header(header::AUTHORIZATION, format!("Bearer {token}")),
            session => request.header(header::COOKIE, format!("__Host-board_session={session}")),
        };
        self.router.clone().call(request.body(body.into()).unwrap()).await.unwrap()
    }

    /// Anna's runner comes, and says what it can do.
    pub async fn connects(&self, knows: &str) -> Response {
        self.sends("bw_1", "GET", "/api/workspace/triggers", &[("x-board-knows", knows)], "").await
    }

    pub fn news(&self) -> Vec<String> {
        std::mem::take(&mut self.news.lock().unwrap())
    }

    /// What the log says since it was asked last, without the times.
    pub fn log(&self) -> Vec<String> {
        std::mem::take(&mut self.log.lock().unwrap())
    }
}

/// Where a command is given.
#[derive(Default)]
struct Terminal(Mutex<Vec<String>>);

impl Console for Terminal {
    fn out(&self, line: String) {
        self.0.lock().unwrap().push(line);
    }
    fn say(&self, line: String) {
        self.0.lock().unwrap().push(line);
    }
    fn read(&self, _: u64) -> std::io::Result<Vec<u8>> {
        Ok(Vec::new())
    }
}

fn env_of(data: &TempDir, settings: &HashMap<String, String>) -> Env {
    let mut env = settings.clone();
    env.extend([("DATA_DIR".into(), data.path().to_str().unwrap().into()), ("PUBLIC_ORIGIN".into(), PAGE.into())]);
    env.iter().map(|(name, value)| (name.as_str(), value.as_str())).collect()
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
        let frame = tokio::time::timeout(std::time::Duration::from_secs(5), stream.body_mut().frame()).await;
        let frame = frame.unwrap_or_else(|_| panic!("nobody says {last}: {heard}")).unwrap().unwrap();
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
    Views::new(data).write(account, view, &head, &files, None).unwrap().put_in_place().unwrap().remove().unwrap();
}

/// What acts for Anna besides herself and her workspace, and a chat of Ben's.
fn tokens() -> Routes {
    let of = |by| Ok(Caller::new("anna", by, |_| Ok(true)));
    Routes::new()
        .takes("bc_", move |_| async move { of(By::Connector { id: "c".into(), name: "Home".into(), token: "t".into() }) })
        .takes("br_", |Token { secret, .. }| async move { run_of(&secret).ok_or_else(|| Refusal::unknown("invalid_token", "no")) })
        .takes("ba_", move |_| async move { of(By::App { scopes: Arc::new(["board:read".into(), "board:write".into()]) }) })
}

/// The run that has a token, as it comes with it.
pub fn run(token: &str) -> Caller {
    run_of(token).unwrap()
}

fn run_of(token: &str) -> Option<Caller> {
    let (account, id, kind) = match token {
        "br_chat" => ("anna", "r1", RunKind::Assistant),
        "br_routine" => ("anna", "r2", RunKind::Routine("water".into())),
        "br_later" => ("anna", "r3", RunKind::Assistant),
        "br_builder" => ("anna", "r4", RunKind::Builder),
        "br_bens" => ("ben", "r5", RunKind::Assistant),
        _ => return None,
    };
    Some(Caller::new(account, By::Run(Run { id: id.into(), kind }), |_| Ok(true)))
}

/// A list of these names, as the page of a tile stores it.
pub fn items(names: &[&str]) -> Value {
    json!({ "items": names.iter().map(|name| json!({ "id": name, "text": name, "done": false })).collect::<Vec<_>>() })
}

pub fn tile(owner: &str, name: &str) -> TileId {
    TileId { owner: owner.into(), name: name.try_into().unwrap() }
}

/// The session of somebody, as they come with it.
pub fn session(who: &str) -> Caller {
    Caller::new(who, By::Session { person: who.into(), session: secrets::hash(who).into() }, |_| Ok(true))
}

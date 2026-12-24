//! A small hub: Anna and Ben with a board each, the product's own gallery, and what they are asked.

use std::collections::HashMap;
use std::path::Path;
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
use tilee_gallery::Gallery;
use tilee_kit::live::{Event, Topic};
use tilee_kit::settings::Env;
use tilee_kit::{By, Caller, Clock, Kit, Log, Refusal, Routes, Run, RunKind, Token, Tuning, secrets};
use tilee_mail::Post;
use tilee_net::{Net, Parts};
use tilee_workspaces::Workspaces;
use tower_service::Service as _;

const PAGE: &str = "https://tilee.example";
pub const TILES: &str = "https://tiles.example";
pub const NOON: &str = "2026-12-24T12:00:00.000Z";
/// The text that a person says yes to when they offer a tile.
pub const CONSENT: &str = "1";

pub struct Hub {
    pub kit: Arc<Kit>,
    pub clock: Clock,
    pub gallery: Gallery,
    log: Arc<Mutex<Vec<String>>>,
    router: Router,
    _data: TempDir,
}

impl Hub {
    /// Both are signed in with sessions of their names, and Anna's builder is at work.
    pub async fn new() -> Self {
        Self::with(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../gallery")).await
    }

    /// The same with another gallery of the product.
    pub async fn with(gallery: &Path) -> Self {
        let data = TempDir::new().unwrap();
        let env = [("MODE", "server"), ("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", PAGE), ("WIDGET_ORIGIN", TILES), ("GALLERY_DIR", gallery.to_str().unwrap())];
        let env: Env = env.into_iter().collect();
        let clock = Clock::new();
        clock.set(Some(NOON.parse().unwrap()));
        let log = Arc::new(Mutex::new(Vec::new()));
        let writes = {
            let log = Arc::clone(&log);
            Log::new(Box::new(move |line: String| {
                if !line.contains(" info ") {
                    log.lock().unwrap().push(line);
                }
            }))
        };
        let kit = Kit::open(&env, Tuning::trial(HashMap::new(), HashMap::new(), HashMap::new()), clock.clone(), writes).unwrap();
        let net = Net::new(Parts::default()).unwrap();
        let post = Post::open(&kit, &env, &net).unwrap();
        let (channels, workspaces) = (Channels::open(&kit, &env, &net, &post).unwrap(), Workspaces::new(&kit, &env, &post).unwrap());
        let boards = Boards::new(&kit, &env, &workspaces).unwrap();
        let gallery = Gallery::new(&kit, &env, &net, &channels, &boards).unwrap();
        let router = channels.routes().and(boards.routes()).and(gallery.routes()).and(tokens()).serve(&kit);
        let hub = Self { kit, clock, gallery, log, router, _data: data };
        let sessions = ["anna", "ben"].map(|who| format!("('{}', '{who}', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z')", secrets::hash(who))).join(",");
        hub.sql(&format!(
            "INSERT INTO users (id, handle, name, password, created_at) VALUES
               ('anna', 'anna', 'Anna', '', '2026-01-01T00:00:00.000Z'), ('ben', 'ben', 'Ben', '', '2026-01-01T00:00:00.000Z');
             INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES {sessions};"
        ))
        .await;
        hub.kit.work.settled().await;
        hub
    }

    /// Something is changed behind the hub's back, as an administrator's command does.
    pub async fn sql(&self, sql: &str) {
        let sql = sql.to_owned();
        self.kit.change_all(move |everyone| Ok(everyone.db().execute_batch(&sql)?)).await.unwrap();
    }

    /// Somebody's workspace sends their board, in both views, with these tiles and their manifests.
    pub async fn has_board(&self, person: &str, tiles: &[(&str, Value)]) {
        let entries: Vec<_> = tiles.iter().enumerate().map(|(at, (tile, _))| json!({ "widget": tile, "x": 0, "y": at * 2, "w": 4, "h": 2 })).collect();
        let mut files = Map::new();
        files.insert("board.json".into(), json!({ "version": 1, "title": "Board", "pinned": entries }).to_string().into());
        for (tile, manifest) in tiles {
            files.insert(format!("widgets/{tile}/widget.json"), manifest.to_string().into());
            files.insert(format!("widgets/{tile}/index.html"), "<p>".into());
        }
        for view in ["draft", "published"] {
            self.does(&format!("bw_{person}"), "PUT", &format!("/api/workspace/snapshot/{view}"), json!({ "commit": "abc1234", "files": files })).await;
        }
    }

    /// The workspace of somebody brings a copy that their builder prepared.
    pub async fn brings(&self, person: &str, tile: &str, copy: &Copy) {
        let body = json!({ "commit": "abc1234", "files": copy.0, "hash": secrets::hash(&json!(copy.0).to_string()) });
        assert_eq!(self.does(&format!("bw_{person}"), "PUT", &format!("/api/workspace/offers/{tile}"), body).await, json!({ "ok": true }));
    }

    /// Somebody looks at the copy and offers it. The id of the entry.
    pub async fn offers(&self, person: &str, tile: &str, copy: &Copy) -> String {
        self.brings(person, tile, copy).await;
        let shown = self.gets(person, &format!("/api/library/prepared/{tile}")).await;
        let (status, entry) = self.asks(person, "POST", "/api/library", json!({ "widget": tile, "consent": CONSENT, "shown": shown["shown"] })).await;
        assert_eq!(status, 201, "{entry}");
        entry["id"].as_str().unwrap().to_owned()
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

    pub async fn gets(&self, who: &str, path: &str) -> Value {
        self.does(who, "GET", path, Value::Null).await
    }

    /// The status and the code of what is to be refused.
    pub async fn refuses(&self, who: &str, method: &str, path: &str, body: Value) -> String {
        let (status, answer) = self.asks(who, method, path, body).await;
        format!("{status} {}", answer["error"]["code"].as_str().unwrap_or_default())
    }

    /// `who`: the token of somebody's workspace (`bw_anna`), of Anna's builder or assistant, or whose session it is.
    pub async fn answers(&self, who: &str, method: &str, path: &str, body: Body) -> Response {
        let request = Request::builder().method(method).uri(path).header(header::HOST, "tilee.example");
        let request = match who {
            "" => request,
            token if token.contains('_') => request.header(header::AUTHORIZATION, format!("Bearer {token}")),
            session => request.header(header::ORIGIN, HeaderValue::from_static(PAGE)).header(header::COOKIE, format!("__Host-board_session={session}")),
        };
        self.router.clone().call(request.body(body).unwrap()).await.unwrap()
    }

    /// The entries that somebody is shown, without the starters and the ideas.
    pub async fn offered(&self, who: &str) -> Vec<Value> {
        let all = self.gets(who, "/api/library").await;
        all["entries"].as_array().unwrap().iter().filter(|entry| entry["id"].as_str().unwrap().starts_with("le_")).cloned().collect()
    }

    /// What is new in somebody's list of notices.
    pub async fn news(&self, who: &str) -> Vec<Value> {
        self.gets(who, "/api/notices").await["notices"].as_array().unwrap().iter().filter(|notice| notice["group"] == "new").cloned().collect()
    }

    /// An open page of somebody's.
    pub async fn page(&self, who: &str) -> Page<'_> {
        let answer = self.answers(who, "GET", "/api/events", Body::empty()).await;
        assert_eq!(answer.status(), 200);
        Page { hub: self, who: who.into(), answer }
    }
}

pub struct Page<'a> {
    hub: &'a Hub,
    who: Arc<str>,
    answer: Response,
}

impl Page<'_> {
    /// The names of the events that came since it was asked last.
    pub async fn heard(&mut self) -> Vec<String> {
        self.hub.kit.work.settled().await;
        self.hub.kit.live.tell(&Topic::Account(Arc::clone(&self.who)), &Event::changed("that-is-all"));
        let mut heard = String::new();
        while !heard.contains("that-is-all") {
            let frame = self.answer.body_mut().frame().await.unwrap().unwrap();
            heard.push_str(std::str::from_utf8(&frame.into_data().unwrap()).unwrap());
        }
        heard.lines().filter_map(|line| line.strip_prefix("event: ")).filter(|name| !matches!(*name, "that-is-all" | "hello")).map(str::to_owned).collect()
    }
}

/// The files of a copy.
#[derive(Clone)]
pub struct Copy(pub Vec<Value>);

impl Copy {
    pub fn of(title: &str) -> Self {
        let manifest = json!({ "version": 1, "title": title, "description": "Counts the runs", "size": { "w": 4, "h": 3 } });
        Self(vec![]).with("index.html", "<p>Runs</p>").with("widget.json", &manifest.to_string()).with("example.json", r#"{"runs":[3]}"#)
    }

    /// With a file, in the place of the one of its name.
    pub fn with(mut self, path: &str, content: &str) -> Self {
        self.0.retain(|file| file["path"] != path);
        self.0.push(json!({ "path": path, "content": content }));
        self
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

/// Anna's builder and assistant, and the workspace of whoever is named.
fn tokens() -> Routes {
    let for_account = |account: &str, by| Ok(Caller::new(account, by, |_| Ok(true)));
    let run = move |id: &'static str, kind| for_account("anna", By::Run(Run { id: id.into(), kind }));
    Routes::new().takes("bw_", move |Token { secret, .. }| async move { for_account(&secret["bw_".len()..], By::Workspace { token: "w".into() }) }).takes(
        "br_",
        move |Token { secret, .. }| async move {
            match secret.as_str() {
                "br_builder" => run("run_1", RunKind::Builder),
                "br_assistant" => run("run_2", RunKind::Assistant),
                _ => Err(Refusal::unknown("invalid_token", "no")),
            }
        },
    )
}

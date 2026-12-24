//! A small hub: Anna and Ben, their boards, and what is at the tiles' address.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Request, StatusCode, header};
use serde_json::Value;
use tempfile::TempDir;
use tilee_boards::{Address, Boards, TileId, View};
use tilee_kit::clients::Client;
use tilee_kit::settings::Env;
use tilee_kit::{Clock, Kit, Log, Routes, Tuning, secrets};
use tilee_mail::Post;
use tilee_net::Net;
use tilee_scripts::Scripts;
use tilee_tiles::Tiles;
use tilee_views::{File, Head, Views};
use tilee_workspaces::Workspaces;
use tower_service::Service as _;

const PAGE: &str = "https://tilee.example";
const TILES: &str = "https://tiles.example";

pub struct Hub {
    pub kit: Arc<Kit>,
    pub boards: Boards,
    pub clock: Clock,
    page: Router,
    tiles: Router,
    log: Arc<Mutex<Vec<String>>>,
    data: TempDir,
}

pub struct Got {
    pub status: u16,
    pub headers: HeaderMap,
    pub body: Vec<u8>,
}

impl Hub {
    /// Anna and Ben, signed in with sessions of their names.
    pub async fn with_people() -> Self {
        let hub = Self::new(&[("MODE", "server"), ("WIDGET_ORIGIN", TILES), ("PAGES", "true")]);
        let sessions = ["anna", "ben"].map(|who| format!("('{}', '{who}', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z')", secrets::hash(who))).join(",");
        hub.sql(&format!(
            "INSERT INTO users (id, handle, name, password, created_at) VALUES
               ('anna', 'anna', 'Anna', '', '2026-01-01T00:00:00.000Z'), ('ben', 'ben', 'Ben', '', '2026-01-01T00:00:00.000Z');
             INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES {sessions};"
        ))
        .await;
        hub
    }

    pub fn new(env: &[(&str, &str)]) -> Self {
        let data = tempfile::tempdir().unwrap();
        let mut env: HashMap<&str, &str> = env.iter().copied().collect();
        env.extend([("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", PAGE)]);
        let env: Env = env.into_iter().collect();
        let clock = Clock::new();
        let log = Arc::new(Mutex::new(Vec::new()));
        let lines = Arc::clone(&log);
        let writes = Log::new(Box::new(move |line: String| lines.lock().unwrap().push(line.split_once(' ').unwrap().1.to_owned())));
        let kit = Kit::open(&env, Tuning::default(), clock.clone(), writes).unwrap();
        let net = Net::new(tilee_net::Parts::default()).unwrap();
        let workspaces = Workspaces::new(&kit, &env, &Post::open(&kit, &env, &net).unwrap()).unwrap();
        let boards = Boards::new(&kit, &env, &workspaces).unwrap();
        let scripts = Scripts::new(&kit, &env, net).unwrap();
        let tiles = Tiles::new(&kit, &boards, &scripts);
        Self { page: tiles.routes().serve(&kit), tiles: tiles.serve(Routes::new()), kit, boards, clock, log, data }
    }

    pub async fn sql(&self, sql: &str) {
        let sql = sql.to_owned();
        self.kit.change_all(move |everyone| Ok(everyone.db().execute_batch(&sql)?)).await.unwrap();
    }

    /// Stores a view of an account's board: its theme, and tiles with these pages.
    pub fn has(&self, account: &str, view: View, theme: &str, tiles: &[(&str, &str)]) {
        let mut files = vec![File { path: "theme.json".into(), text: theme.into() }];
        for (tile, page) in tiles {
            files.push(File { path: format!("widgets/{tile}/widget.json"), text: r#"{ "version": 1, "title": "T" }"#.into() });
            files.push(File { path: format!("widgets/{tile}/index.html"), text: (*page).into() });
        }
        files.sort_by(|a, b| a.path.cmp(&b.path));
        let head = Head { commit: None, uploaded_at: "2026-01-01T00:00:00.000Z".into(), problems: "[]".into() };
        std::fs::create_dir_all(self.data().join("users")).unwrap();
        Views::new(self.data()).write(account, view, &head, &files).unwrap().put_in_place().unwrap().remove().unwrap();
    }

    pub fn data(&self) -> &Path {
        self.data.path()
    }

    /// The address of a tile's frame, without the origin.
    pub fn frame(&self, address: Address) -> String {
        self.boards.address(address).strip_prefix(TILES).unwrap().to_owned()
    }

    /// What is at an address of the tiles, for a browser that says these headers.
    pub async fn gets(&self, address: &str, headers: &[(&str, &str)]) -> Got {
        self.gets_as(Client::Unknown, address, headers).await
    }

    pub async fn gets_as(&self, client: impl Into<Client>, address: &str, headers: &[(&str, &str)]) -> Got {
        let mut request = Request::builder().uri(address.strip_prefix(TILES).unwrap_or(address)).header(header::HOST, "tiles.example").extension(client.into());
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        Got::of(&self.tiles, request.body(Body::empty()).unwrap()).await
    }

    /// The status and the JSON of what a person asks for at the page's address.
    pub async fn asks(&self, who: &str, method: &str, path: &str, body: impl Into<Body>) -> (u16, Value) {
        let request = Request::builder().method(method).uri(path).header(header::HOST, "tilee.example").header(header::ORIGIN, HeaderValue::from_static(PAGE));
        let request = if who.is_empty() { request } else { request.header(header::COOKIE, format!("__Host-board_session={who}")) };
        let got = Got::of(&self.page, request.body(body.into()).unwrap()).await;
        (got.status, serde_json::from_slice(&got.body).unwrap_or_else(|_| got.text().into()))
    }
}

impl Got {
    async fn of(router: &Router, request: Request<Body>) -> Self {
        let answer = router.clone().call(request).await.unwrap();
        let (parts, body) = answer.into_parts();
        Self { status: parts.status.as_u16(), headers: parts.headers, body: to_bytes(body, 10_000_000).await.unwrap().to_vec() }
    }

    pub fn header(&self, name: &str) -> &str {
        self.headers.get(HeaderName::try_from(name).unwrap()).map_or("", |value| value.to_str().unwrap())
    }

    pub fn text(&self) -> String {
        String::from_utf8(self.body.clone()).unwrap()
    }

    /// What the document tells the SDK.
    #[track_caller]
    pub fn settings(&self) -> Value {
        assert_eq!(self.status, 200, "{}", self.text());
        let text = self.text();
        let start = text.find(r#"{"name":"#).unwrap();
        serde_json::Deserializer::from_str(&text[start..]).into_iter().next().unwrap().unwrap()
    }

    /// The status, and that a refusal is in the sandbox of a tile and kept by nobody.
    #[track_caller]
    pub fn refused(&self) -> u16 {
        assert!(!StatusCode::from_u16(self.status).unwrap().is_success(), "{}", self.text());
        assert!(self.header("content-security-policy").contains("sandbox"), "{:?}", self.headers);
        assert_eq!((self.header("cache-control"), self.header("x-content-type-options")), ("no-store", "nosniff"));
        self.status
    }
}

/// Nothing goes wrong unnoticed.
impl Drop for Hub {
    fn drop(&mut self) {
        if !std::thread::panicking() {
            assert_eq!(*self.log.lock().unwrap(), Vec::<String>::new());
        }
    }
}

pub fn tile(owner: &str, name: &str) -> TileId {
    TileId { owner: owner.into(), name: name.try_into().unwrap() }
}

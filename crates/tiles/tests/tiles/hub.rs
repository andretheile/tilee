//! A small hub: Anna and Ben, their boards, and what is at the tiles' address.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, Once};

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Request, StatusCode, header};
use serde_json::Value;
use tempfile::TempDir;
use tilee_boards::{Address, Boards, TileId, View};
use tilee_channels::Channels;
use tilee_chat::Chat;
use tilee_gallery::Gallery;
use tilee_kit::clients::Client;
use tilee_kit::settings::Env;
use tilee_kit::{By, Caller, Clock, Kit, Log, Routes, Token, Tuning, secrets};
use tilee_mail::Post;
use tilee_net::{Net, Reach};
use tilee_scripts::Scripts;
use tilee_storage::State;
use tilee_tiles::{On, Tiles};
use tilee_views::{File, Head, Views};
use tilee_workbench::Workbench;
use tilee_workspaces::Workspaces;
use tower_service::Service as _;

pub const PAGE: &str = "https://tilee.example";
pub const TILES: &str = "https://tiles.example";
/// What comes with the product.
const GALLERY: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../gallery");

static DRAWS: Once = Once::new();

pub struct Hub {
    pub kit: Arc<Kit>,
    pub boards: Boards,
    pub channels: Channels,
    pub clock: Clock,
    /// What the hub's program calls of the area.
    pub area: Tiles,
    page: Router,
    routes: Routes,
    tiles: Router,
    log: Arc<Mutex<Vec<String>>>,
    data: Arc<TempDir>,
}

pub struct Got {
    pub status: u16,
    pub headers: HeaderMap,
    pub body: Vec<u8>,
}

impl Hub {
    /// Anna and Ben, signed in with sessions of their names.
    pub async fn with_people() -> Self {
        Self::with(&[]).await
    }

    /// The same with more settings.
    pub async fn with(more: &[(&str, &str)]) -> Self {
        let hub = Self::new(&[&[("MODE", "server"), ("WIDGET_ORIGIN", TILES), ("PAGES", "true")], more].concat());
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
        DRAWS.call_once(|| {
            // Beside this program, as the real one is beside the hub. Another run may be doing the same.
            let program = std::env::current_exe().unwrap().with_file_name("tilee-picture");
            let new = program.with_extension(std::process::id().to_string());
            std::os::unix::fs::symlink(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/tiles/draws-pictures.sh"), &new).unwrap();
            std::fs::rename(new, program).unwrap();
        });
        Self::on(Arc::new(tempfile::tempdir().unwrap()), env)
    }

    /// Another hub with what this one had, which is over.
    pub async fn starts_again(&self) -> Self {
        self.kit.work.end().await;
        Self::on(Arc::clone(&self.data), &[("MODE", "server"), ("WIDGET_ORIGIN", TILES)])
    }

    fn on(data: Arc<TempDir>, env: &[(&str, &str)]) -> Self {
        let mut env: HashMap<&str, &str> = env.iter().copied().collect();
        env.extend([("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", PAGE), ("GALLERY_DIR", GALLERY)]);
        let env: Env = env.into_iter().collect();
        let clock = Clock::new();
        let log = Arc::new(Mutex::new(Vec::new()));
        let lines = Arc::clone(&log);
        let writes = Log::new(Box::new(move |line: String| {
            // The gallery reads what came with the product at some moment of its own.
            if !line.contains(" gallery.round ") {
                lines.lock().unwrap().push(line.split_once(' ').unwrap().1.to_owned());
            }
        }));
        let kit = Kit::open(&env, Tuning::default(), clock.clone(), writes).unwrap();
        let net = Net::new(tilee_net::Parts { reach: Reach::only(|_| true), ..tilee_net::Parts::default() }).unwrap();
        let post = Post::open(&kit, &env, &net).unwrap();
        let channels = Channels::open(&kit, &env, &net, &post).unwrap();
        let workspaces = Workspaces::new(&kit, &env, &post).unwrap();
        let boards = Boards::new(&kit, &env, &workspaces).unwrap();
        let scripts = Scripts::new(&kit, &env, net.clone()).unwrap();
        let workbench = Arc::new(Workbench::new(&kit, &env, &channels, &workspaces, &boards).unwrap());
        let chat = Chat::new(&kit, &workspaces, &boards, &channels, &workbench, None);
        let gallery =
            Gallery::new(&env, &tilee_gallery::On { kit: &kit, net: &net, channels: &channels, workspaces: &workspaces, boards: &boards, workbench: &workbench, chat: &chat })
                .unwrap();
        let tiles = Tiles::new(&env, &On { kit: &kit, channels: &channels, boards: &boards, chat: &chat, scripts: &scripts, gallery: &gallery }).unwrap();
        let routes = tiles.routes().and(boards.routes()).and(chat.routes()).and(gallery.routes()).and(tokens());
        Self { page: routes.clone().serve(&kit), routes, tiles: tiles.serve(Routes::new()), area: tiles, kit, boards, channels, clock, log, data }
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
        self.has_files(account, view, files);
    }

    /// The same with these files.
    pub fn has_files(&self, account: &str, view: View, mut files: Vec<File>) {
        files.sort_by(|a, b| a.path.cmp(&b.path));
        let head = Head { commit: None, uploaded_at: "2026-01-01T00:00:00.000Z".into(), problems: "[]".into() };
        std::fs::create_dir_all(self.data().join("users")).unwrap();
        Views::new(self.data()).write(account, view, &head, &files, None).unwrap().put_in_place().unwrap().remove().unwrap();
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

    /// What comes when `method` is asked for under another host.
    pub async fn asks_host(&self, host: &str, method: &str, path: &str) -> Got {
        self.sends(Request::builder().method(method).uri(path).header(header::HOST, host).body(Body::empty()).unwrap()).await
    }

    pub async fn sends(&self, request: Request<Body>) -> Got {
        Got::of(&self.tiles, request).await
    }

    /// Whether the tiles' port answers under this host because of a site.
    pub fn is_site(&self, host: &str) -> bool {
        self.area.is_host_of_a_site()(host)
    }

    /// The status and the JSON of what is asked for at the page's address by a person, or by their workspace (`bw_anna`). It is
    /// what its route says that it gives.
    pub async fn asks(&self, who: &str, method: &str, path: &str, body: impl Into<Body>) -> (u16, Value) {
        let got = self.answers(who, method, path, body).await;
        let body = serde_json::from_slice(&got.body).unwrap_or_else(|_| got.text().into());
        if (200..300).contains(&got.status) {
            self.routes.gives(method, path, &body).unwrap_or_else(|why| panic!("{method} {path}: {why}"));
        }
        (got.status, body)
    }

    pub async fn answers(&self, who: &str, method: &str, path: &str, body: impl Into<Body>) -> Got {
        self.answers_with(&[], who, method, path, body).await
    }

    /// The same with more headers.
    pub async fn answers_with(&self, headers: &[(&str, &str)], who: &str, method: &str, path: &str, body: impl Into<Body>) -> Got {
        let request = Request::builder().method(method).uri(path).header(header::HOST, "tilee.example").header(header::ORIGIN, HeaderValue::from_static(PAGE));
        let request = match who {
            "" => request,
            token if token.starts_with("bw_") => request.header(header::AUTHORIZATION, format!("Bearer {token}")),
            session => request.header(header::COOKIE, format!("__Host-board_session={session}")),
        };
        let request = headers.iter().fold(request, |request, (name, value)| request.header(*name, *value));
        Got::of(&self.page, request.body(body.into()).unwrap()).await
    }

    /// What the log says since it was asked last.
    pub fn log(&self) -> Vec<String> {
        std::mem::take(&mut self.log.lock().unwrap())
    }
}

/// The workspaces of everybody, each as long as its person is there.
fn tokens() -> Routes {
    Routes::new().takes("bw_", |Token { secret, .. }| async move {
        let account: Arc<str> = secret["bw_".len()..].into();
        let of = Arc::clone(&account);
        Ok(Caller::new(account, By::Workspace { token: "w".into() }, move |everyone| Ok(everyone.state(&of)? == State::Served)))
    })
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
            assert_eq!(self.log(), Vec::<String>::new());
        }
    }
}

pub fn tile(owner: &str, name: &str) -> TileId {
    TileId { owner: owner.into(), name: name.try_into().unwrap() }
}

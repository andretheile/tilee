//! A hub with this area alone, and stand-ins for what it needs of others.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, header};
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_boards::Boards;
use tilee_channels::Channels;
use tilee_kit::settings::Env;
use tilee_kit::{Answer, By, Caller, Clock, Confirmed, Kit, Log, Refusal, Routes, Run, RunKind, Token, Tuning, secrets};
use tilee_mail::Post;
use tilee_net::{Net, Parts};
use tilee_workbench::Workbench;
use tilee_workspaces::Workspaces;
use tokio::time::timeout;
use tower_service::Service as _;

const PAGE: &str = "https://tilee.example.org";
pub const PASSWORD: &str = "made up for these tests";

pub struct World {
    pub kit: Arc<Kit>,
    pub workbench: Workbench,
    pub boards: Boards,
    router: Router,
    routes: Routes,
    data: TempDir,
}

/// Who asks.
#[derive(Clone, Copy)]
pub enum As<'a> {
    /// The person of this name, in a browser.
    Person(&'a str),
    /// The workspace of the account of this name. With its token alone it is one of the release before.
    Workspace(&'a str),
    /// Whoever has this token.
    Token(&'a str),
    /// A stranger, in a browser.
    Nobody,
}

#[derive(Debug)]
pub struct Said {
    pub status: u16,
    pub body: Value,
}

impl Said {
    /// What it was refused for.
    pub fn code(&self) -> (u16, &str) {
        (self.status, self.body["error"]["code"].as_str().unwrap_or_default())
    }

    /// What it says, when it was not refused.
    pub fn ok(self) -> Value {
        assert!((200..300).contains(&self.status), "{} {}", self.status, self.body);
        self.body
    }
}

impl World {
    /// With Anna and Ben, who have workspaces, and `club`, a page account that Anna manages. Anna's other session, `club`,
    /// acts for it.
    pub async fn new() -> Self {
        let data = tempfile::tempdir().unwrap();
        let env: Env = [("MODE", "server"), ("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", PAGE), ("UPLOADS_LIMIT_MB", "1"), ("PAGES", "on"), ("MAILBOXES", "on")]
            .into_iter()
            .collect();
        let waits = [("trigger", 200), ("push", 200), ("publish-answer", 200), ("device-waits-gather", 1)];
        let kit = Kit::open(
            &env,
            Tuning::trial(HashMap::new(), waits.map(|(wait, millis)| (wait.to_owned(), Duration::from_millis(millis))).into(), HashMap::new()),
            Clock::new(),
            Log::new(Box::new(|line| eprintln!("{line}"))),
        )
        .unwrap();
        kit.confirms_with(async |_, password, _| match password.as_str() {
            Some(PASSWORD) => Ok(Confirmed::default()),
            Some(_) => Err(Refusal::unknown("bad_credentials", "the password is wrong")),
            None => Err(Refusal::invalid("password_required", "enter your current password to continue")),
        });
        let net = Net::new(Parts::default()).unwrap();
        let post = Post::open(&kit, &env, &net).unwrap();
        let channels = Channels::open(&kit, &env, &net, &post).unwrap();
        let workspaces = Workspaces::new(&kit, &env, &post).unwrap();
        let boards = Boards::new(&kit, &env, &workspaces).unwrap();
        let workbench = Workbench::new(&kit, &env, &channels, &workspaces, &boards).unwrap();
        let routes = channels.routes().and(workspaces.routes()).and(boards.routes()).and(workbench.routes()).takes("br_", agents);
        let world = Self { router: routes.clone().serve(&kit), routes, kit, workbench, boards, data };
        let [anna, ben, club, annas, bens, clubs] = ["anna", "ben", "club", "bw_anna", "bw_ben", "bw_club"].map(secrets::hash);
        world
            .does(&format!(
                "INSERT INTO users (id, handle, name, password, created_at, kind) VALUES
                   ('anna', 'anna', 'Anna', 'x', '2026-01-01T00:00:00.000Z', 'person'), ('ben', 'ben', 'Ben', 'x', '2026-01-01T00:00:00.000Z', 'person'),
                   ('club', 'club', 'Club', '', '2026-01-01T00:00:00.000Z', 'page');
                 INSERT INTO page_managers (account_id, manager_id, added_at) VALUES ('club', 'anna', '2026-01-01T00:00:00.000Z');
                 INSERT INTO sessions (hash, user_id, created_at, last_used_at, acting_as) VALUES
                   ('{anna}', 'anna', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z', NULL), ('{ben}', 'ben', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z', NULL),
                   ('{club}', 'anna', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z', 'club');
                 INSERT INTO workspace_tokens (user_id, hash, created_at, own) VALUES ('anna', '{annas}', '2026-01-01T00:00:00.000Z', 0), ('ben', '{bens}', '2026-01-01T00:00:00.000Z', 0),
                   ('club', '{clubs}', '2026-01-01T00:00:00.000Z', 0);"
            ))
            .await;
        world
    }

    /// The same with these tiles of Anna's, whose workspace runs with separate users, and its runner is there.
    pub async fn with_runner(tiles: &[(&str, Value)]) -> (Self, Hears) {
        let world = Self::new().await;
        world.does("INSERT INTO separate_users (user_id, marked_at) VALUES ('anna', '2026-01-01T00:00:00.000Z')").await;
        world.asks(As::Workspace("anna"), "PUT", "/api/workspace/secrets", json!({ "secrets": [], "publicKey": key("a"), "protected": true })).await.ok();
        world.has_tiles("anna", tiles).await;
        let runner = world.hears(As::Workspace("anna"), "/api/workspace/triggers").await;
        (world, runner)
    }

    /// Something that another area does in `hub.sqlite`.
    pub async fn does(&self, sql: &str) {
        let sql = sql.to_owned();
        self.kit.change_all(move |everyone| Ok(everyone.db().execute_batch(&sql)?)).await.unwrap();
    }

    /// The account's workspace sends a board with these tiles, each by its name and `widget.json`, in both views.
    pub async fn has_tiles(&self, account: &str, tiles: &[(&str, Value)]) {
        for view in ["draft", "published"] {
            self.sends_board(account, view, tiles).await;
        }
    }

    pub async fn sends_board(&self, account: &str, view: &str, tiles: &[(&str, Value)]) {
        let mut files = serde_json::Map::new();
        for (name, manifest) in tiles {
            files.insert(format!("widgets/{name}/widget.json"), manifest.to_string().into());
            files.insert(format!("widgets/{name}/index.html"), "<p>".into());
        }
        self.asks(As::Workspace(account), "PUT", &format!("/api/workspace/snapshot/{view}"), json!({ "files": files })).await.ok();
    }

    /// The disk damages every copy of a file of Anna's board.
    pub fn loses(&self, file: &str) {
        for view in ["draft", "published"] {
            let file = self.data.path().join("users/anna/snapshots").join(view).join(file);
            std::fs::remove_file(&file).unwrap();
            std::fs::write(file, "damaged").unwrap();
        }
        _ = std::fs::remove_dir_all(self.data.path().join("snapshots"));
    }

    /// The account's workspace has so much on the hub already, of the one megabyte that it may have here.
    pub fn has_used(&self, account: &str, bytes: u64) {
        std::fs::File::create(self.data.path().join("users").join(account).join("history.json")).unwrap().set_len(bytes).unwrap();
    }

    /// What the hub answers. It is what its route says that it gives.
    pub async fn asks(&self, who: As<'_>, method: &str, path: &str, body: Value) -> Said {
        let response = self.sends(who, method, path, if body.is_null() { Vec::new() } else { serde_json::to_vec(&body).unwrap() }).await;
        let status = response.status();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let body = serde_json::from_slice(&body).unwrap();
        if status.is_success() {
            self.routes.gives(method, path, &body).unwrap_or_else(|why| panic!("{method} {path}: {why}"));
        }
        Said { status: status.as_u16(), body }
    }

    pub async fn gets(&self, who: As<'_>, path: &str) -> Said {
        self.asks(who, "GET", path, Value::Null).await
    }

    pub async fn sends(&self, who: As<'_>, method: &str, path: &str, body: Vec<u8>) -> axum::response::Response {
        let request = Request::builder().method(method).uri(path);
        let request = match who {
            As::Person(name) => request.header(header::COOKIE, format!("__Host-board_session={name}")).header(header::ORIGIN, PAGE),
            // Its runner can do what every runner of this version can.
            As::Workspace(name) => request.header(header::AUTHORIZATION, format!("Bearer bw_{name}")).header("x-board-knows", "intake, scripts, receive, actions"),
            As::Token(token) => request.header(header::AUTHORIZATION, format!("Bearer {token}")),
            As::Nobody => request.header(header::ORIGIN, PAGE),
        };
        self.router.clone().call(request.body(Body::from(body)).unwrap()).await.unwrap()
    }

    /// A live connection to this path.
    pub async fn hears(&self, who: As<'_>, path: &str) -> Hears {
        let response = self.sends(who, "GET", path, Vec::new()).await;
        assert_eq!(response.status(), 200);
        let mut hears = Hears(response.into_body());
        assert_eq!(hears.next().await.unwrap().0, "hello");
        self.settles().await;
        hears
    }

    /// Everything that was begun between the accounts is done, and told.
    async fn settles(&self) {
        self.kit.look_at_all(|_| Ok(())).await.unwrap();
    }

    /// The names of all that was told here until now.
    pub async fn told(&self, hears: &mut Hears) -> Vec<String> {
        self.settles().await;
        let mut told = Vec::new();
        while let Ok(Some(Ok(frame))) = timeout(Duration::from_millis(10), hears.0.frame()).await {
            let text = String::from_utf8(frame.into_data().unwrap().to_vec()).unwrap();
            told.extend(text.strip_prefix("event: ").and_then(|event| event.split('\n').next()).map(str::to_owned));
        }
        told
    }

    /// What the open pages of an account are told.
    pub async fn page(&self, account: &str) -> Hears {
        use axum::response::IntoResponse as _;
        use tilee_kit::live::Topic;
        let mut hears = Hears(self.kit.live.open().hearing(Topic::Account(account.into())).into_response().into_body());
        hears.next().await;
        hears
    }
}

/// The runs of Anna's agents, as the chat knows them by their tokens: each is that of the run whose id it has.
async fn agents(token: Token) -> Answer<Caller> {
    let id = token.secret.trim_start_matches("br_");
    let kind = if id.ends_with("assistant") { RunKind::Assistant } else { RunKind::Builder };
    Ok(Caller::new("anna", By::Run(Run { id: id.into(), kind }), |_| Ok(true)))
}

/// The reader of a live connection.
pub struct Hears(Body);

impl Hears {
    /// The next event and what it says; `None` at the end.
    pub async fn next(&mut self) -> Option<(String, Value)> {
        let frame = timeout(Duration::from_secs(5), self.0.frame()).await.expect("nothing was told")?.ok()?;
        let text = String::from_utf8(frame.into_data().unwrap().to_vec()).unwrap();
        let Some(event) = text.strip_prefix("event: ") else { return Some(("hello".to_owned(), Value::Null)) };
        let (name, data) = event.split_once("\ndata: ").unwrap();
        Some((name.to_owned(), serde_json::from_str(data).unwrap()))
    }
}

impl Hears {
    /// The next thing that a runner is asked.
    pub async fn task(&mut self) -> Value {
        let (name, task) = self.next().await.unwrap();
        assert_eq!(name, "trigger");
        task
    }
}

pub fn key(x: &str) -> Value {
    json!({ "kty": "EC", "crv": "P-256", "x": x.repeat(43), "y": "y".repeat(43) })
}

/// What a page encrypted, with this many letters.
pub fn sealed(letters: usize) -> Value {
    json!({ "ephemeralKey": key("x"), "iv": "i".repeat(16), "ciphertext": "c".repeat(letters) })
}

pub fn ok() -> Value {
    json!({ "ok": true })
}

//! A hub with this area alone, and stand-ins for what it needs of others.

use std::any::Any;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, header};
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_kit::settings::Env;
use tilee_kit::{Answer, Clock, Confirmed, Kit, Log, Refusal, Tuning, secrets};
use tilee_mail::Post;
use tilee_net::{Net, Parts};
use tilee_rules::Language;
use tilee_rules::said::Sentence;
use tilee_workbench::{Later, Others, Place, Refresh, RunsAt, Tile, Tiles, View, Workbench};
use tilee_workspaces::Workspaces;
use tokio::time::timeout;
use tower_service::Service as _;

const PAGE: &str = "https://tilee.example.org";
pub const PASSWORD: &str = "made up for these tests";

pub struct World {
    pub kit: Arc<Kit>,
    pub workbench: Workbench,
    boards: Arc<Boards>,
    router: Router,
    _data: TempDir,
}

/// The boards of all accounts.
#[derive(Default)]
struct Boards {
    tiles: Mutex<HashMap<(String, bool), Arc<Tiles>>>,
    /// How many bytes an account may still keep.
    room: Mutex<Option<u64>>,
}

/// A `widget.json` with as much of its form as these tests use. `"runsNowhere"` has it refused.
fn tile(manifest: &Value) -> Option<Tile> {
    let text = |value: &Value| value.as_str().map(str::to_owned);
    let texts = |value: &Value| value.as_array().map(|all| all.iter().filter_map(text).collect::<Vec<_>>()).unwrap_or_default();
    let runs_at = text(&manifest["runsAt"]).map(|connector| RunsAt {
        connector: connector.try_into().unwrap(),
        reaches: texts(&manifest["reaches"]).into_iter().map(|name| Place { label: format!("Where the {name} is"), name }).collect(),
        refused: text(&manifest["runsNowhere"]).map(Sentence::plain),
    });
    Some(Tile {
        title: text(&manifest["title"])?,
        titles: text(&manifest["de"]["title"]).into_iter().map(|title| (Language::De, title)).collect(),
        refresh: text(&manifest["refresh"]["command"]).map(|command| Refresh {
            command,
            every: text(&manifest["refresh"]["every"]).unwrap_or_default(),
            secrets: texts(&manifest["refresh"]["secrets"]),
        }),
        connect: None,
        runs_at,
    })
}

impl Others for Boards {
    fn tiles<'a>(&'a self, account: &'a str, view: View) -> Later<'a, Arc<Tiles>> {
        let tiles = self.tiles.lock().unwrap().get(&(account.to_owned(), view == View::Published)).cloned();
        Box::pin(async { Ok(tiles.unwrap_or_default()) })
    }

    fn tile(&self, widget_json: &[u8]) -> Option<Tile> {
        tile(&serde_json::from_slice(widget_json).ok()?)
    }

    fn arriving(&self, _: &str, _: usize) -> Answer<Box<dyn Any + Send>> {
        Ok(Box::new(()))
    }

    fn has_room<'a>(&'a self, _: &'a str, bytes: u64) -> Later<'a, ()> {
        let is_full = self.room.lock().unwrap().is_some_and(|room| bytes > room);
        Box::pin(async move { if is_full { Err(Refusal::conflict("workspace_uploads_full", "full")) } else { Ok(()) } })
    }
}

/// Who asks.
#[derive(Clone, Copy)]
pub enum As<'a> {
    /// The person of this name, in a browser.
    Person(&'a str),
    /// The workspace of the account of this name.
    Workspace(&'a str),
    /// Whoever has this token.
    Token(&'a str),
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
        let env: Env = [("MODE", "server"), ("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", PAGE)].into_iter().collect();
        let kit = Kit::open(
            &env,
            Tuning::trial(HashMap::new(), HashMap::from([("trigger".to_owned(), Duration::from_millis(200))]), HashMap::new()),
            Clock::new(),
            Log::new(Box::new(|_| ())),
        )
        .unwrap();
        kit.confirms_with(async |_, password, _| match password.as_str() {
            Some(PASSWORD) => Ok(Confirmed::default()),
            Some(_) => Err(Refusal::unknown("bad_credentials", "the password is wrong")),
            None => Err(Refusal::invalid("password_required", "enter your current password to continue")),
        });
        let boards = Arc::new(Boards::default());
        let others: Arc<dyn Others> = Arc::clone(&boards) as _;
        let post = Post::open(&kit, &env, &Net::new(Parts::default()).unwrap()).unwrap();
        let workspaces = Workspaces::new(&kit, &env, &post).unwrap();
        let workbench = Workbench::new(&kit, &workspaces, &others);
        let router = workspaces.routes().and(workbench.routes()).serve(&kit);
        let world = Self { kit, workbench, boards, router, _data: data };
        let [anna, ben, club, annas, bens] = ["anna", "ben", "club", "bw_anna", "bw_ben"].map(secrets::hash);
        world
            .does(&format!(
                "INSERT INTO users (id, handle, name, password, created_at, kind) VALUES
                   ('anna', 'anna', 'Anna', 'x', '2026-01-01T00:00:00.000Z', 'person'), ('ben', 'ben', 'Ben', 'x', '2026-01-01T00:00:00.000Z', 'person'),
                   ('club', 'club', 'Club', '', '2026-01-01T00:00:00.000Z', 'page');
                 INSERT INTO page_managers (account_id, manager_id, added_at) VALUES ('club', 'anna', '2026-01-01T00:00:00.000Z');
                 INSERT INTO sessions (hash, user_id, created_at, last_used_at, acting_as) VALUES
                   ('{anna}', 'anna', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z', NULL), ('{ben}', 'ben', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z', NULL),
                   ('{club}', 'anna', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z', 'club');
                 INSERT INTO workspace_tokens (user_id, hash, created_at, own) VALUES ('anna', '{annas}', '2026-01-01T00:00:00.000Z', 0), ('ben', '{bens}', '2026-01-01T00:00:00.000Z', 0);"
            ))
            .await;
        world
    }

    /// Something that another area does in `hub.sqlite`.
    pub async fn does(&self, sql: &str) {
        let sql = sql.to_owned();
        self.kit.change_all(move |everyone| Ok(everyone.db().execute_batch(&sql)?)).await.unwrap();
    }

    /// Puts these tiles on both views of an account's board, each by its name and `widget.json`.
    pub fn has_tiles(&self, account: &str, tiles: &[(&str, Value)]) {
        self.publishes(account, tiles);
        self.drafts(account, tiles);
    }

    pub fn publishes(&self, account: &str, tiles: &[(&str, Value)]) {
        self.puts(account, true, tiles);
    }

    pub fn drafts(&self, account: &str, tiles: &[(&str, Value)]) {
        self.puts(account, false, tiles);
    }

    fn puts(&self, account: &str, is_published: bool, tiles: &[(&str, Value)]) {
        let tiles = tiles.iter().map(|(name, manifest)| ((*name).try_into().unwrap(), tile(manifest).unwrap())).collect();
        self.boards.tiles.lock().unwrap().insert((account.to_owned(), is_published), Arc::new(tiles));
    }

    /// The accounts may keep no more than this.
    pub fn has_room(&self, bytes: u64) {
        *self.boards.room.lock().unwrap() = Some(bytes);
    }

    pub async fn asks(&self, who: As<'_>, method: &str, path: &str, body: Value) -> Said {
        let response = self.sends(who, method, path, if body.is_null() { Vec::new() } else { serde_json::to_vec(&body).unwrap() }).await;
        let status = response.status().as_u16();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        Said { status, body: serde_json::from_slice(&body).unwrap() }
    }

    pub async fn gets(&self, who: As<'_>, path: &str) -> Said {
        self.asks(who, "GET", path, Value::Null).await
    }

    async fn sends(&self, who: As<'_>, method: &str, path: &str, body: Vec<u8>) -> axum::response::Response {
        let request = Request::builder().method(method).uri(path);
        let request = match who {
            As::Person(name) => request.header(header::COOKIE, format!("__Host-board_session={name}")).header(header::ORIGIN, PAGE),
            As::Workspace(name) => request.header(header::AUTHORIZATION, format!("Bearer bw_{name}")),
            As::Token(token) => request.header(header::AUTHORIZATION, format!("Bearer {token}")),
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

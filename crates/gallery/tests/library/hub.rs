//! A small hub: Anna and Ben with a board each, the product's own gallery, and what they are asked.

use std::collections::HashMap;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;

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
use tilee_gallery::{Gallery, On};
use tilee_kit::live::{Event, Topic};
use tilee_kit::settings::Env;
use tilee_kit::{By, Caller, Clock, Kit, Log, Refusal, Routes, Run, RunKind, Token, Tuning, secrets};
use tilee_mail::Post;
use tilee_net::{Net, Parts};
use tilee_stand_ins::{APP, EmbeddingStandIn, GitHubStandIn};
use tilee_workbench::Workbench;
use tilee_workspaces::Workspaces;
use tokio::time::timeout;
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
    pub boards: Boards,
    pub chat: Chat,
    workspaces: Workspaces,
    log: Arc<Mutex<Vec<String>>>,
    pub router: Router,
    routes: Routes,
    data: Arc<TempDir>,
    /// Where the key of the gallery's app is.
    key: Option<TempDir>,
}

/// A clock that stands at noon.
fn noon() -> Clock {
    let clock = Clock::new();
    clock.set(Some(NOON.parse().unwrap()));
    clock
}

impl Hub {
    /// Both came this morning, are signed in with sessions of their names and have a workspace, and Anna's builder is at
    /// work.
    pub async fn new() -> Self {
        Self::with(&product()).await
    }

    /// The same with another gallery of the product.
    pub async fn with(gallery: &Path) -> Self {
        Self::first(gallery, &[], HashMap::new()).await
    }

    /// The same where anybody may make an account.
    pub async fn for_visitors() -> Self {
        Self::first(&product(), &[("REGISTRATION", "open")], HashMap::new()).await
    }

    /// The same with a service that knows what a text means.
    pub async fn with_meaning(service: &EmbeddingStandIn) -> Self {
        let hub = Self::first(&product(), &[("EMBED_URL", &service.address())], HashMap::new()).await;
        hub.settles().await;
        hub
    }

    /// The same with the gallery's app at GitHub, and with Ruth, who runs the server.
    pub async fn proposing(github: &GitHubStandIn) -> Self {
        Self::proposing_from(github, &product()).await
    }

    /// The same with another gallery of the product.
    pub async fn proposing_from(github: &GitHubStandIn, gallery: &Path) -> Self {
        Self::proposing_with(github, gallery, Duration::from_mins(3)).await
    }

    /// The same, where a send may take only so long.
    pub async fn proposing_within(github: &GitHubStandIn, send: Duration) -> Self {
        Self::proposing_with(github, &product(), send).await
    }

    async fn proposing_with(github: &GitHubStandIn, gallery: &Path, send: Duration) -> Self {
        let folder = TempDir::new().unwrap();
        let key = folder.path().join("key.pem");
        fs::write(&key, github.key()).unwrap();
        let (key, url) = (key.to_str().unwrap(), github.url());
        let settings = [("GALLERY_APP_ID", APP), ("GALLERY_APP_KEY_FILE", key), ("GALLERY_PROPOSE_REPOSITORY", "owner/ideas"), ("GALLERY_API_URL", &url), ("ADMINS", "ruth")];
        // The hub asks at its start already.
        github.goes_by(&noon());
        let mut hub = Self::first(gallery, &settings, HashMap::from([("gallery-send".into(), send)])).await;
        github.goes_by(&hub.clock);
        hub.key = Some(folder);
        hub.sql(&format!(
            "INSERT INTO users (id, handle, name, password, created_at) VALUES ('ruth', 'ruth', 'Ruth', '', '2026-01-01T00:00:00.000Z');
             INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES ('{}', 'ruth', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z');",
            secrets::hash("ruth")
        ))
        .await;
        hub
    }

    async fn first(gallery: &Path, more: &[(&str, &str)], waits: HashMap<String, Duration>) -> Self {
        let hub = Self::on(Arc::new(TempDir::new().unwrap()), gallery, more, waits);
        let each = |of: fn(&str) -> String| ["anna", "ben"].map(of).join(",");
        let sessions = each(|who| format!("('{}', '{who}', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z')", secrets::hash(who)));
        let workspaces = each(|who| format!("('{who}', '{}', '2026-01-01T00:00:00.000Z', 0)", secrets::hash(&format!("bw_{who}"))));
        hub.sql(&format!(
            "INSERT INTO users (id, handle, name, password, created_at) VALUES
               ('anna', 'anna', 'Anna', '', '2026-12-24T08:00:00.000Z'), ('ben', 'ben', 'Ben', '', '2026-12-24T08:00:00.000Z');
             INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES {sessions};
             INSERT INTO workspace_tokens (user_id, hash, created_at, own) VALUES {workspaces};"
        ))
        .await;
        hub.kit.work.settled().await;
        hub
    }

    /// The same, where packages may take only so long to load.
    pub async fn with_loads_of(gallery: &Path, packages: Duration) -> Self {
        Self::first(gallery, &[], HashMap::from([("project-take".into(), packages)])).await
    }

    /// The hub once it was started anew with this gallery. This one ends.
    pub async fn again(self, gallery: &Path) -> Self {
        self.kit.work.settled().await;
        self.kit.close().await;
        let hub = Self::on(Arc::clone(&self.data), gallery, &[], HashMap::new());
        hub.kit.work.settled().await;
        hub
    }

    fn on(data: Arc<TempDir>, gallery: &Path, more: &[(&str, &str)], waits: HashMap<String, Duration>) -> Self {
        let env = [("MODE", "server"), ("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", PAGE), ("WIDGET_ORIGIN", TILES), ("GALLERY_DIR", gallery.to_str().unwrap())];
        let env: Env = env.iter().chain(more).copied().collect();
        let clock = noon();
        let log = Arc::new(Mutex::new(Vec::new()));
        let writes = {
            let log = Arc::clone(&log);
            Log::new(Box::new(move |line: String| {
                if !line.contains(" info ") {
                    log.lock().unwrap().push(line);
                }
            }))
        };
        let kit = Kit::open(&env, Tuning::trial(HashMap::new(), waits, HashMap::new()), clock.clone(), writes).unwrap();
        // So that 15 seconds of the server are a quarter of one here.
        let net = Net::new(Parts { patience: Duration::from_millis(333), ..Parts::default() }).unwrap();
        let post = Post::open(&kit, &env, &net).unwrap();
        let (channels, workspaces) = (Channels::open(&kit, &env, &net, &post).unwrap(), Workspaces::new(&kit, &env, &post).unwrap());
        let boards = Boards::new(&kit, &env, &workspaces).unwrap();
        let workbench = Arc::new(Workbench::new(&kit, &env, &channels, &workspaces, &boards).unwrap());
        let chat = Chat::new(&kit, &workspaces, &boards, &channels, &workbench, None);
        let gallery = Gallery::new(&env, &On { kit: &kit, net: &net, channels: &channels, workspaces: &workspaces, boards: &boards, workbench: &workbench, chat: &chat }).unwrap();
        let routes = channels.routes().and(workspaces.routes()).and(boards.routes()).and(workbench.routes()).and(chat.routes()).and(gallery.routes()).and(runs());
        Self { router: routes.clone().serve(&kit), routes, kit, clock, gallery, boards, chat, workspaces, log, data, key: None }
    }

    /// Somebody has no workspace any more, so that the hub keeps their board.
    pub async fn keeps_board_of(&self, person: &str) {
        self.sql(&format!("DELETE FROM workspace_tokens WHERE user_id = '{person}'; UPDATE users SET workspace_mode = 'hub' WHERE id = '{person}'")).await;
        self.boards.begin(person).await;
    }

    pub fn is_there(&self, person: &str) -> bool {
        self.workspaces.is_there(person)
    }

    /// Somebody's workspace is there for as long as this is kept.
    pub async fn runner(&self, person: &str) -> Runner<'_> {
        let answer = self.answers(&format!("bw_{person}"), "GET", "/api/workspace/triggers", Body::empty()).await;
        assert_eq!(answer.status(), 200);
        Runner { hub: self, token: format!("bw_{person}"), answer }
    }

    /// The same with a workspace that keeps what its scripts run apart from its agents.
    pub async fn protected_runner(&self, person: &str) -> Runner<'_> {
        self.sql(&format!("INSERT INTO separate_users (user_id, marked_at) VALUES ('{person}', '2026-01-01T00:00:00.000Z') ON CONFLICT DO NOTHING")).await;
        let key = json!({ "kty": "EC", "crv": "P-256", "x": "x".repeat(43), "y": "y".repeat(43) });
        let says = json!({ "secrets": [], "publicKey": key, "protected": true });
        self.does(&format!("bw_{person}"), "PUT", "/api/workspace/secrets", says).await;
        self.runner(person).await
    }

    /// Something is changed behind the hub's back, as an administrator's command does.
    pub async fn sql(&self, sql: &str) {
        let sql = sql.to_owned();
        self.kit.change_all(move |everyone| Ok(everyone.db().execute_batch(&sql)?)).await.unwrap();
    }

    /// Somebody's workspace sends their board, in both views, with these tiles and their manifests.
    pub async fn has_board(&self, person: &str, tiles: &[(&str, Value)]) {
        self.has_board_with(person, tiles, &[]).await;
    }

    /// The same, with what the assistant follows for some of them.
    pub async fn has_board_with(&self, person: &str, tiles: &[(&str, Value)], playbooks: &[(&str, &str)]) {
        let entries: Vec<_> = tiles.iter().enumerate().map(|(at, (tile, _))| json!({ "widget": tile, "x": 0, "y": at * 2, "w": 4, "h": 2 })).collect();
        let mut files = Map::new();
        files.insert("board.json".into(), json!({ "version": 1, "title": "Board", "pinned": entries }).to_string().into());
        for (tile, manifest) in tiles {
            files.insert(format!("widgets/{tile}/widget.json"), manifest.to_string().into());
            files.insert(format!("widgets/{tile}/index.html"), "<p>".into());
        }
        let path = |view| format!("/api/workspace/snapshot/{view}");
        self.does(&format!("bw_{person}"), "PUT", &path("published"), json!({ "commit": "abc1234", "files": files })).await;
        files.extend(playbooks.iter().map(|&(tile, text)| (format!("playbooks/{tile}.md"), text.into())));
        self.does(&format!("bw_{person}"), "PUT", &path("draft"), json!({ "commit": "abc1234", "files": files })).await;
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

    pub async fn gets(&self, who: &str, path: &str) -> Value {
        self.does(who, "GET", path, Value::Null).await
    }

    /// Somebody takes something, and their workspace writes it. What it was asked for.
    pub async fn takes(&self, runner: &mut Runner<'_>, id: &str, agreed: Value) -> Value {
        let (person, path) = (runner.token["bw_".len()..].to_owned(), format!("/api/library/{id}"));
        let before = self.gets(&person, &path).await;
        let mut answer = (0, Value::Null);
        // The one before may not be over yet.
        self.until(async || {
            answer = self.asks(&person, "POST", &format!("{path}/take"), agreed.clone()).await;
            answer.1["error"]["code"] != "take_pending"
        })
        .await;
        let asked = runner.asked("library-take").await;
        assert_eq!(answer, (202, json!({ "trigger": asked["id"] })));
        runner.says(&asked, json!({ "ok": true, "widget": asked["name"] })).await;
        self.until(async || before["mine"] == true || self.gets(&person, &path).await["taken"] != before["taken"]).await;
        asked
    }

    /// All that comes of what was done is done, also what is found by its meaning.
    pub async fn settles(&self) {
        self.kit.work.settled().await;
        self.kit.look_at_all(|_| Ok(())).await.unwrap();
        self.kit.work.settled().await;
    }

    /// Waits until something is so that nobody waits for, because it comes after an answer.
    pub async fn until(&self, mut is_so: impl AsyncFnMut() -> bool) {
        for _ in 0..500 {
            if is_so().await {
                return;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("this is not so after a while");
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
            token if token.get(2..3) == Some("_") => request.header(header::AUTHORIZATION, format!("Bearer {token}")),
            session => request.header(header::ORIGIN, HeaderValue::from_static(PAGE)).header(header::COOKIE, format!("__Host-board_session={session}")),
        };
        self.router.clone().call(request.body(body).unwrap()).await.unwrap()
    }

    /// The warnings of the log since it was asked last.
    pub fn warned(&self) -> Vec<String> {
        std::mem::take(&mut *self.log.lock().unwrap())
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
    /// How something went that it waits for under this id.
    pub async fn hears_of(&mut self, id: &Value) -> Value {
        loop {
            let frame = timeout(Duration::from_secs(5), self.answer.body_mut().frame()).await.expect("it hears of it").unwrap().unwrap();
            let text = String::from_utf8(frame.into_data().unwrap().to_vec()).unwrap();
            for data in text.split("\n\n").filter_map(|event| event.strip_prefix("event: trigger\ndata: ")) {
                let how: Value = serde_json::from_str(data).unwrap();
                if how["id"] == *id {
                    return how;
                }
            }
        }
    }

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

/// The workspace of somebody, as far as the hub sees it.
pub struct Runner<'a> {
    hub: &'a Hub,
    token: String,
    answer: Response,
}

impl Runner<'_> {
    /// What it is asked next, which is of this kind.
    pub async fn asked(&mut self, kind: &str) -> Value {
        loop {
            let frame = timeout(Duration::from_secs(5), self.answer.body_mut().frame()).await.expect("it is asked for something").unwrap().unwrap();
            let text = String::from_utf8(frame.into_data().unwrap().to_vec()).unwrap();
            if let Some(asked) = text.strip_prefix("event: trigger\ndata: ") {
                let asked: Value = serde_json::from_str(asked).unwrap();
                assert_eq!(asked["type"], kind, "{asked}");
                return asked;
            }
        }
    }

    /// Whether it was asked for nothing more.
    pub async fn is_idle(&mut self) -> bool {
        while let Ok(frame) = timeout(Duration::from_millis(20), self.answer.body_mut().frame()).await {
            if frame.unwrap().unwrap().into_data().unwrap().starts_with(b"event: trigger") {
                return false;
            }
        }
        true
    }

    /// It says how something went.
    pub async fn says(&self, asked: &Value, outcome: Value) {
        let path = format!("/api/workspace/triggers/{}/result", asked["id"].as_str().unwrap());
        self.hub.does(&self.token, "POST", &path, outcome).await;
    }
}

/// The product's own gallery.
pub fn product() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../gallery")
}

/// The gallery of a product that has the starters of ours and one idea, `gi_product_runs`.
pub struct OwnIdea(TempDir);

impl OwnIdea {
    /// `files` stand beside those that every idea has, or in their place.
    pub fn new(version: u32, files: &[(&str, &str)]) -> Self {
        let (folder, written) = (TempDir::new().unwrap(), TempDir::new().unwrap());
        for from_us in ["starters", "ideas.json"] {
            symlink(product().join(from_us), folder.path().join(from_us)).unwrap();
        }
        let words = |title: &str| json!({ "title": title, "description": title });
        let card = json!({ "version": version, "size": { "w": 4, "h": 3 }, "tags": [], "licence": "Apache-2.0", "en": words("Runs"), "de": words("Läufe") });
        let manifest = json!({ "version": 1, "title": "Runs", "size": { "w": 4, "h": 3 }, "dataVersion": 1 });
        let page = "<!doctype html><p id=\"v\"></p><script>board.onData((data) => { document.getElementById('v').textContent = String(data && data.runs); });</script>";
        let idea = written.path().join("tiles/runs");
        fs::create_dir_all(&idea).unwrap();
        let all: [(&str, &str); 4] = [("idea.json", &card.to_string()), ("widget.json", &manifest.to_string()), ("index.html", page), ("example.json", "{ \"runs\": 3 }\n")];
        for (file, text) in all.iter().chain(files) {
            let path = idea.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        let made = Command::new(env!("CARGO_BIN_EXE_tilee-gallery")).arg("index").arg(written.path()).arg("--out").arg(folder.path().join("shared")).output().unwrap();
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
        Self(folder)
    }

    /// The same, where the idea runs the project `sleep`, which is one package at this version.
    pub fn with_project(version: u32, package: &str) -> Self {
        let refresh = json!({ "command": "./refresh.py", "every": "1h" });
        let manifest = json!({ "version": 1, "title": "Runs", "size": { "w": 4, "h": 3 }, "dataVersion": 1, "project": "sleep", "refresh": refresh });
        let about = json!({ "version": version, "package": "sleep-tool", "hosts": ["api.example.org"], "purpose": { "en": "Reads your sleep.", "de": "Liest deinen Schlaf." } });
        let lock = format!("sleep-tool=={package} --hash=sha256:{}\n", "a".repeat(64));
        let files = [
            ("widget.json", &*manifest.to_string()),
            ("refresh.py", "#!/usr/bin/env python3\nprint('{}')\n"),
            ("../../projects/sleep/project.json", &about.to_string()),
            ("../../projects/sleep/lock.txt", &lock),
        ];
        Self::new(version, &files)
    }

    pub fn path(&self) -> &Path {
        self.0.path()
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
        let warned = self.warned();
        if std::thread::panicking() {
            eprintln!("The log: {warned:#?}");
        } else {
            assert_eq!(warned, Vec::<String>::new());
        }
    }
}

/// Anna's builder and assistant, each in a run that no workspace is asked for.
fn runs() -> Routes {
    Routes::new().takes("rt_", |Token { secret, .. }| async move {
        let run = |id: &'static str, kind| Ok(Caller::new("anna", By::Run(Run { id: id.into(), kind }), |_| Ok(true)));
        match secret.as_str() {
            "rt_builder" => run("run_1", RunKind::Builder),
            "rt_assistant" => run("run_2", RunKind::Assistant),
            _ => Err(Refusal::unknown("invalid_token", "no")),
        }
    })
}

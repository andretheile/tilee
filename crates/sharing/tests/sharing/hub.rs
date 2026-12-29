//! A small hub with a few people, what they have published, and what their pages are told.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Request, header};
use axum::response::{IntoResponse as _, Response};
use futures_util::FutureExt as _;
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_boards::Boards;
use tilee_channels::{Channel, Channels};
use tilee_chat::{Chat, Ended};
use tilee_day::Day;
use tilee_gallery::Gallery;
use tilee_kit::clients::Client;
use tilee_kit::live::{Event, Stream, Topic};
use tilee_kit::settings::Env;
use tilee_kit::{By, Caller, Clock, Console, Kit, Log, Routes, Run, RunKind, Token, Tuning, secrets};
use tilee_mail::Post;
use tilee_net::{Net, Parts, Reach};
use tilee_scripts::Scripts;
use tilee_sharing::{On, Sharing, commands};
use tilee_tiles::Tiles;
use tilee_workbench::Workbench;
use tilee_workspaces::Workspaces;
use tower_service::Service as _;

use crate::phones::Phones;

/// Where the hub is, unless a test says otherwise.
pub const HERE: &str = "tilee.example";

pub struct Hub {
    pub kit: Arc<Kit>,
    pub clock: Clock,
    pub sharing: Arc<Sharing>,
    pub channels: Channels,
    pub phones: Option<Phones>,
    pub asks: Asks,
    /// The live connections that are open, each with whose it is.
    pages: Mutex<Vec<(String, Body)>>,
    told: Mutex<Vec<String>>,
    /// What the log says that should not be there.
    pub warned: Arc<Mutex<Vec<String>>>,
    env: Env,
    data: TempDir,
}

/// Whoever sends the hub something.
#[derive(Clone)]
pub struct Asks {
    pub router: Router,
    routes: Routes,
    /// The name of the server.
    at: String,
}

impl Asks {
    /// `who` is a session, or a token, or nobody (``).
    pub async fn sent(&self, who: &str, method: &str, path: &str, body: Value) -> Response {
        self.sent_from(Client::Unknown, who, method, path, if body.is_null() { Body::empty() } else { Body::from(body.to_string()) }).await
    }

    async fn sent_from(&self, from: Client, who: &str, method: &str, path: &str, body: Body) -> Response {
        let request = Request::builder().method(method).uri(path).header(header::HOST, &self.at).header(header::ORIGIN, format!("https://{}", self.at));
        let request = match who {
            "" => request,
            who if who.contains('_') => request.header(header::AUTHORIZATION, format!("Bearer {who}")),
            who => request.header(header::COOKIE, format!("__Host-board_session={who}")),
        };
        self.router.clone().call(request.extension(from).body(body).unwrap()).await.unwrap()
    }
}

/// A tile with a page of its own, of this title.
pub fn page(title: &str) -> Value {
    json!({ "version": 1, "title": title })
}

/// One that was made to know its people.
pub fn poll() -> Value {
    json!({ "version": 1, "title": "Poll", "de": { "title": "Umfrage" }, "people": true })
}

/// The gallery of a product that comes with one starter, a poll that is made to know its people.
fn with_a_poll(data: &Path) -> PathBuf {
    let gallery = data.join("gallery");
    let starter = gallery.join("starters/poll");
    std::fs::create_dir_all(&starter).unwrap();
    let words = json!({ "title": "Poll", "description": "What everybody likes" });
    let about = json!({ "version": 1, "size": { "w": 4, "h": 3 }, "dataVersion": 1, "tags": ["family"], "people": true, "en": words, "de": words });
    let files = [("starter.json", about.to_string()), ("strings.json", r#"{ "en": {}, "de": {} }"#.into()), ("index.html", "<p>".into())];
    let examples = ["example.en.json", "example.de.json"].map(|file| (file, "{}".to_owned()));
    for (file, content) in files.into_iter().chain(examples) {
        std::fs::write(starter.join(file), content).unwrap();
    }
    std::fs::write(gallery.join("ideas.json"), "[]").unwrap();
    gallery
}

impl Hub {
    /// Anna, Ben, Carl and Dora, signed in with sessions of their names. Anna has published `todo`, `plan`, a site, a
    /// script and `poll`, which was made to know its people.
    pub async fn new() -> Self {
        let hub = Self::empty().await;
        let club = json!({ "version": 1, "title": "CLUB", "kind": "site", "site": "club" });
        let backup = json!({ "version": 1, "title": "BACKUP", "kind": "script", "refresh": { "command": "./a.py", "every": "1h" } });
        hub.publishes("anna", [("todo", page("TODO")), ("plan", page("PLAN")), ("club", club), ("backup", backup), ("poll", poll())]).await;
        hub.told();
        hub
    }

    /// The same people, and nothing published.
    pub async fn empty() -> Self {
        Self::set(&[("PAGES", "on")]).await
    }

    /// The same on a server that is set so. Its runs are those that a token names ([`runs`]).
    pub async fn set(more: &[(&str, &str)]) -> Self {
        Self::made(HERE, &nowhere(), more, |_| runs()).await
    }

    /// The same, and the four can write to their assistants. Runs are those of the chat.
    pub async fn with_chat() -> Self {
        Self::made(HERE, &nowhere(), &[], Chat::routes).await
    }

    /// The same at this name, from which `net` leads to others.
    pub async fn at(name: &str, net: &Net, more: &[(&str, &str)]) -> Self {
        Self::made(name, net, more, |_| runs()).await
    }

    async fn made(at: &str, net: &Net, more: &[(&str, &str)], runs: fn(&Chat) -> Routes) -> Self {
        let (data, origin) = (tempfile::tempdir().unwrap(), format!("https://{at}"));
        let gallery = with_a_poll(data.path());
        let env =
            [("MODE", "server"), ("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", &origin), ("EVENTS_TOKEN_FILE", "x"), ("GALLERY_DIR", gallery.to_str().unwrap())];
        let env: Env = env.iter().chain(more).copied().collect();
        let clock = Clock::new();
        let waits = ["device-waits-gather", "publish-answer"].map(|wait| (wait.to_owned(), Duration::ZERO)).into();
        let warned = Arc::<Mutex<Vec<String>>>::default();
        let warns = Arc::clone(&warned);
        let log = Log::new(Box::new(move |line| {
            if !line.contains(" info ") {
                warns.lock().unwrap().push(line);
            }
        }));
        let kit = Kit::open(&env, Tuning::trial(HashMap::new(), waits, HashMap::new()), clock.clone(), log).unwrap();
        let post = Post::open(&kit, &env, net).unwrap();
        let channels = Channels::open(&kit, &env, net, &post).unwrap();
        let workspaces = Workspaces::new(&kit, &env, &post).unwrap();
        let boards = Boards::new(&kit, &env, &workspaces).unwrap();
        let workbench = Arc::new(Workbench::new(&kit, &env, &channels, &workspaces, &boards).unwrap());
        let chat = Chat::new(&kit, &workspaces, &boards, &channels, &workbench, None);
        let scripts = Scripts::new(&kit, &env, net.clone()).unwrap();
        let on = tilee_gallery::On { kit: &kit, net, channels: &channels, workspaces: &workspaces, boards: &boards, workbench: &workbench, chat: &chat };
        let gallery = Gallery::new(&env, &on).unwrap();
        let on = tilee_tiles::On { kit: &kit, channels: &channels, boards: &boards, chat: &chat, scripts: &scripts, gallery: &gallery };
        let tiles = Arc::new(Tiles::new(&env, &on).unwrap());
        let day = Day::new(&kit, &channels, &boards, &workspaces, &workbench, &chat);
        let greets = Box::new(|stream: Stream| {
            stream.line().tell(&Event::changed("build"));
            stream
        });
        let on = On {
            kit: &kit,
            net,
            workspaces: &workspaces,
            boards: &boards,
            channels: &channels,
            workbench: &workbench,
            chat: &chat,
            gallery: &gallery,
            tiles: &tiles,
            day: &day,
            greets,
        };
        let sharing = Sharing::new(&env, on).unwrap();
        let areas = [sharing.routes(), gallery.routes(), tiles.routes(), day.routes(), workbench.routes(), channels.routes(), boards.routes(), workspaces.routes(), runs(&chat)];
        let routes = areas.into_iter().fold(Routes::new(), Routes::and);
        let asks = Asks { router: routes.clone().serve(&kit), routes, at: at.to_owned() };
        let hub = Self { kit, clock, sharing, channels, phones: None, asks, pages: Mutex::default(), told: Mutex::default(), warned, env, data };
        for (handle, name) in [("anna", "Anna"), ("ben", "Ben"), ("carl", "Carl"), ("dora", "Dora")] {
            hub.has_person(handle, name).await;
            hub.opens(handle, Topic::Account(handle.into()));
        }
        hub.opens("page", Topic::Page("anna".into()));
        hub
    }

    pub async fn has_person(&self, handle: &str, name: &str) {
        let (session, token) = (secrets::hash(handle), secrets::hash(&format!("bw_{handle}")));
        self.sql(&format!(
            "INSERT INTO users (id, handle, name, password, created_at) VALUES ('{handle}', '{handle}', '{name}', '', '2026-01-01T00:00:00.000Z');
             INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES ('{session}', '{handle}', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z');
             INSERT INTO workspace_tokens (user_id, hash, created_at, own) VALUES ('{handle}', '{token}', '2026-01-01T00:00:00.000Z', 0);"
        ))
        .await;
    }

    /// The account's workspace sends the board that others see, with these tiles, each by its `widget.json`. What follows
    /// from that is done when this returns.
    pub async fn publishes(&self, account: &str, tiles: impl IntoIterator<Item = (&str, Value)>) {
        self.sends(account, "published", tiles, &[]).await;
    }

    /// The account's own board has these tiles of its own, and shows these of others.
    pub async fn works_on(&self, account: &str, tiles: impl IntoIterator<Item = (&str, Value)>, of_others: &[&str]) {
        self.sends(account, "draft", tiles, of_others).await;
        self.told();
    }

    /// A tile may have its page in its `widget.json` too, as `page`.
    pub async fn sends(&self, account: &str, view: &str, tiles: impl IntoIterator<Item = (&str, Value)>, of_others: &[&str]) {
        let files = tiles.into_iter().flat_map(|(name, mut tile)| {
            let page = tile.as_object_mut().unwrap().remove("page").unwrap_or_else(|| "<p>".into());
            [(format!("widgets/{name}/widget.json"), tile.to_string().into()), (format!("widgets/{name}/index.html"), page)]
        });
        let mut files: serde_json::Map<_, _> = files.collect();
        let pinned: Vec<_> = of_others.iter().enumerate().map(|(row, tile)| json!({ "widget": tile, "x": 0, "y": row * 3, "w": 4, "h": 3 })).collect();
        files.insert("board.json".to_owned(), json!({ "version": 1, "title": "Board", "pinned": pinned }).to_string().into());
        self.does(&format!("bw_{account}"), "PUT", &format!("/api/workspace/snapshot/{view}"), json!({ "commit": "abc1234", "files": files })).await;
    }

    /// What somebody's page gets of their board.
    pub async fn board(&self, who: &str) -> Value {
        self.does(who, "GET", "/api/board", Value::Null).await
    }

    /// Anna shares a tile with somebody.
    pub async fn gives(&self, tile: &str, who: &str, access: &str) {
        self.does("anna", "PUT", &format!("/api/shares/{tile}/people/{who}"), json!({ "access": access })).await;
        self.told();
    }

    pub async fn sql(&self, sql: &str) {
        let sql = sql.to_owned();
        self.kit.change_all(move |everyone| Ok(everyone.db().execute_batch(&sql)?)).await.unwrap();
    }

    /// A number that a query of the directory answers with.
    pub async fn count(&self, sql: &str) -> i64 {
        let sql = sql.to_owned();
        self.kit.look_at_all(move |everyone| Ok(everyone.db().query_row(&sql, [], |row| row.get(0))?)).await.unwrap()
    }

    /// The status, and the answer, which is what its route says that it gives. `who` is a session, or a token, or nobody (``).
    pub async fn asks(&self, who: &str, method: &str, path: &str, body: Value) -> (u16, Value) {
        let response = self.asks.sent(who, method, path, body).await;
        let status = response.status();
        let body = to_bytes(response.into_body(), 1_000_000).await.unwrap();
        self.settles().await;
        if body.is_empty() {
            return (status.as_u16(), Value::Null);
        }
        let body = serde_json::from_slice(&body).unwrap();
        if status.is_success() {
            self.asks.routes.gives(method, path, &body).unwrap_or_else(|why| panic!("{method} {path}: {why}"));
        }
        (status.as_u16(), body)
    }

    /// Somebody gives the hub a file.
    pub async fn is_given(&self, who: &str, path: &str, bytes: impl Into<Body>) {
        let answer = self.asks.sent_from(Client::Unknown, who, "PUT", path, bytes.into()).await;
        assert!(answer.status().is_success(), "{path}: {}", answer.status());
        self.settles().await;
    }

    /// Where it keeps its files.
    pub fn data(&self) -> &Path {
        self.data.path()
    }

    /// An operator gives a command, which another process does than the hub: its exit code, and what is on the screen.
    pub async fn admin(&self, words: &[&str]) -> (u8, Vec<String>) {
        let words: Vec<_> = words.iter().map(|word| (*word).to_owned()).collect();
        let screen = Arc::new(Screen::default());
        let open = || Kit::open(&self.env, Tuning::default(), self.clock.clone(), Log::new(Box::new(|line| panic!("{line}"))));
        let code = commands().run(&words, &self.env, Arc::<Screen>::clone(&screen), open).await;
        let lines = std::mem::take(&mut *screen.0.lock().unwrap());
        (code, lines)
    }

    /// Everything that was begun is done, and heard.
    pub async fn settles(&self) {
        self.kit.work.settled().await;
        self.hear();
    }

    /// A run of Anna's is over, and she hears of it on these channels.
    pub async fn run_ends(&self, run: &str, told_on: &[Channel]) {
        let run = json!({ "id": run, "conversation": "assistant", "origin": "chat", "status": "done", "agent": "claude", "startedAt": null, "endedAt": null, "error": null });
        self.kit.tell(&Ended { account: "anna".into(), run: serde_json::from_value(run).unwrap(), answer: None, failure: None, told_on: told_on.to_vec() });
        self.settles().await;
    }

    /// The answer to something that is done.
    pub async fn does(&self, who: &str, method: &str, path: &str, body: Value) -> Value {
        let (status, answer) = self.asks(who, method, path, body).await;
        assert!((200..300).contains(&status), "{method} {path}: {status} {answer}");
        answer
    }

    /// The status and the code of a refusal.
    pub async fn refuses(&self, who: &str, method: &str, path: &str, body: Value) -> String {
        let (status, answer) = self.asks(who, method, path, body).await;
        format!("{status} {}", answer["error"]["code"].as_str().unwrap_or("done"))
    }

    /// A list of Anna's with these people on it.
    pub async fn list(&self, name: &str, members: &[&str]) -> String {
        let list = self.does("anna", "POST", "/api/lists", json!({ "name": name })).await["id"].as_str().unwrap().to_owned();
        for member in members {
            self.does("anna", "PUT", &format!("/api/lists/{list}/members/{member}"), Value::Null).await;
        }
        self.told();
        list
    }

    /// Somebody opens a page that hears this.
    pub fn opens(&self, whose: &str, topic: Topic) {
        let page = self.kit.live.open().hearing(topic).into_response().into_body();
        self.pages.lock().unwrap().push((whose.to_owned(), page));
    }

    /// Somebody opens a page that hears what a route tells, unless that is refused. The answer is its status. It is `whose`
    /// in what the pages were told.
    pub async fn comes(&self, whose: &str, who: &str, path: &str, from: u8) -> u16 {
        let page = self.asks.sent_from(Client::V4([192, 0, 2, from].into()), who, "GET", path, Body::empty()).await;
        let status = page.status().as_u16();
        if status == 200 {
            self.pages.lock().unwrap().push((whose.to_owned(), page.into_body()));
            self.settles().await;
        }
        status
    }

    /// Whoever has this open leaves.
    pub fn leaves(&self, whose: &str) {
        self.pages.lock().unwrap().retain(|(who, _)| who != whose);
    }

    /// What the open pages were told since this was asked last: `ben: shares`, with what the event holds if it holds
    /// something, and `ben: over` once the hub ended it.
    pub fn told(&self) -> Vec<String> {
        let mut told = std::mem::take(&mut *self.told.lock().unwrap());
        told.sort();
        told
    }

    /// Takes down what the pages were told of one request. Nobody is told the same twice.
    fn hear(&self) {
        let mut told = BTreeSet::new();
        self.pages.lock().unwrap().retain_mut(|(whose, page)| {
            while let Some(frame) = page.frame().now_or_never() {
                let Some(Ok(frame)) = frame else {
                    told.insert(format!("{whose}: over"));
                    return false;
                };
                let text = String::from_utf8(frame.into_data().unwrap().to_vec()).unwrap();
                let Some((name, data)) = text.strip_prefix("event: ").and_then(|text| text.trim_end().split_once("\ndata: ")) else { continue };
                let line = if data == "{}" { format!("{whose}: {name}") } else { format!("{whose}: {name} {data}") };
                // What a yes enters is a step of its own after the answer, and is told again. So is that another server heard.
                assert!(told.insert(line) || matches!(name, "asks" | "notices") || self.kit.settings.other_servers, "{whose} was told twice: {name} {data}");
            }
            true
        });
        self.told.lock().unwrap().extend(told);
    }

    /// What the server's monitoring was told, without which account it was.
    pub fn happened(&self) -> Vec<String> {
        let events = self.kit.events().unwrap();
        events.keep(true).unwrap();
        events.after(None).unwrap().events.iter().map(|event| format!("{} {}", event.kind, serde_json::to_value(&event.fields).unwrap()["with"].as_str().unwrap())).collect()
    }

    pub async fn suspends(&self, who: &str, suspended: bool) {
        self.sql(&format!("UPDATE users SET suspended_at = {} WHERE id = '{who}'", if suspended { "'2026-01-02T00:00:00.000Z'" } else { "NULL" })).await;
    }

    /// Some time goes by.
    pub fn later(&self, by: Duration) {
        self.clock.move_by(by.as_millis() as i64);
    }

    /// The hub looks what is due.
    pub async fn looks(&self) {
        assert!(self.kit.work.round("asks").await);
        self.settles().await;
    }
}

/// What an operator sees of a command.
#[derive(Default)]
struct Screen(Mutex<Vec<String>>);

impl Console for Screen {
    fn out(&self, line: String) {
        self.say(line);
    }

    fn say(&self, line: String) {
        self.0.lock().unwrap().push(line);
    }

    fn read(&self, _: u64) -> std::io::Result<Vec<u8>> {
        Ok(Vec::new())
    }
}

impl Drop for Hub {
    fn drop(&mut self) {
        let warned = std::mem::take(&mut *self.warned.lock().unwrap());
        assert!(warned.is_empty() || std::thread::panicking(), "{warned:?}");
    }
}

/// A network in which every address may be reached.
fn nowhere() -> Net {
    Net::new(Parts { reach: Reach::only(|_| true), ..Parts::default() }).unwrap()
}

/// `br_anna_…`: a run of hers, by which kind it is.
fn runs() -> Routes {
    Routes::new().takes("br_", move |Token { secret, .. }| async move {
        let [_, account, run] = secret.splitn(3, '_').collect::<Vec<_>>()[..] else { panic!("{secret}") };
        let kind = match run {
            "routine" => RunKind::Routine("gone".into()),
            routine if routine.starts_with("r_") => RunKind::Routine(routine.into()),
            "builder" => RunKind::Builder,
            _ => RunKind::Assistant,
        };
        Ok(Caller::new(account, By::Run(Run { id: run.into(), kind }), |_| Ok(true)))
    })
}

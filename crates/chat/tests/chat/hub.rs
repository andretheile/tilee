//! A hub that has the chat and the workspaces, and Anna, who uses it.

use std::collections::HashMap;
use std::fs;
use std::future::ready;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{self, Request, header};
use axum::response::{IntoResponse as _, Response};
use http_body_util::BodyExt as _;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_boards::{Boards, View};
use tilee_channels::Channels;
use tilee_chat::{Chat, Ended, NoAgent, Routine, Run, Settled, SettledSince, Standing};
use tilee_kit::live::Topic;
use tilee_kit::settings::Env;
use tilee_kit::{Account, Answer, Caller, Clock, Kit, Log, Own, Record, Routes, Tuning, secrets};
use tilee_mail::Post;
use tilee_model::Models;
use tilee_net::{Net, Parts};
use tilee_stand_ins::TelegramStandIn;
use tilee_storage::Outcome;
use tilee_workbench::Workbench;
use tilee_workspaces::Workspaces;
use tokio::time::timeout;
use tower_service::Service as _;

pub const PAGE: &str = "https://tilee.example";
pub const TILES: &str = "https://tiles.example";
pub const NOW: &str = "2026-12-24T08:00:00.000Z";
/// Anna's chat with the bot.
pub const PHONE: i64 = 4001;

pub struct Hub {
    pub kit: Arc<Kit>,
    pub models: Models,
    pub chat: Chat,
    pub boards: Boards,
    router: Router,
    routes: Routes,
    ended: Arc<Mutex<Vec<Ended>>>,
    /// How Anna's routines stand, by their ids.
    pub routines: Arc<Mutex<HashMap<&'static str, Standing>>>,
    /// What came of her questions to other people, the newest first, and what was asked for of that.
    pub settled: Arc<Mutex<(Vec<Settled>, Vec<SettledSince>)>>,
    log: Arc<Mutex<Vec<String>>>,
    pub data: Arc<TempDir>,
}

/// A record as an account keeps it, which belongs to a part that is not asked here.
macro_rules! given {
    ($name:ident, $kind:literal, $id:literal) => {
        #[derive(Serialize, Deserialize)]
        pub struct $name(pub Value);

        impl Record for $name {
            const KIND: &'static str = $kind;

            fn id(&self) -> &str {
                self.0[$id].as_str().unwrap_or_default()
            }
        }
    };
}

given!(Agents, "agents-report", "");
given!(Chosen, "agent-chosen", "");
given!(Access, "agent-access", "agent");
given!(TileChat, "tile-chat", "widget");
given!(Settings, "agent-settings", "agent");
given!(Internet, "internet", "");
given!(Wish, "wish", "set");

/// What Anna allows Claude.
pub fn access(until: Value, paused: bool, paused_until: Value) -> Access {
    Access(json!({ "agent": "claude", "stay": "always", "signedInUntil": until, "counting": true, "paused": paused, "pausedUntil": paused_until }))
}

/// A chat about a tile that is open.
pub fn tile_chat(tile: &str) -> TileChat {
    TileChat(json!({ "widget": tile, "id": "tc_0123456789ab", "title": tile, "createdAt": NOW, "threadId": null, "topicFrom": NOW, "introducedSession": null }))
}

pub fn routine() -> Routine {
    Routine { id: "r1".into(), title: "Plants".into(), prompt: "Which plants need water?".into(), quiet: false }
}

/// What each message says, with who says it or what it is about.
pub fn said(state: &Value) -> Vec<(&str, &str)> {
    let messages = state["messages"].as_array().unwrap();
    messages.iter().map(|message| (message["notice"].as_str().or(message["role"].as_str()).unwrap(), message["text"].as_str().unwrap())).collect()
}

/// A run as it is kept.
pub fn kept_run(own: &Account<'_>, run: &str) -> Answer<Value> {
    let kept: String = own.db().query_one("SELECT run FROM runs WHERE id = ?", [run], |row| row.get(0))?;
    Ok(serde_json::from_str(&kept)?)
}

/// Keeps a run that a hub of another version may have written, or an earlier one with a change.
pub fn keep_run(own: &Own<'_>, run: &Value) -> Answer<()> {
    let keep =
        "INSERT INTO runs (id, conversation, status, routine, ended_at, run) SELECT ?1 ->> '$.id', ?1 ->> '$.conversation', ?1 ->> '$.status', ?1 ->> '$.routine.id', NULL, ?1
        WHERE true ON CONFLICT (id) DO UPDATE SET run = excluded.run";
    own.db().execute(keep, [run.to_string()])?;
    Ok(())
}

/// The messages of a conversation as they are kept, the oldest first.
pub fn kept_messages(own: &Account<'_>, conversation: &str) -> Answer<Vec<Value>> {
    let mut kept = own.db().prepare("SELECT message FROM messages WHERE conversation = ? ORDER BY seq")?;
    let kept = kept.query_map([conversation], |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(kept.iter().map(|message| serde_json::from_str(message)).collect::<Result<_, _>>()?)
}

/// Keeps a message with this key.
pub fn keep_message(own: &Own<'_>, message: &Value, key: Option<&str>) -> Answer<()> {
    let keep = "INSERT INTO messages (id, conversation, role, notice, run, key, message) SELECT ?1 ->> '$.id', ?1 ->> '$.conversation', ?1 ->> '$.role', ?1 ->> '$.notice', ?1 ->> '$.run', ?2, ?1";
    own.db().execute(keep, (message.to_string(), key))?;
    Ok(())
}

impl Hub {
    /// Claude answers Anna. She manages the page account `club`, as Ben does.
    pub async fn new() -> Self {
        Self::with_waits(&[]).await
    }

    /// The same with its own waits, in milliseconds.
    pub async fn with_waits(waits: &[(&str, u64)]) -> Self {
        let hub = Self::on(Arc::new(tempfile::tempdir().unwrap()), waits, &[]);
        hub.people().await;
        hub
    }

    /// The same with a bot in Telegram, with which Anna has the chat [`PHONE`].
    pub async fn with_bot() -> (Self, TelegramStandIn) {
        let (data, telegram) = (Arc::new(tempfile::tempdir().unwrap()), TelegramStandIn::start().await);
        let token = data.path().join("token");
        fs::write(&token, telegram.token()).unwrap();
        let hub = Self::on(data, &[], &[("TELEGRAM_TOKEN_FILE", token.to_str().unwrap()), ("TELEGRAM_API_URL", &telegram.url())]);
        hub.people().await;
        let has = format!("INSERT INTO channel_links (user_id, channel, chat_id, assistant, since) VALUES ('anna', 'telegram', '{PHONE}', 1, '{NOW}')");
        hub.kit.change_all(move |everyone| Ok(everyone.db().execute(&has, [])?)).await.unwrap();
        (hub, telegram)
    }

    /// The same with a model of the server's own at this address, which Anna's workspace has the program for.
    pub async fn with_model(at: std::net::SocketAddr) -> Self {
        let hub = Self::on(Arc::new(tempfile::tempdir().unwrap()), &[], &[("MODEL_URL", &format!("http://{at}")), ("MODEL_NAME", "org/glimmer:30b")]);
        hub.people().await;
        hub
    }

    async fn people(&self) {
        let session = secrets::hash("annas");
        let [annas, clubs] = ["bw_anna", "bw_club"].map(secrets::hash);
        let made = self.kit.change_all(move |everyone| {
            everyone.db().execute_batch(&format!(
                "INSERT INTO users (id, handle, name, password, created_at, kind) VALUES
                   ('anna', 'anna', 'Anna', '', '{NOW}', 'person'), ('ben', 'ben', 'Ben', '', '{NOW}', 'person'),
                   ('club', 'club', 'Club', '', '{NOW}', 'page');
                 INSERT INTO page_managers (account_id, manager_id, added_at) VALUES ('club', 'anna', '{NOW}'), ('club', 'ben', '{NOW}');
                 INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES ('{session}', 'anna', '{NOW}', '{NOW}');
                 INSERT INTO workspace_tokens (user_id, hash, created_at, own) VALUES ('anna', '{annas}', '{NOW}', 0), ('club', '{clubs}', '{NOW}', 0);"
            ))?;
            Ok(())
        });
        made.await.unwrap();
        for account in ["anna", "club"] {
            self.has(account, Agents(json!({ "agents": { "claude": { "installed": true, "signedIn": true } }, "at": NOW }))).await;
            self.has(account, Chosen(json!({ "agent": "claude", "by": "user" }))).await;
        }
    }

    /// A hub whose assistant answers something in the chat about the tile `busy`, so that all else waits for its turn.
    /// Beside it are the workspaces, which are there for as long as they are kept.
    pub async fn busy() -> (Self, [Page; 2]) {
        let hub = Self::new().await;
        let workspaces = [hub.runner().await, hub.runner_of("club").await];
        hub.has("anna", tile_chat("busy")).await;
        hub.writes("assistant:busy", "Count to a million").await;
        (hub, workspaces)
    }

    /// Another hub on what is stored, as after a new start. This one ends.
    pub async fn again(self) -> Self {
        self.kit.close().await;
        Self::on(self.data, &[], &[])
    }

    /// The same, with the server's own model at this address.
    pub async fn again_with(self, model: std::net::SocketAddr) -> Self {
        self.kit.close().await;
        Self::on(self.data, &[], &[("MODEL_URL", &format!("http://{model}")), ("MODEL_NAME", "org/glimmer:30b")])
    }

    fn on(data: Arc<TempDir>, waits: &[(&str, u64)], more: &[(&str, &str)]) -> Self {
        let env: Env =
            [("MODE", "server"), ("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", PAGE), ("WIDGET_ORIGIN", TILES)].into_iter().chain(more.iter().copied()).collect();
        let clock = Clock::new();
        clock.set(Some(NOW.parse().unwrap()));
        let log = Arc::new(Mutex::new(Vec::new()));
        let writes = Arc::clone(&log);
        // Whatever goes on is over soon, also the look at what there is to tell somebody's devices.
        let waits = waits.iter().chain(&[("device-waits-gather", 5)]).map(|&(name, wait)| (name.to_owned(), Duration::from_millis(wait))).collect();
        // A file has 1 MB at the most, and three wait.
        let most = [("upload-bytes", 1 << 20), ("uploads-waiting-bytes", 3 << 20)].map(|(name, most)| (name.to_owned(), most)).into();
        let kit = Kit::open(&env, Tuning::trial([].into(), waits, most), clock, Log::new(Box::new(move |line| writes.lock().unwrap().push(line)))).unwrap();
        let net = Net::new(Parts::default()).unwrap();
        let post = Post::open(&kit, &env, &net).unwrap();
        let channels = Channels::open(&kit, &env, &net, &post).unwrap();
        let workspaces = Workspaces::new(&kit, &env, &post).unwrap();
        let boards = Boards::new(&kit, &env, &workspaces).unwrap();
        let workbench = Arc::new(Workbench::new(&kit, &env, &channels, &workspaces, &boards).unwrap());
        let models = Models::read(&kit, &env, &net).unwrap();
        let chat = Chat::new(&kit, &workspaces, &boards, &channels, &workbench, Some(models.clone()));
        let routines = Arc::<Mutex<HashMap<&'static str, Standing>>>::default();
        let stand = Arc::clone(&routines);
        chat.asks_routines(move |_, id| Ok(Some(stand.lock().unwrap().get(id).cloned().unwrap_or_default())));
        let settled = Arc::<Mutex<(Vec<Settled>, Vec<SettledSince>)>>::default();
        let asked = Arc::clone(&settled);
        chat.asks_settled(move |_, which| {
            let (settled, asked) = &mut *asked.lock().unwrap();
            asked.push(which.clone());
            ready(Ok(settled.iter().filter(|settled| settled.at > which.since).take(which.most).cloned().collect()))
        });
        let ended = Arc::new(Mutex::new(Vec::new()));
        let hears = Arc::clone(&ended);
        kit.on(move |news: &Ended| hears.lock().unwrap().push(news.clone()));
        let routes = chat.routes().and(channels.routes()).and(workspaces.routes()).and(boards.routes()).and(workbench.routes());
        Self { router: routes.clone().serve(&kit), routes, kit, models, chat, boards, ended, routines, settled, log, data }
    }

    pub async fn has<R: Record + Send + 'static>(&self, account: &str, record: R) {
        self.kit.change(account, move |own| Ok(own.put(&record)?)).await.unwrap();
    }

    /// Changes something of Anna's through the chat's own functions.
    pub async fn change<T: Send + 'static>(&self, work: impl FnOnce(&Chat, &Own<'_>) -> Answer<T> + Send + 'static) -> T {
        let chat = self.chat.clone();
        self.kit.change("anna", move |own| work(&chat, own)).await.unwrap()
    }

    /// Has Anna's assistant do a routine.
    pub async fn starts(&self, routine: Routine) -> Result<Run, NoAgent> {
        let board = self.boards.board("anna", View::Draft).await.unwrap();
        self.change(move |chat, own| chat.start(own, &board, routine)).await
    }

    /// What Anna's browser asks: the status, and the body.
    pub async fn asks(&self, method: &str, path: &str, body: Value) -> (u16, Value) {
        self.sends(Request::builder().method(method).uri(path).header(header::COOKIE, "__Host-board_session=annas").header(header::ORIGIN, PAGE), body).await
    }

    /// What somebody reads who comes with a token.
    pub async fn gets(&self, token: &str, path: &str) -> (u16, Value) {
        self.sends(Request::get(path).header(header::AUTHORIZATION, format!("Bearer {token}")), Value::Null).await
    }

    /// What somebody posts who comes with a token.
    pub async fn posts(&self, token: &str, path: &str, body: Value) -> (u16, Value) {
        self.sends(Request::post(path).header(header::AUTHORIZATION, format!("Bearer {token}")), body).await
    }

    /// Anna's browser acts for a page account from now on.
    pub async fn acts_for(&self, account: &'static str) {
        self.kit.change_all(move |everyone| Ok(everyone.db().execute("UPDATE sessions SET acting_as = ?", [account])?)).await.unwrap();
    }

    /// Somebody's builder is switched on or off, and what follows from that is done.
    pub async fn lets_build(&self, person: &'static str, on: bool) -> Outcome<bool> {
        let chat = self.chat.clone();
        let set = self.kit.change_all(move |everyone| chat.lets_build(everyone, person, on)).await.unwrap();
        self.kit.work.settled().await;
        set
    }

    /// Anna's workspace keeps things from its agents.
    pub async fn is_protected(&self) {
        let marks = "INSERT INTO separate_users (user_id, marked_at) VALUES ('anna', '2026-01-01T00:00:00.000Z')";
        self.kit.change_all(|everyone| Ok(everyone.db().execute(marks, [])?)).await.unwrap();
        let key = json!({ "kty": "EC", "crv": "P-256", "x": "x".repeat(43), "y": "y".repeat(43) });
        self.puts("/api/workspace/secrets", json!({ "secrets": [], "publicKey": key, "protected": true })).await;
    }

    /// The same, and it has a file space.
    pub async fn has_file_space(&self) {
        self.is_protected().await;
        self.puts("/api/workspace/usage", json!({ "files": 1, "database": 1, "limit": 9, "over": false })).await;
    }

    /// Anna's workspace says something of itself, which is taken.
    pub async fn puts(&self, path: &str, body: Value) {
        let (status, body) = self.sends(Request::put(path).header(header::AUTHORIZATION, "Bearer bw_anna"), body).await;
        assert_eq!(status, 200, "{body}");
    }

    async fn sends(&self, request: http::request::Builder, body: Value) -> (u16, Value) {
        let body = if body.is_null() { Body::empty() } else { Body::from(body.to_string()) };
        self.call(request.body(body).unwrap()).await
    }

    /// The answer to any request.
    pub async fn answer(&self, request: Request<Body>) -> Response {
        self.router.clone().call(request).await.unwrap()
    }

    /// The status and the JSON of the answer to any request. It is what its route says that it gives.
    pub async fn call(&self, request: Request<Body>) -> (u16, Value) {
        let (method, path) = (request.method().to_string(), request.uri().path().to_owned());
        let response = self.answer(request).await;
        let status = response.status();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let body = serde_json::from_slice(&body).unwrap();
        if status.is_success() {
            self.routes.gives(&method, &path, &body).unwrap_or_else(|why| panic!("{method} {path}: {why}"));
        }
        (status.as_u16(), body)
    }

    /// Anna's workspace connects.
    pub async fn runner(&self) -> Page {
        self.runner_of("anna").await
    }

    pub async fn runner_of(&self, account: &str) -> Page {
        // What was for one that is not there is not for this one.
        self.kit.work.settled().await;
        let request = Request::get("/api/workspace/triggers").header(header::AUTHORIZATION, format!("Bearer bw_{account}")).header("x-board-knows", "intake").body(Body::empty());
        let response = self.answer(request.unwrap()).await;
        assert_eq!(response.status(), 200);
        let runner = Page(response.into_body(), "trigger");
        // Everybody has heard of it, and what waited goes.
        self.kit.look_at_all(|_| Ok(())).await.unwrap();
        self.kit.work.settled().await;
        runner
    }

    /// Anna's workspace sends her board: what stands on it, and which of its tiles have a playbook.
    pub async fn has_board(&self, pinned: Value, playbooks: &[&str]) {
        self.has_board_with(pinned, playbooks.iter().map(|&tile| (tile, "Look twice.\n"))).await;
    }

    /// The same, with what the playbooks say.
    pub async fn has_board_with(&self, pinned: Value, playbooks: impl IntoIterator<Item = (&str, &str)>) {
        let mut files = json!({ "board.json": json!({ "version": 1, "title": "Annas", "pinned": pinned }).to_string() });
        for (name, title) in [("todo", "To do"), ("notes", "Notes"), ("extra", "Extra")] {
            files[format!("widgets/{name}/widget.json")] = json!({ "version": 1, "title": title }).to_string().into();
            files[format!("widgets/{name}/index.html")] = "<!doctype html><p>".into();
        }
        for (tile, text) in playbooks {
            files[format!("playbooks/{tile}.md")] = text.into();
        }
        self.puts("/api/workspace/snapshot/draft", json!({ "commit": "abc1234", "files": files })).await;
    }

    /// Anna's workspace says how its agents stand.
    pub async fn reports(&self, agents: Value) -> (u16, Value) {
        self.sends(Request::put("/api/workspace/agents").header(header::AUTHORIZATION, "Bearer bw_anna"), json!({ "agents": agents })).await
    }

    /// Anna's workspace says something of a run.
    pub async fn says(&self, run: &str, events: Value) -> (u16, Value) {
        self.says_for("anna", run, events).await
    }

    /// Somebody's workspace says something of a run.
    pub async fn says_for(&self, account: &str, run: &str, events: Value) -> (u16, Value) {
        self.posts(&format!("bw_{account}"), &format!("/api/workspace/runs/{run}/events"), json!({ "events": events })).await
    }

    /// A run of Anna's ends well with this answer, and what waited goes.
    pub async fn ends(&self, run: &str, answer: &str) {
        assert_eq!(self.says(run, json!([{ "type": "end", "ok": true, "text": answer }])).await.0, 200);
        self.kit.work.settled().await;
    }

    /// Anna's workspace says how something went that it was asked.
    pub async fn answers(&self, trigger: &Value, ok: bool, message: &str) {
        let path = format!("/api/workspace/triggers/{}/result", trigger["id"].as_str().unwrap());
        assert_eq!(self.posts("bw_anna", &path, json!({ "ok": ok, "message": message })).await.0, 200);
    }

    /// The code of a refusal.
    pub async fn refused(&self, method: &str, path: &str, body: Value) -> (u16, String) {
        let (status, body) = self.asks(method, path, body).await;
        (status, body["error"]["code"].as_str().unwrap_or_else(|| panic!("this was not refused: {body}")).to_owned())
    }

    /// Anna writes something, which is taken; the id of its run.
    pub async fn run(&self, conversation: &str, text: &str) -> String {
        self.writes(conversation, text).await["run"]["id"].as_str().unwrap().to_owned()
    }

    /// Anna writes something, which is taken; the answer has the message and its run.
    pub async fn writes(&self, conversation: &str, text: &str) -> Value {
        let (status, answer) = self.asks("POST", "/api/chat/messages", json!({ "text": text, "conversation": conversation })).await;
        assert_eq!(status, 202, "{answer}");
        answer
    }

    pub async fn reads(&self, conversation: &str) -> Value {
        self.asks("GET", &format!("/api/chat?conversation={conversation}"), Value::Null).await.1
    }

    pub fn ended(&self) -> Vec<Ended> {
        self.ended.lock().unwrap().clone()
    }

    pub fn log(&self) -> Vec<String> {
        self.log.lock().unwrap().clone()
    }

    /// A page of Anna's that is open from now on, and hears of the chat.
    pub fn page(&self) -> Page {
        self.page_of("chat")
    }

    /// One of somebody who signed in.
    pub fn page_as(&self, caller: &Caller) -> Page {
        Page(self.kit.live.open().of(caller).hearing(Topic::Account("anna".into())).into_response().into_body(), "chat")
    }

    /// One that hears of something else.
    pub fn page_of(&self, what: &'static str) -> Page {
        Page(self.kit.live.open().hearing(Topic::Account("anna".into())).into_response().into_body(), what)
    }

    /// The names of what an open page of Anna's hears while something is done.
    pub async fn told(&self, page: &mut Page) -> Vec<String> {
        self.kit.work.settled().await;
        page.names().await
    }
}

/// A line on which somebody hears what happens, and which of it is looked at here.
pub struct Page(Body, &'static str);

impl Page {
    /// The next thing that it hears.
    pub async fn hears(&mut self) -> Value {
        loop {
            let frame = timeout(Duration::from_secs(5), self.0.frame()).await.expect("something is said").unwrap().unwrap();
            let text = String::from_utf8(frame.into_data().unwrap().to_vec()).unwrap();
            if let Some(data) = text.strip_prefix(&format!("event: {}\ndata: ", self.1)) {
                return serde_json::from_str(data).unwrap();
            }
        }
    }

    /// All that it heard so far.
    pub async fn heard(&mut self) -> Vec<Value> {
        let begins = format!("event: {}\ndata: ", self.1);
        self.events().await.iter().filter_map(|event| event.strip_prefix(&begins)).map(|data| serde_json::from_str(data).unwrap()).collect()
    }

    async fn names(&mut self) -> Vec<String> {
        self.events().await.iter().filter_map(|event| event.strip_prefix("event: ")?.lines().next()).map(str::to_owned).collect()
    }

    async fn events(&mut self) -> Vec<String> {
        let mut events = Vec::new();
        while let Ok(Some(Ok(frame))) = timeout(Duration::from_millis(20), self.0.frame()).await {
            let text = String::from_utf8(frame.into_data().unwrap().to_vec()).unwrap();
            events.extend(text.split("\n\n").map(str::to_owned));
        }
        events
    }
}

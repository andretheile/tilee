//! A hub that has the chat alone, and Anna, who uses it.

use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::Body;
use axum::http::{Request, header};
use axum::response::IntoResponse as _;
use http_body_util::BodyExt as _;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_chat::{Chat, Ended};
use tilee_kit::live::Topic;
use tilee_kit::settings::Env;
use tilee_kit::{Answer, Clock, Kit, Log, Own, Record, Tuning, secrets};
use tower_service::Service as _;

const PAGE: &str = "https://tilee.example";
pub const NOW: &str = "2026-12-24T08:00:00.000Z";

pub struct Hub {
    pub kit: Arc<Kit>,
    pub chat: Chat,
    router: Router,
    ended: Arc<Mutex<Vec<Ended>>>,
    _data: TempDir,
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

impl Hub {
    /// Claude answers Anna. She manages the page account `club`.
    pub async fn new() -> Self {
        let data = tempfile::tempdir().unwrap();
        let env: Env = [("MODE", "server"), ("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", PAGE)].into_iter().collect();
        let clock = Clock::new();
        clock.set(Some(NOW.parse().unwrap()));
        let kit = Kit::open(&env, Tuning::default(), clock, Log::new(Box::new(|_| {}))).unwrap();
        let session = secrets::hash("annas");
        let made = kit.change_all(move |everyone| {
            everyone.db().execute_batch(&format!(
                "INSERT INTO users (id, handle, name, password, created_at, kind) VALUES
                   ('anna', 'anna', 'Anna', '', '{NOW}', 'person'), ('club', 'club', 'Club', '', '{NOW}', 'page');
                 INSERT INTO page_managers (account_id, manager_id, added_at) VALUES ('club', 'anna', '{NOW}');
                 INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES ('{session}', 'anna', '{NOW}', '{NOW}');"
            ))?;
            Ok(())
        });
        made.await.unwrap();
        let chat = Chat::new(&kit);
        let ended = Arc::new(Mutex::new(Vec::new()));
        let hears = Arc::clone(&ended);
        kit.on(move |news: &Ended| hears.lock().unwrap().push(news.clone()));
        let hub = Self { router: chat.routes().serve(&kit), kit, chat, ended, _data: data };
        for account in ["anna", "club"] {
            hub.has(account, Agents(json!({ "agents": { "claude": { "installed": true, "signedIn": true } }, "at": NOW }))).await;
            hub.has(account, Chosen(json!({ "agent": "claude", "by": "user" }))).await;
        }
        hub
    }

    pub async fn has<R: Record + Send + 'static>(&self, account: &str, record: R) {
        self.kit.change(account, move |own| Ok(own.put(&record)?)).await.unwrap();
    }

    /// Changes something of Anna's through the chat's own functions.
    pub async fn change<T: Send + 'static>(&self, work: impl FnOnce(&Chat, &Own<'_>) -> Answer<T> + Send + 'static) -> T {
        let chat = self.chat.clone();
        self.kit.change("anna", move |own| work(&chat, own)).await.unwrap()
    }

    /// The status, and the body.
    pub async fn asks(&self, method: &str, path: &str, body: Value) -> (u16, Value) {
        let body = if body.is_null() { Body::empty() } else { Body::from(body.to_string()) };
        let request = Request::builder().method(method).uri(path).header(header::COOKIE, "__Host-board_session=annas").header(header::ORIGIN, PAGE);
        let response = self.router.clone().call(request.body(body).unwrap()).await.unwrap();
        let status = response.status().as_u16();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&body).unwrap())
    }

    /// The code of a refusal.
    pub async fn refused(&self, method: &str, path: &str, body: Value) -> (u16, String) {
        let (status, body) = self.asks(method, path, body).await;
        (status, body["error"]["code"].as_str().unwrap_or_else(|| panic!("this was not refused: {body}")).to_owned())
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

    /// A page of Anna's that is open from now on.
    pub fn page(&self) -> Page {
        Page(self.kit.live.open().hearing(Topic::Account("anna".into())).into_response().into_body())
    }
}

pub struct Page(Body);

impl Page {
    /// What the chat told it so far.
    pub async fn heard(&mut self) -> Vec<Value> {
        let mut heard = Vec::new();
        while let Ok(Some(Ok(frame))) = tokio::time::timeout(std::time::Duration::from_millis(20), self.0.frame()).await {
            let text = String::from_utf8(frame.into_data().unwrap().to_vec()).unwrap();
            for event in text.split("\n\n") {
                heard.extend(event.strip_prefix("event: chat\ndata: ").map(|data| serde_json::from_str::<Value>(data).unwrap()));
            }
        }
        heard
    }
}

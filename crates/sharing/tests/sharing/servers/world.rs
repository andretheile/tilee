//! Servers that know nothing of each other but their names, and the network between them.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::Request;
use futures_util::future::BoxFuture;
use serde_json::{Value, json};
use tilee_kit::clients::Client;
use tilee_net::{Lookup, Net, Parts};
use tilee_stand_ins::{Asked, Certificate, Reply, Web};
use tower_service::Service as _;

use crate::hub::{HERE, Hub, page};

pub const THERE: &str = "far.example";
/// Where a test says itself who is there.
pub const ELSEWHERE: &str = "eve.example";

const NOTHING: Value = Value::Null;

/// What is at a name, and answers.
pub type Answers = Arc<dyn Fn(Asked) -> BoxFuture<'static, Reply> + Send + Sync>;

pub fn answers(reply: impl Fn(&Asked) -> Reply + Send + Sync + 'static) -> Answers {
    Arc::new(move |asked| {
        let reply = reply(&asked);
        Box::pin(async { reply })
    })
}

fn answers_as(router: Router) -> Answers {
    const SAYS: [&str; 4] = ["content-type", "content-digest", "signature-input", "signature"];
    Arc::new(move |asked| {
        let mut router = router.clone();
        Box::pin(async move {
            let request = asked.headers.iter().fold(Request::builder().method(&*asked.method).uri(&asked.path), |request, (name, value)| request.header(name, value));
            let answer = router.call(request.extension(Client::Unknown).body(Body::from(asked.body)).unwrap()).await.unwrap();
            let (status, headers) = (answer.status().as_u16(), answer.headers().clone());
            let headers = SAYS.into_iter().filter_map(|name| Some((name, headers.get(name)?.to_str().unwrap().to_owned()))).collect();
            Reply::Answer { status, headers, body: to_bytes(answer.into_body(), 10_000_000).await.unwrap().into() }
        })
    })
}

/// All that a server can reach. Whoever asks is led to it by a name, over TLS, as out there.
pub struct Network {
    web: Web,
    at: Arc<Mutex<HashMap<String, Answers>>>,
    pub net: Net,
}

impl Network {
    pub async fn new() -> Self {
        let certificate = Certificate::of(&[HERE, THERE, ELSEWHERE, "github.com", "objects.githubusercontent.com"]);
        let at = Arc::<Mutex<HashMap<String, Answers>>>::default();
        // Nothing was released yet.
        at.lock().unwrap().insert("github.com".to_owned(), answers(|_| Reply::status(404)));
        let all = Arc::clone(&at);
        let web = Web::start(Some(&certificate), move |asked| {
            let answers = asked.header("host").and_then(|name| all.lock().unwrap().get(name).cloned());
            // Where nothing is, the connection ends.
            async move { if let Some(answers) = answers { answers(asked).await } else { Reply::Raw(Vec::new()) } }
        });
        let (web, outside) = (web.await, SocketAddr::from(([198, 41, 0, 4], 443)));
        let lookup = Lookup::new(move |_, _| async move { Ok(vec![outside]) });
        let net = Net::new(Parts { lookup, stands: [(outside, web.address)].into(), authorities: vec![certificate.pem()], ..Parts::default() }).unwrap();
        Self { web, at, net }
    }

    /// What is at this name from now on. What was there is given back.
    pub fn set(&self, name: &str, answers: Option<Answers>) -> Option<Answers> {
        let mut at = self.at.lock().unwrap();
        if let Some(answers) = answers { at.insert(name.to_owned(), answers) } else { at.remove(name) }
    }

    /// A server that has part in this, unless `more` says otherwise.
    pub async fn hub(&self, name: &str, more: &[(&str, &str)]) -> Hub {
        let hub = Hub::at(name, &self.net, &[&[("SERVERS", "on")], more].concat()).await;
        self.set(name, Some(answers_as(hub.asks.router.clone())));
        hub
    }

    /// What was asked of a server: `GET /.well-known/tilee-server`, or `read` for a message that says so.
    pub fn asked(&self, name: &str) -> Vec<String> {
        let of_it = self.web.asked().into_iter().filter(|asked| asked.header("host") == Some(name));
        of_it
            .map(|asked| serde_json::from_slice::<Value>(&asked.body).map_or_else(|_| format!("{} {}", asked.method, asked.path), |said| said["say"].as_str().unwrap().to_owned()))
            .collect()
    }

    /// Everything that these have to say to each other was said, and heard.
    pub async fn settles(&self, hubs: &[&Hub]) {
        loop {
            let asked = self.web.asked().len();
            for hub in hubs {
                hub.settles().await;
            }
            if self.web.asked().len() == asked {
                return;
            }
        }
    }
}

/// Anna's server and Ben's. Anna has published `budget` and `plans`.
pub struct Two {
    pub here: Hub,
    pub there: Hub,
    pub network: Network,
}

pub fn budget() -> Value {
    json!({
        "version": 1, "title": "Budget", "de": { "title": "Haushalt" }, "description": "What is left", "refresh": { "command": "./secret.mjs", "every": "15m" }, "people": true,
        "page": "<p>budget 1",
    })
}

impl Two {
    pub async fn new() -> Self {
        let network = Network::new().await;
        let two = Self { here: network.hub(HERE, &[]).await, there: network.hub(THERE, &[]).await, network };
        two.here.publishes("anna", [("budget", budget()), ("plans", page("Plans"))]).await;
        two.here.does("anna", "PUT", "/api/data/budget", json!({ "left": 240 })).await;
        two.settles().await;
        two.told();
        two
    }

    pub async fn settles(&self) {
        self.network.settles(&[&self.here, &self.there]).await;
    }

    /// What the pages of both servers were told.
    pub fn told(&self) -> [Vec<String>; 2] {
        [self.here.told(), self.there.told()]
    }

    /// Time goes by for both, and they do what is due then.
    pub async fn later(&self, by: Duration) {
        for hub in [&self.here, &self.there] {
            hub.later(by);
            hub.kit.work.soon("servers.send");
            hub.kit.work.soon("servers.hourly");
        }
        self.settles().await;
    }

    pub async fn proposes(&self, tile: &str, who: &str) -> (u16, Value) {
        self.here.asks("anna", "POST", "/api/other-servers/given", json!({ "widget": tile, "person": who })).await
    }

    pub async fn confirms(&self, code: &Value) -> (u16, Value) {
        self.here.asks("anna", "POST", "/api/other-servers/given/confirm", json!({ "code": code })).await
    }

    /// Anna offers a tile to somebody there, in both steps, and their server has heard of it. This is the share.
    pub async fn offers(&self, tile: &str, who: &str) -> String {
        let (_, proposed) = self.proposes(tile, &format!("{who}@{THERE}")).await;
        let (status, given) = self.confirms(&proposed["code"]).await;
        assert_eq!(status, 201, "{given}");
        self.settles().await;
        given["share"].as_str().unwrap().to_owned()
    }

    /// What somebody there does with a share: `POST …/accept`, or `DELETE`.
    pub async fn answers(&self, who: &str, share: &str, accepts: bool) -> (u16, Value) {
        let path = format!("/api/other-servers/received/{HERE}/{share}");
        let answer = if accepts { self.there.asks(who, "POST", &format!("{path}/accept"), NOTHING).await } else { self.there.asks(who, "DELETE", &path, NOTHING).await };
        self.settles().await;
        answer
    }

    /// Ben has the tile on his board, with what it holds.
    pub async fn gives(&self, tile: &str) -> String {
        let share = self.offers(tile, "ben").await;
        assert_eq!(self.answers("ben", &share, true).await.0, 200);
        self.there.works_on("ben", [], &[&at(tile)]).await;
        self.settles().await;
        assert!(self.there.board("ben").await["widgets"][at(tile)].is_object());
        self.settles().await;
        self.told();
        share
    }

    /// What Anna gave to other servers, and what somebody there was given.
    pub async fn given(&self) -> Vec<Value> {
        let all = self.here.does("anna", "GET", "/api/other-servers", NOTHING).await;
        all["given"].as_array().unwrap().clone()
    }

    pub async fn received(&self, who: &str) -> Vec<Value> {
        let all = self.there.does(who, "GET", "/api/other-servers", NOTHING).await;
        all["received"].as_array().unwrap().clone()
    }
}

/// A tile of Anna's, as others call it.
pub fn at(tile: &str) -> String {
    format!("@anna@{HERE}/{tile}")
}

/// How a share stands on one side: `accepted`, or `ended stopped`.
pub fn stands(share: &Value) -> String {
    [&share["state"], &share["why"]].into_iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" ")
}

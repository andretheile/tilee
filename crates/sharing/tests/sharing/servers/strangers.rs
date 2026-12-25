//! Servers that nobody here vouches for: what one that is written by hand gets, and what one gets that misbehaves.

use std::sync::{Arc, Mutex};

use axum::http::header;
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_kit::Clock;
use tilee_servers::keys::{Random, ServerKey};
use tilee_servers::signed::{Headers, INBOX, To, read_request, sign_answer, sign_request};
use tilee_servers::{CARD, ServerName};
use tilee_stand_ins::{Asked, Reply};

use super::world::{Answers, ELSEWHERE, Network, answers, budget, stands};
use crate::hub::{HERE, Hub, page};

const NOTHING: Value = Value::Null;

/// Eve's server. It says what a test has it say, and signs it.
struct Eve {
    key: ServerKey,
    /// What it answers when it is asked for its tile.
    tile: Mutex<Value>,
    heard: Mutex<Vec<Value>>,
    /// Beside the server that it is there with.
    network: Network,
    clock: Clock,
    _folder: TempDir,
}

fn name(name: &str) -> ServerName {
    ServerName::parse(name).unwrap()
}

fn eve() -> Value {
    json!({ "id": "r5Yk0vQ2mZt8cXw1LhNf7g", "handle": "eve", "name": "Eve" })
}

fn gift() -> String {
    format!("@eve@{ELSEWHERE}/gift")
}

impl Eve {
    /// Anna's server, and this one beside it.
    async fn beside_a_hub() -> (Hub, Arc<Self>) {
        let network = Network::new().await;
        let hub = network.hub(HERE, &[]).await;
        hub.publishes("anna", [("budget", budget()), ("plans", page("Plans"))]).await;
        hub.told();
        let folder = tempfile::tempdir().unwrap();
        let key = ServerKey::load_or_make(&folder.path().join("key")).unwrap();
        let this = Arc::new(Self { key, tile: Mutex::default(), heard: Mutex::default(), network, clock: hub.clock.clone(), _folder: folder });
        this.network.set(ELSEWHERE, Some(this.answers()));
        (hub, this)
    }

    fn now(&self) -> u64 {
        u64::try_from(self.clock.now().0 / 1000).unwrap()
    }

    fn answers(self: &Arc<Self>) -> Answers {
        let weak = Arc::downgrade(self);
        answers(move |asked| {
            let this = weak.upgrade().unwrap();
            let server = name(ELSEWHERE);
            if asked.path == CARD {
                let card = json!({ "server": ELSEWHERE, "speaks": [1], "key": this.key.public, "before": [] }).to_string();
                return signed(sign_answer(&this.key, &server, To::Card, this.now(), 200, card.as_bytes()), card);
            }
            let claim = read_request(&server, &headers_of(asked), &asked.body).unwrap();
            let says: Value = serde_json::from_slice(&asked.body).unwrap();
            let body = if says["say"] == "read" { this.tile.lock().unwrap().to_string() } else { "{}".to_owned() };
            this.heard.lock().unwrap().push(says);
            signed(sign_answer(&this.key, &server, To::Request(claim.signature()), this.now(), 200, body.as_bytes()), body)
        })
    }

    /// A message to Anna's server, and what that answers. `to` is the server that it was signed for.
    async fn sends(&self, hub: &Hub, to: &str, says: &Value) -> (u16, Value) {
        let body = says.to_string();
        let (headers, _) = sign_request(&self.key, &name(ELSEWHERE), &name(to), self.now(), body.as_bytes());
        self.posts(hub, &headers, body).await
    }

    async fn posts(&self, hub: &Hub, headers: &Headers, body: String) -> (u16, Value) {
        let url = format!("https://{HERE}{INBOX}").parse().unwrap();
        let mut ask = tilee_net::Ask::post(url, "application/json", body);
        for (name, value) in pairs(headers) {
            ask.headers.insert(name, value.parse().unwrap());
        }
        let answer = self.network.net.ask(ask, std::time::Duration::from_secs(20)).await.unwrap();
        let status = answer.status.as_u16();
        let body = answer.bytes(1_000_000).await.unwrap();
        self.network.settles(&[hub]).await;
        (status, serde_json::from_slice(&body).unwrap())
    }

    async fn says(&self, hub: &Hub, says: Value) -> (u16, Value) {
        self.sends(hub, HERE, &says).await
    }

    /// Offers Anna `gift`. This is the share.
    async fn offers(&self, hub: &Hub) -> (u16, String) {
        let share = Random::random().to_string();
        let offer = json!({ "say": "offer", "share": share, "to": "anna", "from": eve(), "tile": { "name": "gift", "title": "Gift" }, "may": "look" });
        (self.says(hub, offer).await.0, share)
    }

    /// Anna takes a tile of Eve's, and has it on her board. This is the share, and the board.
    async fn gives(&self, hub: &Hub, manifest: Value, html: &str) -> (String, Value) {
        let (page, data) = (json!({ "version": "1", "html": html }), json!({ "version": "1", "at": null, "value": { "n": 1 } }));
        *self.tile.lock().unwrap() = json!({ "from": eve(), "manifest": manifest, "page": page, "data": data });
        let (status, share) = self.offers(hub).await;
        assert_eq!(status, 200);
        hub.does("anna", "POST", &format!("/api/other-servers/received/{ELSEWHERE}/{share}/accept"), NOTHING).await;
        hub.works_on("anna", [], &[&gift()]).await;
        self.network.settles(&[hub]).await;
        (share, hub.board("anna").await)
    }

    /// Anna shares a tile with Eve. This is the share.
    async fn is_given(&self, hub: &Hub, tile: &str) -> String {
        let shown = hub.does("anna", "POST", "/api/other-servers/given", json!({ "widget": tile, "person": format!("eve@{ELSEWHERE}") })).await;
        let given = hub.does("anna", "POST", "/api/other-servers/given/confirm", json!({ "code": shown["code"] })).await;
        self.network.settles(&[hub]).await;
        given["share"].as_str().unwrap().to_owned()
    }
}

/// The headers that sign a message, each by its name.
fn pairs(headers: &Headers) -> [(&'static str, String); 3] {
    let Headers { content_digest, signature_input, signature } = headers.clone();
    [("content-digest", content_digest), ("signature-input", signature_input), ("signature", signature)]
}

fn headers_of(asked: &Asked) -> Headers {
    let [content_digest, signature_input, signature] = ["content-digest", "signature-input", "signature"].map(|name| asked.header(name).unwrap_or_default().to_owned());
    Headers { content_digest, signature_input, signature }
}

fn signed(headers: Headers, body: String) -> Reply {
    pairs(&headers).into_iter().fold(Reply::ok(body), |reply, (name, value)| reply.with(name, value))
}

async fn received(hub: &Hub) -> Vec<Value> {
    hub.does("anna", "GET", "/api/other-servers", NOTHING).await["received"].as_array().unwrap().clone()
}

#[tokio::test]
async fn one_that_follows_the_protocol_is_understood() {
    let (hub, eve_is) = Eve::beside_a_hub().await;
    let share = eve_is.is_given(&hub, "budget").await;
    let offer = eve_is.heard.lock().unwrap()[0].clone();
    let anna = &offer["from"];
    let tile = json!({ "name": "budget", "title": "Budget", "de": { "title": "Haushalt" } });
    assert_eq!(offer, json!({ "say": "offer", "share": share, "to": "eve", "from": { "id": anna["id"], "handle": "anna", "name": "Anna" }, "tile": tile, "may": "look" }));
    assert_ne!(anna["id"], "anna");

    let read = json!({ "say": "read", "share": share, "have": {} });
    assert_eq!(eve_is.says(&hub, read.clone()).await, (404, json!({ "refused": "gone" })));
    assert_eq!(eve_is.says(&hub, json!({ "say": "accept", "share": share, "person": eve() })).await, (200, json!({})));
    let (status, tile) = eve_is.says(&hub, read.clone()).await;
    let manifest = json!({ "version": 1, "title": "Budget", "de": { "title": "Haushalt" }, "description": "What is left", "size": { "w": 4, "h": 3 }, "dataVersion": 1 });
    let page = json!({ "version": tile["page"]["version"], "html": "<p>budget 1" });
    assert_eq!((status, &tile), (200, &json!({ "from": anna, "manifest": manifest, "page": page, "data": { "version": "none", "at": null, "value": null } })));

    // What it has already is not sent again.
    hub.does("anna", "PUT", "/api/data/budget", json!({ "left": 1 })).await;
    let have = json!({ "say": "read", "share": share, "have": { "page": page["version"], "data": "none" } });
    let (_, tile) = eve_is.says(&hub, have).await;
    let data = &tile["data"];
    assert_eq!(tile, json!({ "from": anna, "manifest": manifest, "data": { "version": data["version"], "at": data["at"], "value": { "left": 1 } } }));
    assert!(data["at"].is_string());

    hub.does("anna", "DELETE", &format!("/api/other-servers/given/{share}"), NOTHING).await;
    assert_eq!(eve_is.says(&hub, read).await, (404, json!({ "refused": "gone" })));
}

#[tokio::test]
async fn the_tile_of_one_is_shown_as_a_tile_that_others_may_see() {
    let (hub, eve_is) = Eve::beside_a_hub().await;
    let behind = json!({
        "version": 1, "title": "Gift", "refresh": { "command": "./x", "every": "1m" }, "queries": { "q": { "sql": "select 1" } }, "jobs": { "j": { "command": "./x" } }, "people": true,
    });
    let (_, board) = eve_is.gives(&hub, behind, "<p>hello").await;
    let tile = &board["widgets"][gift()];
    assert_eq!(tile["manifest"], json!({ "version": 1, "title": "Gift", "size": { "w": 4, "h": 3 }, "dataVersion": 1 }));
    assert_eq!((&tile["people"], &tile["shared"]["server"]), (&NOTHING, &json!({ "name": ELSEWHERE, "standing": "unproven" })));
    let holds = hub.does("anna", "GET", &format!("/api/shared/eve@{ELSEWHERE}/gift/data"), NOTHING).await;
    assert_eq!(holds, json!({ "data": { "n": 1 }, "updatedAt": null, "by": null }));
}

#[tokio::test]
async fn nothing_is_put_on_a_board_that_is_no_tile_with_a_page_of_its_own() {
    let (hub, eve_is) = Eve::beside_a_hub().await;
    for manifest in [
        json!({ "version": 1, "title": "Gift", "kind": "embed", "embed": { "url": "https://eve.example/" } }),
        json!({ "version": 1, "title": "Gift", "kind": "site", "site": "home" }),
        json!({ "version": 1, "title": "Gift", "kind": "memory" }),
        json!({ "version": 1 }),
        json!([]),
        json!("gift"),
    ] {
        let (share, board) = eve_is.gives(&hub, manifest.clone(), "<p>hello").await;
        assert_eq!(board["widgets"], json!({}), "{manifest}");
        assert_eq!(board["ended"][gift()], json!({ "owner": { "handle": format!("eve@{ELSEWHERE}"), "name": "Eve" }, "title": { "title": "Gift" }, "waits": true }));
        assert!(hub.does("anna", "GET", "/api/shared", NOTHING).await["widgets"].as_array().unwrap().is_empty());
        hub.does("anna", "DELETE", &format!("/api/other-servers/received/{ELSEWHERE}/{share}"), NOTHING).await;
        hub.later(std::time::Duration::from_secs(60 * 60));
    }
}

#[tokio::test]
async fn one_is_named_by_its_own_address_whatever_its_people_call_themselves() {
    let (hub, eve_is) = Eve::beside_a_hub().await;
    let from = json!({ "id": "x", "handle": "anna", "name": format!("Anna\u{202e}@{HERE}\n") });
    let tile = json!({ "name": "budget", "title": "Budget \u{200b}\u{2066}" });
    eve_is.says(&hub, json!({ "say": "offer", "share": Random::random(), "to": "anna", "from": from, "tile": tile, "may": "look" })).await;
    let offer = &received(&hub).await[0];
    let theirs = format!("@anna@{ELSEWHERE}/budget");
    let owner = json!({ "handle": format!("anna@{ELSEWHERE}"), "name": format!("Anna@{HERE}") });
    assert_eq!((&offer["owner"], &offer["title"], &offer["ref"]), (&owner, &json!({ "title": "Budget" }), &json!(theirs)));
    // Anna's own stays hers.
    hub.works_on("anna", [("budget", budget())], &["budget", &theirs]).await;
    let board = hub.board("anna").await;
    assert_eq!(board["widgets"].as_object().unwrap().keys().collect::<Vec<_>>(), ["budget"]);
}

#[tokio::test]
async fn what_is_not_signed_for_this_server_says_nothing() {
    let (hub, eve_is) = Eve::beside_a_hub().await;
    let share = eve_is.is_given(&hub, "budget").await;
    let end = json!({ "say": "end", "share": share, "why": "left" });
    assert_eq!(eve_is.sends(&hub, "far.example", &end).await, (401, json!({ "refused": "not_signed" })));
    assert_eq!(eve_is.posts(&hub, &Headers::default(), end.to_string()).await, (401, json!({ "refused": "not_signed" })));
    let given = hub.does("anna", "GET", "/api/other-servers", NOTHING).await;
    assert_eq!(stands(&given["given"][0]), "offered");
    assert_eq!(eve_is.says(&hub, json!({ "say": "end", "share": share, "why": "left" })).await.0, 200);
    let given = hub.does("anna", "GET", "/api/other-servers", NOTHING).await;
    assert_eq!(stands(&given["given"][0]), "ended declined");
}

#[tokio::test]
async fn an_answer_that_is_not_signed_takes_no_tile_away() {
    let (hub, eve_is) = Eve::beside_a_hub().await;
    eve_is.gives(&hub, page("Gift"), "<p>hello").await;
    // Something else is at the address now.
    eve_is.network.set(ELSEWHERE, Some(answers(|_| Reply::Answer { status: 404, headers: Vec::new(), body: br#"{"refused":"gone"}"#.into() })));
    hub.later(std::time::Duration::from_secs(120));
    for _ in 0..2 {
        assert!(hub.board("anna").await["widgets"][gift()].is_object());
        eve_is.network.settles(&[&hub]).await;
    }
    assert_eq!(stands(&received(&hub).await[0]), "accepted");
}

#[tokio::test]
async fn one_gets_no_further_than_its_bounds() {
    let (hub, eve_is) = Eve::beside_a_hub().await;
    let (_, board) = eve_is.gives(&hub, page("Gift"), &"x".repeat(6 * 1024 * 1024)).await;
    assert_eq!((&board["widgets"], &board["ended"][gift()]["waits"]), (&json!({}), &json!(true)));
    let long = json!({ "say": "offer", "share": Random::random(), "to": "anna", "from": eve(), "tile": { "name": "gift", "title": "x".repeat(70 * 1024) }, "may": "look" });
    assert_eq!(eve_is.says(&hub, long).await, (413, json!({ "error": { "code": "too_large", "message": "a message has at most 64 KB" } })));
    // Three offers wait for a person, whatever is said of the others, and 20 are heard in an hour.
    let mut answers = Vec::new();
    for _ in 0..25 {
        answers.push(eve_is.offers(&hub).await.0);
    }
    assert_eq!((answers.iter().filter(|status| **status == 200).count(), answers.last()), (19, Some(&429)));
    assert_eq!(received(&hub).await.iter().filter(|share| share["state"] == "offered").count(), 3);
}

#[tokio::test]
async fn the_two_addresses_for_other_servers_look_at_no_sign_in() {
    let (hub, _eve) = Eve::beside_a_hub().await;
    let (status, card) = hub.asks("", "GET", CARD, NOTHING).await;
    assert_eq!((status, &card["server"], &card["speaks"], &card["build"]), (200, &json!(HERE), &json!([1]), &NOTHING));
    for (method, path, takes) in [("POST", CARD, "GET"), ("DELETE", CARD, "GET"), ("GET", INBOX, "POST"), ("PUT", INBOX, "POST")] {
        for who in ["", "anna"] {
            let answer = hub.asks.sent(who, method, path, NOTHING).await;
            assert_eq!((answer.status().as_u16(), answer.headers()[header::ALLOW].to_str().unwrap()), (405, takes), "{method} {path}");
        }
    }
    // A person who is signed in is nobody here.
    assert_eq!(hub.asks("anna", "POST", INBOX, json!({ "say": "changed" })).await, (401, json!({ "refused": "not_signed" })));
}

#[tokio::test]
async fn one_address_may_ask_so_often_in_a_minute() {
    let (hub, _eve) = Eve::beside_a_hub().await;
    let mut asked = 0;
    while hub.asks("", "GET", CARD, NOTHING).await.0 == 200 {
        asked += 1;
    }
    assert!((1190..=1200).contains(&asked), "{asked}");
    assert_eq!(hub.refuses("", "GET", CARD, NOTHING).await, "429 too_many_requests");
}

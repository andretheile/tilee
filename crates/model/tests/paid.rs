//! Paid models: how one is added, what it is asked, and that nobody spends more than they may.

use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Request, header};
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, By, Caller, Clock, Kit, Log, Run, RunKind, Tuning};
use tilee_model::{Conversation, Models, OfferChanged, On, Speaker, Stands};
use tilee_net::{Net, Parts};
use tilee_stand_ins::{Asked, Reply, Web};
use tower_service::Service as _;

const KEY: &str = "sk-or-v1-0123456789";

struct Hub {
    kit: Arc<Kit>,
    models: Models,
    router: Router,
    heard: Arc<Mutex<Vec<Vec<Arc<str>>>>>,
    data: TempDir,
}

/// The provider, with one good key. An answer costs as many dollars as the question says, or nobody hears what it cost.
async fn provider() -> Web {
    Web::start(None, |asked| std::future::ready(says(&asked))).await
}

fn says(asked: &Asked) -> Reply {
    let is_known = asked.header("authorization") == Some(&format!("Bearer {KEY}"));
    match &asked.path[..] {
        "/api/v1/models" => {
            let listed = |id: &str, name: &str, more: Value| {
                let mut listed = json!({
                    "id": id, "name": name, "context_length": 1_000_000, "architecture": { "output_modalities": ["text"] }, "expiration_date": null,
                    "pricing": { "prompt": "0.000002", "completion": "0.00001" }, "top_provider": { "max_completion_tokens": 128_000 },
                    "supported_parameters": ["max_tokens", "tools"], "reasoning": { "mandatory": true, "supported_efforts": ["high", "medium", "low"] },
                });
                listed.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
                listed
            };
            let models = [
                listed("acme/large-5", "Acme: Large 5", json!({})),
                listed("acme/large-5:batch", "Acme: Large 5 (batch)", json!({})),
                listed("~acme/large-latest", "Acme: Large Latest", json!({})),
                listed("acme/painter", "Acme: Painter", json!({ "architecture": { "output_modalities": ["image"] } })),
                listed("acme/talker", "Acme: Talker", json!({ "supported_parameters": ["max_tokens"] })),
                listed("acme/short", "Acme: Short", json!({ "context_length": 8192 })),
                listed("acme/old", "Acme: Old", json!({ "expiration_date": "2027-01-01" })),
                listed("router/auto", "Auto Router", json!({ "pricing": { "prompt": "-1", "completion": "-1" } })),
                listed("bee/small", "Bee: Small", json!({ "reasoning": null, "pricing": { "prompt": "0.0000001", "completion": "0.0000004" }, "context_length": 40_000 })),
                json!({ "id": "odd" }),
            ];
            Reply::ok(json!({ "data": models }).to_string())
        }
        "/api/v1/key" if is_known => Reply::ok("{}"),
        "/api/v1/chat/completions" if is_known => {
            let asks = String::from_utf8_lossy(&asked.body).into_owned();
            let cost = asks.split_once("cost ").and_then(|(_, cost)| cost.split('.').next()?.parse::<f64>().ok());
            let usage = cost.map(|cost| format!("data: {}\n\n", json!({ "choices": [], "usage": { "cost": cost } }))).unwrap_or_default();
            let hello = json!({ "choices": [{ "delta": { "content": "Hello" }, "finish_reason": "stop" }] });
            Reply::Slowly(vec![(std::time::Duration::ZERO, &*format!("data: {hello}\n\n{usage}data: [DONE]\n\n").leak())])
        }
        _ => Reply::Answer { status: 401, headers: Vec::new(), body: "{}".into() },
    }
}

fn read(data: &TempDir, at: &str) -> Result<(Arc<Kit>, Models), Wrong> {
    let env: Env = [("MODE", "server"), ("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", "https://tilee.example"), ("OPENROUTER_URL", at)].into_iter().collect();
    let kit = Kit::open(&env, Tuning::default(), Clock::new(), Log::new(Box::new(|_| ()))).unwrap();
    let models = Models::read(&kit, &env, &Net::new(Parts::default()).unwrap())?;
    Ok((kit, models))
}

impl Hub {
    /// With the accounts anna, who runs it, and ben.
    async fn new(provider: &Web) -> Self {
        let data = tempfile::tempdir().unwrap();
        let (kit, models) = read(&data, &format!("http://{}", provider.address)).unwrap();
        let made = kit.change_all(|everyone| {
            for name in ["anna", "ben"] {
                everyone.db().execute("INSERT INTO users (id, handle, name, password, created_at, kind) VALUES (?1, ?1, ?1, '', '2026-01-01T00:00:00.000Z', 'person')", [name])?;
            }
            Ok(())
        });
        made.await.unwrap();
        let heard: Arc<Mutex<Vec<Vec<Arc<str>>>>> = Arc::default();
        let hears = Arc::clone(&heard);
        kit.on(move |changed: &OfferChanged| hears.lock().unwrap().push(changed.accounts.clone()));
        let routes =
            models.routes(|key| async move { Ok((Caller::new(key.trim_start_matches("bm_"), By::Run(Run { id: "r".into(), kind: RunKind::Assistant }), |_| Ok(true)), None)) });
        Self { router: routes.serve(&kit), kit, models, heard, data }
    }

    async fn adds(&self, name: &str, key: Option<&str>, dollars: u32) -> Answer<()> {
        let (models, new) = (self.models.clone(), self.models.finds(name, key).await?);
        self.kit.change_all(move |everyone| models.adds(everyone, new, dollars)).await
    }

    async fn gives(&self, id: i64, account: &'static str) {
        let models = self.models.clone();
        self.kit.change_all(move |everyone| models.gives(everyone, id, account, true)).await.unwrap();
    }

    async fn shown(&self) -> Value {
        let models = self.models.clone();
        json!(self.kit.look_at_all(move |everyone| models.shown(everyone)).await.unwrap())
    }

    async fn stands(&self, account: &'static str) -> Vec<Stands> {
        let models = self.models.clone();
        self.kit.look_at_all(move |everyone| Ok(models.offers(everyone, account)?.iter().map(|offer| offer.stands).collect())).await.unwrap()
    }

    /// An agent asks for this account. The answer is its status and all that it says, once it is counted what that cost.
    async fn asks(&self, account: &str, text: &str) -> (u16, String) {
        let request = Request::post("/api/model/v1/chat/completions").header(header::HOST, "tilee.example").header(header::AUTHORIZATION, format!("Bearer bm_{account}"));
        let body = json!({ "messages": [{ "role": "user", "content": text }], "stream": true, "reasoning_effort": "high" });
        let answer = self.router.clone().call(request.body(Body::from(body.to_string())).unwrap()).await.unwrap();
        let said = (answer.status().as_u16(), String::from_utf8(to_bytes(answer.into_body(), 1 << 20).await.unwrap().into()).unwrap());
        self.kit.work.settled().await;
        said
    }
}

#[tokio::test]
async fn a_model_is_added_with_a_key_that_nobody_reads_again() {
    let provider = provider().await;
    let hub = Hub::new(&provider).await;
    let priced = json!(hub.models.priced().await.unwrap());
    let large = json!({ "model": "acme/large-5", "title": "Large 5", "maker": "Acme", "reads": 2.0, "writes": 10.0 });
    assert_eq!(priced, json!([large, { "model": "bee/small", "title": "Small", "maker": "Bee", "reads": 0.1, "writes": 0.4 }]));
    for (name, key, dollars, code) in [
        ("acme/large-5", None, 5, "key_missing"),
        ("acme/large-5", Some("sk-or-v1-other"), 5, "invalid_key"),
        ("acme/large-5", Some("two words"), 5, "invalid_key"),
        ("acme/painter", Some(KEY), 5, "unknown_model"),
        ("acme/large-5", Some(KEY), 0, "invalid_limit"),
    ] {
        assert_eq!(hub.adds(name, key, dollars).await.unwrap_err().code(), code);
    }
    hub.adds("acme/large-5", Some(&format!(" {KEY}\n")), 5).await.unwrap();
    hub.adds("bee/small", None, 2).await.unwrap();
    let on = json!({ "is": "provider", "maker": "Acme", "dollars": 5, "spent": 0.0 });
    let all = hub.shown().await;
    assert_eq!((&all["hasKey"], &all["models"][0]), (&json!(true), &json!({ "id": 2, "model": "large-5", "on": on, "forChosen": true, "people": [] })));
    // Nobody has it before it is given to them.
    assert_eq!(hub.stands("anna").await, []);
    let files = [hub.data.path().join("hub.sqlite"), hub.data.path().join("hub.sqlite-wal")].map(|file| std::fs::read(file).unwrap_or_default()).concat();
    assert!(!files.windows(KEY.len()).any(|bytes| bytes == KEY.as_bytes()));
    // It is forgotten with the last model that needs it.
    let models = hub.models.clone();
    hub.kit.change_all(move |everyone| [2, 3].into_iter().try_for_each(|id| models.removes(everyone, id))).await.unwrap();
    assert_eq!(hub.shown().await, json!({ "models": [], "hasKey": false }));
}

#[tokio::test]
async fn what_an_answer_costs_is_counted_until_the_limit() {
    let provider = provider().await;
    let hub = Hub::new(&provider).await;
    hub.adds("acme/large-5", Some(KEY), 2).await.unwrap();
    hub.gives(2, "anna").await;
    hub.gives(2, "ben").await;
    hub.heard.lock().unwrap().clear();

    assert_eq!(hub.asks("anna", "This is to cost 1.").await.0, 200);
    let asked = provider.asked().pop().unwrap();
    let body: Value = serde_json::from_slice(&asked.body).unwrap();
    assert_eq!((&body["model"], &body["max_tokens"], &body["reasoning_effort"]), (&json!("acme/large-5"), &json!(16_384), &json!("high")));
    let people = |anna: f64, ben: f64| json!([{ "handle": "anna", "name": "anna", "spent": anna }, { "handle": "ben", "name": "ben", "spent": ben }]);
    let all = hub.shown().await;
    assert_eq!((&all["models"][0]["on"]["spent"], &all["models"][0]["people"]), (&json!(1.0), &people(1.0, 0.0)));
    assert_eq!((hub.stands("anna").await, hub.heard.lock().unwrap().len()), (vec![Stands::There], 0));

    assert_eq!(hub.asks("anna", "This is to cost 1.").await.0, 200);
    assert_eq!((hub.stands("anna").await, hub.stands("ben").await), (vec![Stands::Spent], vec![Stands::There]));
    assert_eq!(*hub.heard.lock().unwrap(), [["anna"].map(Arc::from)]);
    let count = provider.asked().len();
    let (status, body) = hub.asks("anna", "One more?").await;
    assert_eq!((status, &serde_json::from_str::<Value>(&body).unwrap()["error"]["code"], provider.asked().len()), (402, &json!("model_spent"), count));
    // With a higher limit it goes on.
    let models = hub.models.clone();
    hub.kit.change_all(move |everyone| models.limits(everyone, 2, 3)).await.unwrap();
    assert_eq!((hub.stands("anna").await, hub.asks("anna", "One more?").await.0), (vec![Stands::There], 200));
}

#[tokio::test]
async fn no_question_can_cost_more_than_what_is_left() {
    let provider = provider().await;
    let hub = Hub::new(&provider).await;
    hub.adds("acme/large-5", Some(KEY), 1).await.unwrap();
    hub.gives(2, "anna").await;
    // 100,000 tokens cost 20 cents to read, and so 80 are left to write with, which is more than an answer has at most.
    let most = |asked: Asked| serde_json::from_slice::<Value>(&asked.body).unwrap()["max_tokens"].clone();
    assert_eq!(hub.asks("anna", &"x".repeat(300_000)).await.0, 200);
    assert_eq!(most(provider.asked().pop().unwrap()), 16_384);
    // Nobody said what that cost, so it is what it was taken to cost: the question, and the five letters of the answer.
    let spent = hub.shown().await["models"][0]["on"]["spent"].as_f64().unwrap();
    assert!((0.2..0.201).contains(&spent), "{spent}");
    assert_eq!(hub.asks("anna", &"x".repeat(1_050_000)).await.0, 200);
    let left = most(provider.asked().pop().unwrap()).as_i64().unwrap();
    assert!((9000..10_000).contains(&left), "{left}");
    assert_eq!(hub.asks("anna", &"x".repeat(300_000)).await.0, 402);
}

#[tokio::test]
async fn a_question_that_never_arrives_costs_nothing() {
    let provider = provider().await;
    let hub = Hub::new(&provider).await;
    hub.adds("acme/large-5", Some(KEY), 1).await.unwrap();
    hub.gives(2, "anna").await;
    drop(provider);
    // An agent asks again and again while the provider is away, and each time its whole question would count.
    for _ in 0..2 {
        assert_eq!(hub.asks("anna", &"x".repeat(300_000)).await.0, 503);
    }
    assert_eq!(hub.shown().await["models"][0]["on"]["spent"], json!(0.0));
}

#[tokio::test]
async fn a_person_who_speaks_with_it_has_it_think_or_not() {
    let provider = provider().await;
    let hub = Hub::new(&provider).await;
    hub.adds("acme/large-5", Some(KEY), 5).await.unwrap();
    hub.adds("bee/small", None, 5).await.unwrap();
    for id in [2, 3] {
        hub.gives(id, "anna").await;
    }
    let speaks = async |model: &str, thinks| {
        let conversation = Conversation { before: "Be kind.".into(), lines: vec![(Speaker::Person, "Hi".into())], thinks, most: None };
        let mut spoken = hub.models.speaks(&"anna".into(), Some(model), &conversation).await.unwrap();
        while spoken.piece().await.unwrap().is_some() {}
        let body: Value = serde_json::from_slice(&provider.asked().pop().unwrap().body).unwrap();
        (body["max_tokens"].clone(), body.get("reasoning_effort").cloned(), body.get("chat_template_kwargs").cloned())
    };
    // The one always thinks, and so as little as it can. The other never does, and is told nothing.
    assert_eq!(speaks("large-5", false).await, (json!(16_384), Some(json!("low")), None));
    assert_eq!(speaks("large-5", true).await, (json!(16_384), None, None));
    assert_eq!(speaks("small", false).await, (json!(10_000), None, None));
    let models = hub.models.clone();
    let on = hub.kit.look_at_all(move |everyone| Ok(models.offered(everyone, "anna", Some("small"))?.on)).await.unwrap();
    assert_eq!(on, On::Provider { maker: "Bee".into(), dollars: 5 });
}

#[tokio::test]
async fn the_key_goes_nowhere_else() {
    let data = tempfile::tempdir().unwrap();
    let Err(Wrong(why)) = read(&data, "https://openrouter.example") else { panic!("it was taken") };
    assert!(why.starts_with("OPENROUTER_URL must be https://openrouter.ai"), "{why}");
    read(&data, "https://openrouter.ai").unwrap();
}

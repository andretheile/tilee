//! The AI models of the server, as those who run it see and change them.

use axum::http::Request;
use serde_json::{Value, json};
use tilee_stand_ins::{Asked, Reply, Web};

use crate::world::{Browser, World};

const MODELS: &str = "/api/admin/models";

/// What stands there of each: its name, whether it is for chosen people alone, and those.
fn who(all: &Value) -> Vec<(Value, Value, Vec<&str>)> {
    all["models"].as_array().unwrap().iter().map(|model| (model["model"].clone(), model["forChosen"].clone(), people(model))).collect()
}

fn people(model: &Value) -> Vec<&str> {
    model["people"].as_array().unwrap().iter().map(|person| person["handle"].as_str().unwrap()).collect()
}

async fn plain_chat(browser: &Browser) -> bool {
    browser.sees("/api/me").await["plainChat"] == true
}

#[tokio::test]
async fn an_administrator_decides_who_may_use_a_model() {
    let world = World::with(&[("MODEL_URL", "http://127.0.0.1:9"), ("MODEL_NAME", "org/glimmer:30b")]).await;
    let (anna, berta) = (world.browser_of("anna"), world.browser_of("berta"));
    let all = berta.sees(MODELS).await;
    let (id, name) = (all["models"][0]["id"].clone(), json!("org/glimmer:30b"));
    assert_eq!((who(&all), &all["models"][0]["on"], &all["hasKey"]), (vec![(name.clone(), json!(false), vec![])], &json!({ "is": "server" }), &json!(false)));
    let one = format!("{MODELS}/{id}");
    let gives = async |method: &str, handle: &str| berta.asks(method, &format!("{one}/people/{handle}"), Value::Null).await.body;
    assert_eq!(who(&gives("PUT", "Choir").await), [(name.clone(), json!(false), vec!["choir"])]);
    assert!(plain_chat(&anna).await);
    assert_eq!(who(&berta.asks("PUT", &one, json!({ "forChosen": true })).await.body), [(name.clone(), json!(true), vec!["choir"])]);
    // Whoever may not has no plain chat with it either, which their open pages hear.
    assert!(!plain_chat(&anna).await);
    world.kit.work.settled().await;
    let heard = world.hears();
    gives("PUT", "anna").await;
    world.kit.work.settled().await;
    let mut told = heard.lock().unwrap().clone();
    told.sort();
    // Their list of AIs is another one, too, and the administrators see it.
    assert_eq!((&told[..], plain_chat(&anna).await), (&["1 agents", "1 server-ai", "operators server-models"].map(str::to_owned)[..], true));
    gives("DELETE", "anna").await;
    assert_eq!(who(&gives("DELETE", "choir").await), [(name, json!(true), vec![])]);
    assert!(!plain_chat(&anna).await);
    // What it is called to everybody, until that is empty.
    let titles = async |title: &str| berta.asks("PUT", &one, json!({ "title": title })).await.body["models"][0]["title"].take();
    assert_eq!((titles("Family AI").await, titles("").await), (json!("Family AI"), Value::Null));
    for (browser, method, path, body, status, code) in [
        (&berta, "PUT", format!("{one}/people/nobody"), Value::Null, 404, "unknown_account"),
        (&anna, "PUT", format!("{one}/people/anna"), Value::Null, 403, "not_admin"),
        (&anna, "PUT", one.clone(), json!({ "forChosen": false }), 403, "not_admin"),
        (&anna, "GET", MODELS.to_owned(), Value::Null, 403, "not_admin"),
        (&berta, "PUT", one.clone(), json!({ "on": true }), 400, "invalid_body"),
        (&anna, "PUT", one.clone(), json!({ "title": "Mine" }), 403, "not_admin"),
        (&berta, "PUT", one.clone(), json!({ "title": "x".repeat(41) }), 400, "invalid_model_title"),
        (&berta, "PUT", format!("{MODELS}/99"), json!({ "forChosen": false }), 404, "no_model"),
        // It is there for as long as whoever runs the server says so with its settings.
        (&berta, "DELETE", one.clone(), Value::Null, 409, "model_set_up"),
    ] {
        let refused = browser.asks(method, &path, body).await;
        assert_eq!((refused.status, refused.code()), (status, code), "{method} {path}");
    }
    let world = world.again(&[]).await;
    assert_eq!(who(&world.browser_of("berta").sees(MODELS).await), []);
}

#[tokio::test]
async fn an_administrator_connects_a_computer_and_lets_it_go() {
    let world = World::new().await;
    let berta = world.browser_of("berta");
    let code = berta.asks("POST", &format!("{MODELS}/computer"), Value::Null).await.body["code"].as_str().unwrap().to_owned();
    let connects = json!({ "secret": code.rsplit('/').next().unwrap(), "name": "PC", "speaks": 1 });
    assert_eq!(world.browser().sends(Request::post("/api/model/computer"), connects).await.status, 200);
    let all = berta.sees(MODELS).await;
    let computer = &all["models"][0];
    // It is theirs alone until they say otherwise, and has said nothing yet.
    assert_eq!((who(&all), &computer["on"]["name"], &computer["on"]["there"]), (vec![(Value::Null, json!(true), vec!["berta"])], &json!("PC"), &json!(false)));
    let gone = berta.asks("DELETE", &format!("{MODELS}/{}", computer["id"]), Value::Null).await;
    assert_eq!((gone.status, who(&gone.body)), (200, vec![]));
}

#[tokio::test]
async fn an_administrator_adds_a_paid_model_with_a_limit() {
    let says = |asked: &Asked| match &asked.path[..] {
        "/api/v1/key" if asked.header("authorization") == Some("Bearer sk-or-v1-one") => Reply::ok("{}"),
        "/api/v1/key" => Reply::status(401),
        _ => {
            let large = json!({
                "id": "acme/large-5", "name": "Acme: Large 5", "context_length": 200_000, "architecture": { "output_modalities": ["text"] },
                "pricing": { "prompt": "0.000002", "completion": "0.00001" }, "top_provider": {}, "supported_parameters": ["tools"],
            });
            Reply::ok(json!({ "data": [large] }).to_string())
        }
    };
    let provider = Web::start(None, move |asked| std::future::ready(says(&asked))).await;
    let world = World::with(&[("OPENROUTER_URL", &format!("http://{}", provider.address))]).await;
    let (anna, berta) = (world.browser_of("anna"), world.browser_of("berta"));
    let paid = format!("{MODELS}/paid");
    assert_eq!(berta.sees(&paid).await, json!([{ "model": "acme/large-5", "title": "Large 5", "maker": "Acme", "reads": 2.0, "writes": 10.0 }]));
    let adds = async |browser: &Browser, key: Value| browser.asks("POST", &paid, json!({ "model": "acme/large-5", "dollars": 5, "key": key })).await;
    assert_eq!(
        [adds(&anna, json!("sk-or-v1-one")).await.code(), adds(&berta, json!("sk-or-v1-two")).await.code(), adds(&berta, Value::Null).await.code()],
        ["not_admin", "invalid_key", "key_missing"]
    );
    let all = adds(&berta, json!("sk-or-v1-one")).await.body;
    assert_eq!((who(&all), &all["hasKey"]), (vec![(json!("large-5"), json!(true), vec![])], &json!(true)));
    let changed = berta.asks("PUT", &format!("{MODELS}/{}", all["models"][0]["id"]), json!({ "dollars": 20 })).await.body;
    assert_eq!(changed["models"][0]["on"], json!({ "is": "provider", "maker": "Acme", "dollars": 20, "spent": 0.0 }));
    let key = format!("{MODELS}/key");
    assert_eq!(
        (berta.asks("PUT", &key, json!({ "key": "sk-or-v1-two" })).await.code(), berta.asks("PUT", &key, json!({ "key": "sk-or-v1-one" })).await.status),
        ("invalid_key", 200)
    );
}

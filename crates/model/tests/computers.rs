//! Computers that have a model of the server's: how they come, what they hear, and what becomes of their answers.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Request, header};
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_kit::settings::Env;
use tilee_kit::{By, Caller, Clock, Console, Kit, Log, Run, RunKind, Tuning};
use tilee_model::{Models, Offer, OfferChanged, Stands};
use tilee_net::{Net, Parts};
use tokio::task::JoinHandle;
use tokio::time::{sleep, timeout};
use tower_service::Service as _;

const HELLO: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"Hello\"}}]}\n\n";
const DONE: &str = "data: [DONE]\n\n";
/// How long a line without anything to say stays open.
const LINE: Duration = Duration::from_millis(300);
/// How long a computer without a line counts as being there: for a test that is about that, and for every other one, in which it
/// is not to go away between two steps on a slow machine.
const SOON: Duration = Duration::from_millis(150);
const NOT_NOW: Duration = Duration::from_secs(60);

struct Hub {
    kit: Arc<Kit>,
    models: Models,
    router: Router,
    /// Who heard that the server's AI is another one for them, each time.
    heard: Arc<Mutex<Vec<Vec<Arc<str>>>>>,
}

fn open(data: &TempDir, away: Duration) -> Hub {
    let env: Env = [("MODE", "server"), ("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", "https://tilee.example")].into_iter().collect();
    let waits = [("computerLine", LINE), ("computerAway", away), ("computerLooks", Duration::from_millis(10))].map(|(name, wait)| (name.to_owned(), wait));
    let kit = Kit::open(&env, Tuning::trial([].into(), waits.into(), [].into()), Clock::new(), Log::new(Box::new(|_| ()))).unwrap();
    let models = Models::read(&kit, &env, &Net::new(Parts::default()).unwrap()).unwrap();
    let heard: Arc<Mutex<Vec<Vec<Arc<str>>>>> = Arc::default();
    let hears = Arc::clone(&heard);
    kit.on(move |changed: &OfferChanged| hears.lock().unwrap().push(changed.accounts.clone()));
    // The key of a run is made of its account's name and that of the model that it works with.
    let routes = models.routes(|key| async move {
        let (account, model) = key.trim_start_matches("bm_").split_once('/').map_or((key.trim_start_matches("bm_"), None), |(account, model)| (account, Some(model.to_owned())));
        Ok((Caller::new(account, By::Run(Run { id: "r".into(), kind: RunKind::Assistant }), |_| Ok(true)), model))
    });
    Hub { router: routes.serve(&kit), kit, models, heard }
}

impl Hub {
    /// With the accounts anna, who runs it, and ben.
    async fn new(data: &TempDir, away: Duration) -> Self {
        let hub = open(data, away);
        let made = hub.kit.change_all(|everyone| {
            for name in ["anna", "ben"] {
                everyone.db().execute("INSERT INTO users (id, handle, name, password, created_at, kind) VALUES (?1, ?1, ?1, '', '2026-01-01T00:00:00.000Z', 'person')", [name])?;
            }
            Ok(())
        });
        made.await.unwrap();
        hub
    }

    async fn code(&self) -> String {
        let models = self.models.clone();
        let expected = self.kit.change_all(move |everyone| models.expects(everyone, "anna")).await.unwrap();
        expected.code.strip_prefix("https://tilee.example/computer/").unwrap().to_owned()
    }

    async fn sends(&self, path: &str, token: &str, body: impl Into<Body>) -> (u16, String) {
        let request = Request::post(path).header(header::HOST, "tilee.example").header(header::AUTHORIZATION, format!("Bearer {token}"));
        let answer = self.router.clone().call(request.body(body.into()).unwrap()).await.unwrap();
        (answer.status().as_u16(), String::from_utf8(to_bytes(answer.into_body(), 1 << 20).await.unwrap().into()).unwrap())
    }

    async fn json(&self, path: &str, token: &str, body: Value) -> (u16, Value) {
        let (status, body) = self.sends(path, token, body.to_string()).await;
        (status, serde_json::from_str(&body).unwrap())
    }

    /// A computer comes with a code, and gets its token.
    async fn connects(&self, name: &str) -> String {
        self.comes(json!({ "secret": self.code().await, "name": name, "speaks": 1 })).await
    }

    async fn comes(&self, comes: Value) -> String {
        let (status, body) = self.json("/api/model/computer", "", comes).await;
        assert_eq!(status, 200, "{body}");
        body["token"].as_str().unwrap().to_owned()
    }

    async fn line(&self, token: &str, answers: &[&str]) -> (u16, Value) {
        self.says(token, serving("glimmer-30b"), answers).await
    }

    async fn says(&self, token: &str, does: Value, answers: &[&str]) -> (u16, Value) {
        self.json("/api/model/computer/line", token, json!({ "does": does, "answers": answers, "speaks": 1 })).await
    }

    /// The models as administrators see them.
    async fn shown(&self) -> Value {
        let models = self.models.clone();
        json!(self.kit.look_at_all(move |everyone| models.shown(everyone)).await.unwrap())["models"].take()
    }

    async fn piece(&self, token: &str, id: &str, at: u32, last: bool, body: &str) -> u16 {
        self.sends(&format!("/api/model/computer/answers/{id}?at={at}&status=200&events=true&last={last}"), token, body.to_owned()).await.0
    }

    /// An agent asks for this account.
    fn asks(&self, account: &str) -> JoinHandle<(u16, String)> {
        let (router, key) = (self.router.clone(), format!("Bearer bm_{account}"));
        let request = Request::post("/api/model/v1/chat/completions").header(header::HOST, "tilee.example").header(header::AUTHORIZATION, key);
        let request: Request<Body> = request.body(json!({ "messages": [{ "role": "user", "content": "Hi" }], "stream": true }).to_string().into()).unwrap();
        tokio::spawn(async move {
            let answer = router.clone().call(request).await.unwrap();
            (answer.status().as_u16(), String::from_utf8(to_bytes(answer.into_body(), 1 << 20).await.unwrap().into()).unwrap())
        })
    }

    /// Those that this account may use.
    async fn offers(&self, account: &'static str) -> Vec<(String, Stands)> {
        let models = self.models.clone();
        let offers = self.kit.look_at_all(move |everyone| models.offers(everyone, account)).await.unwrap();
        offers.iter().map(|Offer { model, stands, .. }| (model.to_string(), *stands)).collect()
    }

    /// Which accounts heard since the last time that their models are others, each time.
    async fn heard(&self) -> Vec<Vec<Arc<str>>> {
        self.kit.work.settled().await;
        std::mem::take(&mut *self.heard.lock().unwrap())
    }
}

fn serving(model: &str) -> Value {
    json!({ "is": "serving", "model": model, "context": 49_152 })
}

fn code_of(body: &str) -> String {
    let body = body.trim_end().rsplit_once("data: ").map_or(body, |(_, last)| last);
    serde_json::from_str::<Value>(body).unwrap()["error"]["code"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn a_question_goes_to_the_computer_and_its_answer_comes_back_in_order() {
    let data = tempfile::tempdir().unwrap();
    let hub = Hub::new(&data, NOT_NOW).await;
    let token = hub.connects("Anna's PC").await;
    let waits = hub.line(&token, &[]);
    let asked = hub.asks("anna");
    let (status, wants) = waits.await;
    // The line is open before anybody asks, or the agent hears that the computer is not there; whoever is first.
    let (asked, wants) = if wants["asked"] == json!([]) { (hub.asks("anna"), hub.line(&token, &[]).await.1) } else { (asked, wants) };
    assert_eq!((status, wants["over"].clone()), (200, json!([])));
    let question = &wants["asked"][0];
    let id = question["id"].as_str().unwrap();
    assert_eq!((&question["body"]["model"], &question["body"]["max_tokens"]), (&json!("glimmer-30b"), &json!(12_288)));

    assert_eq!(hub.piece(&token, id, 0, false, HELLO).await, 200);
    // It did not hear that this arrived, and brings it again.
    assert_eq!(hub.piece(&token, id, 0, false, HELLO).await, 200);
    assert_eq!(hub.piece(&token, id, 2, true, DONE).await, 409);
    assert_eq!(hub.piece(&token, id, 1, true, DONE).await, 200);
    assert_eq!(asked.await.unwrap(), (200, format!("{HELLO}{DONE}")));
    assert_eq!(hub.piece(&token, id, 2, true, DONE).await, 404);
}

#[tokio::test]
async fn a_code_connects_one_computer_and_each_has_a_model_of_its_own() {
    let data = tempfile::tempdir().unwrap();
    let hub = Hub::new(&data, NOT_NOW).await;
    assert_eq!((hub.shown().await, hub.kit.offered().contains("serverAi")), (json!([]), false));
    let comes = json!({ "secret": hub.code().await, "name": " Anna's\nPC ", "speaks": 1 });
    let first = hub.comes(comes.clone()).await;
    let (status, refused) = hub.json("/api/model/computer", "", comes).await;
    assert_eq!((status, &refused["error"]["code"]), (403, &json!("invalid_code")));
    let shown = hub.shown().await;
    let (since, anna) = (shown[0]["on"]["since"].clone(), json!([{ "handle": "anna", "name": "anna" }]));
    assert_eq!(shown, json!([{ "id": shown[0]["id"], "on": { "is": "computer", "name": "Anna's PC", "since": since, "there": false }, "forChosen": true, "people": anna }]));
    hub.line(&first, &[]).await;
    // Whoever connected it uses it at first, and nobody else.
    assert_eq!((hub.offers("anna").await, hub.offers("ben").await), (vec![("glimmer-30b".into(), Stands::There)], vec![]));
    assert!(hub.kit.offered().contains("serverAi"));
    let on = json!({ "is": "computer", "name": "Anna's PC", "since": since, "there": true, "does": serving("glimmer-30b") });
    assert_eq!((&hub.shown().await[0]["model"], &hub.shown().await[0]["on"]), (&json!("glimmer-30b"), &on));

    // Another one has the same model. People tell the two apart, and each is asked by its own name.
    let second = hub.connects("Mac mini").await;
    tokio::join!(hub.line(&first, &[]), hub.line(&second, &[]));
    let both = vec![("glimmer-30b".to_owned(), Stands::There), ("glimmer-30b-2".to_owned(), Stands::There)];
    assert_eq!(hub.offers("anna").await, both);
    let asked = hub.asks("anna/glimmer-30b-2");
    let wants = hub.line(&second, &[]).await.1;
    assert_eq!((&wants["asked"][0]["body"]["model"], hub.line(&first, &[]).await.1), (&json!("glimmer-30b"), json!({ "asked": [], "over": [] })));
    asked.abort();
    let (status, body) = hub.asks("anna/other").await.unwrap();
    assert_eq!((status, code_of(&body)), (403, "model_not_yours".to_owned()));

    // They are known again after the hub was started anew, also while the computers are off.
    assert_eq!(open(&data, NOT_NOW).offers("anna").await, both.iter().map(|(model, _)| (model.clone(), Stands::Away)).collect::<Vec<_>>());
    let (models, id) = (hub.models.clone(), hub.shown().await[0]["id"].as_i64().unwrap());
    hub.heard().await;
    hub.kit.change_all(move |everyone| models.removes(everyone, id)).await.unwrap();
    assert_eq!(hub.heard().await[0], ["anna"].map(Arc::from));
    assert_eq!((hub.offers("anna").await.len(), hub.line(&first, &[]).await.0, hub.line(&second, &[]).await.0), (1, 401, 200));
    // The computer can say so itself, for itself alone.
    assert_eq!((hub.sends("/api/model/computer/leaves", &first, "").await.0, hub.offers("anna").await.len()), (401, 1));
    assert_eq!((hub.sends("/api/model/computer/leaves", &second, "").await.0, hub.offers("anna").await.len()), (200, 0));
    assert!(!hub.kit.offered().contains("serverAi"));
    // Nor does a code hold any longer than the account of whoever made it.
    let orphan = hub.code().await;
    hub.kit.change_all(|everyone| Ok(everyone.db().execute("DELETE FROM users WHERE id = 'anna'", [])?)).await.unwrap();
    assert_eq!(hub.json("/api/model/computer", "", json!({ "secret": orphan, "name": "PC", "speaks": 1 })).await.0, 403);
}

#[tokio::test]
async fn a_computer_that_comes_again_keeps_its_people() {
    let data = tempfile::tempdir().unwrap();
    let hub = Hub::new(&data, NOT_NOW).await;
    let first = hub.connects("PC").await;
    hub.line(&first, &[]).await;
    let (models, id) = (hub.models.clone(), hub.shown().await[0]["id"].as_i64().unwrap());
    hub.kit.change_all(move |everyone| models.gives(everyone, id, "ben", true)).await.unwrap();
    let again = hub.comes(json!({ "secret": hub.code().await, "name": "PC", "was": first, "speaks": 1 })).await;
    assert_eq!((hub.line(&first, &[]).await.0, hub.offers("ben").await), (401, vec![("glimmer-30b".into(), Stands::Away)]));
    // It has another model now, which is the one of the same people.
    hub.says(&again, json!({ "is": "fetching", "model": "qwen-9b", "percent": 3 }), &[]).await;
    assert_eq!(hub.offers("ben").await, [("glimmer-30b".into(), Stands::There)]);
    hub.says(&again, serving("qwen-9b"), &[]).await;
    assert_eq!((hub.offers("ben").await, hub.shown().await.as_array().unwrap().len()), (vec![("qwen-9b".into(), Stands::There)], 1));
    // A token that is nobody's any more names nobody: this is a new one.
    hub.comes(json!({ "secret": hub.code().await, "name": "PC", "was": first, "speaks": 1 })).await;
    assert_eq!(hub.shown().await.as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn a_model_is_called_as_an_administrator_likes() {
    let data = tempfile::tempdir().unwrap();
    let hub = Hub::new(&data, NOT_NOW).await;
    let (first, second) = (hub.connects("PC").await, hub.connects("Mac mini").await);
    hub.line(&first, &[]).await;
    hub.says(&second, serving("qwen-9b"), &[]).await;
    let ids = hub.shown().await.as_array().unwrap().iter().map(|model| model["id"].as_i64().unwrap()).collect::<Vec<_>>();
    let calls = async |id: i64, title: &'static str| {
        let models = hub.models.clone();
        hub.kit.change_all(move |everyone| models.calls(everyone, id, title)).await.map_err(|refusal| refusal.code().to_owned())
    };
    let called = async || {
        let models = hub.models.clone();
        let offers = hub.kit.look_at_all(move |everyone| models.offers(everyone, "anna")).await.unwrap();
        offers.iter().map(|offer| offer.called().to_owned()).collect::<Vec<_>>()
    };
    hub.heard().await;
    calls(ids[0], "  Family\n AI ").await.unwrap();
    // Those who may use it see that at once, and the administrator still sees which model it is.
    assert_eq!((called().await, hub.heard().await), (vec!["Family AI".to_owned(), "qwen-9b".to_owned()], vec![vec!["anna".into()]]));
    assert_eq!((&hub.shown().await[0]["title"], &hub.shown().await[0]["model"]), (&json!("Family AI"), &json!("glimmer-30b")));
    // What somebody chose is the same as before.
    assert_eq!(hub.offers("anna").await[0].0, "glimmer-30b");
    calls(ids[0], "Family AI").await.unwrap();
    assert_eq!(hub.heard().await, Vec::<Vec<_>>::new());
    for (id, title, code) in [
        (ids[1], "family ai", "model_title_taken"),
        (ids[1], "Glimmer-30B", "model_title_taken"),
        (ids[1], "A name that nobody could read on a button", "invalid_model_title"),
        (99, "Family AI", "no_model"),
    ] {
        assert_eq!(calls(id, title).await.unwrap_err(), code, "{title}");
    }
    // It may be called like itself, stays with the computer when that has another model, and is taken for the names of others.
    calls(ids[1], "QWEN-9B").await.unwrap();
    hub.says(&first, serving("other-4b"), &[]).await;
    hub.says(&second, serving("large-9b"), &[]).await;
    assert_eq!(called().await, ["Family AI", "QWEN-9B"]);
    hub.says(&first, serving("qwen-9b"), &[]).await;
    calls(ids[0], " ").await.unwrap();
    assert_eq!(called().await, ["qwen-9b-2", "QWEN-9B"]);
}

#[tokio::test]
async fn a_computer_that_is_off_is_said_to_be() {
    let data = tempfile::tempdir().unwrap();
    let hub = Hub::new(&data, SOON).await;
    let token = hub.connects("PC").await;
    // Nobody knows yet which model it has.
    assert_eq!(hub.asks("anna").await.unwrap().0, 403);
    // It has a model, and loads it anew.
    hub.line(&token, &[]).await;
    hub.says(&token, json!({ "is": "starting", "model": "glimmer-30b" }), &[]).await;
    let (status, body) = hub.asks("anna").await.unwrap();
    assert_eq!((status, code_of(&body)), (503, "model_away".to_owned()));
    // It is switched off in the middle of an answer.
    hub.line(&token, &[]).await;
    let asked = hub.asks("anna");
    let (_, wants) = hub.line(&token, &[]).await;
    let id = wants["asked"][0]["id"].as_str().unwrap();
    hub.piece(&token, id, 0, false, HELLO).await;
    let (status, body) = asked.await.unwrap();
    assert_eq!((status, code_of(&body)), (200, "model_broke_off".to_owned()));
    assert_eq!(hub.offers("anna").await, [("glimmer-30b".into(), Stands::Away)]);
    let (status, body) = hub.asks("anna").await.unwrap();
    assert_eq!((status, code_of(&body)), (424, "model_computer_off".to_owned()));
}

#[tokio::test]
async fn a_line_ends_by_itself_and_hears_of_whoever_left() {
    let data = tempfile::tempdir().unwrap();
    let hub = Hub::new(&data, NOT_NOW).await;
    let token = hub.connects("PC").await;
    let nothing = json!({ "asked": [], "over": [] });
    assert_eq!(hub.line(&token, &[]).await, (200, nothing.clone()));
    let asked = hub.asks("anna");
    let (_, wants) = hub.line(&token, &[]).await;
    let id = wants["asked"][0]["id"].as_str().unwrap();
    // Nobody heard the answer to that line. The next one says it again.
    assert_eq!(hub.line(&token, &[]).await.1["asked"][0]["id"], json!(id));
    asked.abort();
    assert_eq!(hub.line(&token, &[id]).await, (200, json!({ "asked": [], "over": [id] })));
    // A newer line ends the one before it at once.
    let (old, _) = tokio::join!(timeout(LINE / 2, hub.line(&token, &[])), async {
        sleep(LINE / 6).await;
        hub.line(&token, &[]).await
    });
    assert_eq!(old.unwrap(), (200, nothing));
}

#[tokio::test]
async fn a_program_that_starts_again_begins_no_answer_twice() {
    let data = tempfile::tempdir().unwrap();
    let hub = Hub::new(&data, NOT_NOW).await;
    let token = hub.connects("PC").await;
    hub.line(&token, &[]).await;
    let asked = hub.asks("anna");
    let (_, wants) = hub.line(&token, &[]).await;
    let id = wants["asked"][0]["id"].as_str().unwrap();
    hub.piece(&token, id, 0, false, HELLO).await;
    assert_eq!(hub.line(&token, &[]).await.1["asked"], json!([]));
    let (status, body) = asked.await.unwrap();
    assert_eq!((status, code_of(&body)), (200, "model_broke_off".to_owned()));
}

#[tokio::test]
async fn only_the_computer_is_heard() {
    let data = tempfile::tempdir().unwrap();
    let hub = Hub::new(&data, NOT_NOW).await;
    let token = hub.connects("PC").await;
    for other in ["", "bh_", &format!("bh_{}", "a".repeat(43)), &token[..40]] {
        assert_eq!(hub.line(other, &[]).await.0, 401, "{other}");
        assert_eq!(hub.piece(other, "x", 0, true, "").await, 401, "{other}");
    }
    let (status, refused) = hub.json("/api/model/computer/line", &token, json!({ "does": serving("m"), "answers": [], "speaks": 2 })).await;
    assert_eq!((status, &refused["error"]["code"]), (409, &json!("other_version")));
}

#[derive(Default)]
struct Prints(Mutex<Vec<String>>);

impl Console for Prints {
    fn out(&self, line: String) {
        self.0.lock().unwrap().push(line);
    }

    fn say(&self, line: String) {
        panic!("{line}");
    }

    fn read(&self, _most: u64) -> std::io::Result<Vec<u8>> {
        Ok(Vec::new())
    }
}

/// Whoever runs the server sets it up together with that, and is there before anybody has an account.
#[tokio::test]
async fn the_code_of_whoever_runs_the_server_is_for_everybody_there() {
    let data = tempfile::tempdir().unwrap();
    let hub = Hub::new(&data, NOT_NOW).await;
    // A process of its own does it, beside the hub that runs.
    let does = async |words: &[&str]| {
        let prints = Arc::new(Prints::default());
        let env = [("MODE", "server"), ("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", "https://tilee.example")].into_iter().collect();
        let (words, console): (Vec<_>, Arc<dyn Console>) = (words.iter().map(|word| (*word).to_owned()).collect(), Arc::<Prints>::clone(&prints));
        assert_eq!(tilee_model::commands().run(&words, &env, console, || Ok(open(&data, NOT_NOW).kit)).await, 0);
        prints.0.lock().unwrap().pop()
    };
    assert_eq!(does(&["model-computer", "show"]).await, None);
    let code = does(&["model-computer"]).await.unwrap();
    let secret = code.strip_prefix("https://tilee.example/computer/").unwrap();
    let comes = json!({ "secret": secret, "name": "PC", "speaks": 1 });
    let (status, came) = hub.json("/api/model/computer", "", comes.clone()).await;
    assert_eq!(status, 200, "{came}");
    let token = came["token"].as_str().unwrap();
    let models = async || serde_json::from_str::<Value>(&does(&["models"]).await.unwrap()).unwrap();
    assert_eq!(models().await, json!([{ "name": null, "on": "computer", "computer": "PC", "everyone": true, "there": false }]));
    hub.line(token, &[]).await;
    assert_eq!((hub.offers("anna").await.len(), hub.offers("ben").await.len()), (1, 1));
    assert_eq!(does(&["model-computer", "show"]).await.as_deref(), Some("PC"));
    assert_eq!(models().await, json!([{ "name": "glimmer-30b", "on": "computer", "computer": "PC", "everyone": true, "there": true }]));
    assert_eq!(hub.json("/api/model/computer", "", comes).await.0, 403);
}

/// A model of many gigabytes takes a while to come, and people choose it in the meantime.
#[tokio::test]
async fn a_model_is_known_by_its_name_before_it_answers() {
    let data = tempfile::tempdir().unwrap();
    let hub = Hub::new(&data, NOT_NOW).await;
    let token = hub.connects("PC").await;
    let says = async |does: Value| assert_eq!(hub.says(&token, does, &[]).await.0, 200);
    let glimmer = |stands: Stands| vec![("glimmer-30b".to_owned(), stands)];
    assert_eq!((hub.offers("anna").await, hub.heard().await.len()), (vec![], 0));
    says(json!({ "is": "fetching", "model": "glimmer-30b", "percent": 3 })).await;
    assert_eq!((hub.offers("anna").await, open(&data, NOT_NOW).offers("anna").await), (glimmer(Stands::Comes), glimmer(Stands::Comes)));
    let (status, body) = hub.asks("anna").await.unwrap();
    assert_eq!((status, code_of(&body)), (503, "model_away".to_owned()));
    says(json!({ "is": "starting", "model": "glimmer-30b" })).await;
    says(serving("glimmer-30b")).await;
    assert_eq!(hub.offers("anna").await, glimmer(Stands::There));
    // Pages hear when it begins to come and when it is there, and nothing in between.
    assert_eq!(hub.heard().await.len(), 2);
    // Another one takes its place once it answers, and not before.
    says(json!({ "is": "fetching", "model": "qwen-9b", "percent": 3 })).await;
    assert_eq!((hub.offers("anna").await, hub.heard().await.len()), (glimmer(Stands::There), 0));
    // They hear, too, that the computer is back after it was off, and that it is switched off again.
    let hub = open(&data, SOON);
    assert_eq!(hub.offers("anna").await, glimmer(Stands::Away));
    assert_eq!(hub.line(&token, &[]).await.0, 200);
    let both = async {
        while hub.heard.lock().unwrap().len() < 2 {
            sleep(Duration::from_millis(5)).await;
        }
    };
    timeout(LINE * 30, both).await.unwrap();
    assert_eq!((hub.offers("anna").await, hub.heard().await.len()), (glimmer(Stands::Away), 2));
}

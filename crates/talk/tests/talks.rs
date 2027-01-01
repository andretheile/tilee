//! The plain chat, as the pages of two people have it, with a model that answers by what it is asked.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Request, header};
use axum::response::Response;
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_kit::archive::{How, With};
use tilee_kit::live::Topic;
use tilee_kit::settings::Env;
use tilee_kit::{By, Caller, Clock, Deleting, Kit, Log, Refusal, Routes, Run, RunKind, Token, Tuning, secrets};
use tilee_model::Models;
use tilee_net::{Net, Parts};
use tilee_stand_ins::{Asked, Reply, Web};
use tilee_talk::Talks;
use tokio::time::timeout;
use tower_service::Service as _;

const PAGE: &str = "https://tilee.example";
const NOON: &str = "2026-12-24T12:00:00.000Z";
const TALK: &str = "talk0001";
const MOMENT: Duration = Duration::from_millis(5);
const LONG: Duration = Duration::from_secs(60);

struct Hub {
    kit: Arc<Kit>,
    models: Models,
    clock: Clock,
    routes: Routes,
    router: Router,
    service: Web,
    log: Arc<Mutex<Vec<String>>>,
    _data: TempDir,
}

/// The messages that the model was asked to go on with, as `role: text`.
fn messages(asked: &Asked) -> Vec<String> {
    let body: Value = serde_json::from_slice(&asked.body).unwrap();
    body["messages"].as_array().unwrap().iter().map(|message| format!("{}: {}", message["role"].as_str().unwrap(), message["content"].as_str().unwrap())).collect()
}

const HELLO: &str = "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\",\"content\":\"Hello\"}}]}\n\n";
const YOU: &str = "data: {\"choices\":[{\"delta\":{\"content\":\" you 🎈\"}}]}\n\n";
const THINKS: &str = "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"Hm, a secret.\"}}]}\n\n";
const ENDS: &str = "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n";
const TOO_LONG: &str = "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"length\"}]}\n\n";
const TITLE: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"\\\"A warm welcome\\\"\"}}]}\n\n";
const NO_TITLE: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"There is a lot that one could call this, and before I choose I would like to go through all of it with you, one by one, from the beginning.\"}}]}\n\n";
const DONE: &str = "data: [DONE]\n\n";

fn model(asked: &Asked) -> Reply {
    let last = messages(asked).pop().unwrap();
    Reply::Slowly(match last.trim_start_matches("user: ") {
        asks if asks.starts_with("Give this conversation a title") || asks.starts_with("Gib diesem Gespräch einen Titel") => {
            // It thinks before that too, and does not always say a title.
            let says = if messages(asked)[1] == "user: What do you call this?" { NO_TITLE } else { TITLE };
            vec![(MOMENT, THINKS), (MOMENT, says), (MOMENT, ENDS), (MOMENT, DONE)]
        }
        "Think." => vec![(MOMENT, THINKS), (MOMENT, THINKS), (MOMENT, HELLO), (MOMENT, ENDS), (MOMENT, DONE)],
        "Go on for ever." => vec![(MOMENT, HELLO), (LONG, DONE)],
        "Say a lot." => vec![(MOMENT, HELLO), (MOMENT, TOO_LONG), (MOMENT, DONE)],
        "Break." => vec![(MOMENT, HELLO)],
        "Say nothing." => vec![(MOMENT, ENDS), (MOMENT, DONE)],
        "Be off." => return Reply::status(503),
        _ => vec![(MOMENT, HELLO), (MOMENT * 3, YOU), (MOMENT, ENDS), (MOMENT, DONE)],
    })
}

impl Hub {
    /// Anna and Ben, signed in with sessions of their names; `choir` is a session of Anna's that acts for a page account.
    async fn new() -> Self {
        let service = Web::start(None, |asked| std::future::ready(model(&asked))).await;
        let at = format!("http://{}", service.address);
        Self::with(service, &[("MODEL_URL", &at), ("MODEL_NAME", "org/glimmer:30b")]).await
    }

    async fn with(service: Web, model: &[(&str, &str)]) -> Self {
        let data = tempfile::tempdir().unwrap();
        let env = [("MODE", "server"), ("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", PAGE)];
        let env: Env = env.into_iter().chain(model.iter().copied()).collect();
        let clock = Clock::new();
        clock.set(Some(NOON.parse().unwrap()));
        let log: Arc<Mutex<Vec<String>>> = Arc::default();
        let lines = Arc::clone(&log);
        let tuning = Tuning::trial([].into(), ["talk", "computerLine"].map(|name| (name.to_owned(), MOMENT)).into(), [].into());
        let kit = Kit::open(&env, tuning, clock.clone(), Log::new(Box::new(move |line| lines.lock().unwrap().push(line)))).unwrap();
        let models = Models::read(&kit, &env, &Net::new(Parts::default()).unwrap()).unwrap();
        let talks = Talks::new(&kit, models.clone(), Box::new(|stream| stream), Box::new(|_, run| Ok(run == "board")));
        let of_models = models.routes(|_| async { Err(Refusal::forbidden("no_agent", "no agent asks here")) });
        let routes = talks.routes().and(runs());
        let hub = Self { router: routes.clone().and(of_models).serve(&kit), routes, kit, models, clock, service, log, _data: data };
        let [anna, ben, choir] = ["anna", "ben", "choir"].map(secrets::hash);
        hub.sql(format!(
            "INSERT INTO users (id, handle, name, password, created_at, kind, language, timezone) VALUES
               ('anna', 'anna', 'Anna', '', '{NOON}', 'person', 'de', 'Europe/Berlin'), ('ben', 'ben', 'Ben', '', '{NOON}', 'person', NULL, NULL),
               ('choir', 'choir', 'Choir', '', '{NOON}', 'page', NULL, NULL);
             INSERT INTO page_managers (account_id, manager_id, added_at) VALUES ('choir', 'anna', '{NOON}');
             INSERT INTO sessions (hash, user_id, created_at, last_used_at, acting_as) VALUES
               ('{anna}', 'anna', '{NOON}', '2099-01-01T00:00:00.000Z', NULL), ('{ben}', 'ben', '{NOON}', '2099-01-01T00:00:00.000Z', NULL),
               ('{choir}', 'anna', '{NOON}', '2099-01-01T00:00:00.000Z', 'choir');"
        ))
        .await;
        hub
    }

    async fn sql(&self, sql: String) {
        self.kit.change_all(move |everyone| Ok(everyone.db().execute_batch(&sql)?)).await.unwrap();
    }

    async fn answers(&self, who: &str, method: &str, path: &str, body: Value) -> Response {
        let request = Request::builder().method(method).uri(path).header(header::HOST, "tilee.example").header(header::ORIGIN, PAGE);
        let request = match who.strip_prefix("br_") {
            Some(_) => request.header(header::AUTHORIZATION, format!("Bearer {who}")),
            None => request.header(header::COOKIE, format!("__Host-board_session={who}")),
        };
        self.router.clone().call(request.body(if body.is_null() { Body::empty() } else { body.to_string().into() }).unwrap()).await.unwrap()
    }

    async fn asks(&self, who: &str, method: &str, path: &str, body: Value) -> (u16, Value) {
        let response = self.answers(who, method, path, body).await;
        let status = response.status();
        let body = serde_json::from_slice(&to_bytes(response.into_body(), 10_000_000).await.unwrap()).unwrap();
        if status.is_success() {
            self.routes.gives(method, path, &body).unwrap_or_else(|why| panic!("{method} {path}: {why}"));
        }
        (status.as_u16(), body)
    }

    async fn does(&self, who: &str, method: &str, path: &str, body: Value) -> Value {
        let (status, answer) = self.asks(who, method, path, body).await;
        assert_eq!(status, 200, "{method} {path}: {answer}");
        answer
    }

    async fn refuses(&self, who: &str, method: &str, path: &str, body: Value) -> String {
        let (status, answer) = self.asks(who, method, path, body).await;
        format!("{status} {}", answer["error"]["code"].as_str().unwrap_or_default())
    }

    /// Asks something in a conversation of Anna's, and waits until all that comes of it is done.
    async fn says(&self, talk: &str, line: &str, text: &str) {
        self.does("anna", "POST", &format!("/api/talks/{talk}/lines"), json!({ "id": line, "text": text })).await;
        self.kit.work.settled().await;
    }

    async fn talk(&self, who: &str, talk: &str) -> Value {
        self.does(who, "GET", &format!("/api/talks/{talk}"), Value::Null).await
    }

    /// What was said in a conversation of Anna's, as `role: text`, with why an answer is not a whole one.
    async fn lines(&self, talk: &str) -> Vec<String> {
        let open = self.talk("anna", talk).await;
        let line = |line: &Value| {
            format!("{}: {}{}", line["role"].as_str().unwrap(), line["text"].as_str().unwrap(), line["ended"].as_str().map(|why| format!(" ({why})")).unwrap_or_default())
        };
        open["lines"].as_array().unwrap().iter().map(line).collect()
    }

    async fn titles(&self, who: &str) -> Vec<String> {
        let all = self.does(who, "GET", "/api/talks", Value::Null).await;
        all["talks"].as_array().unwrap().iter().map(|talk| talk["title"].as_str().unwrap().to_owned()).collect()
    }
}

/// Runs of Anna's agents: `br_board` is one of her assistant in the chat of her board, `br_tile` one in a chat about a tile.
fn runs() -> Routes {
    Routes::new().takes("br_", |Token { secret, .. }| async move {
        let id = &secret["br_".len()..];
        let kind = match id {
            "routine" => RunKind::Routine("water".into()),
            "builder" => RunKind::Builder,
            _ => RunKind::Assistant,
        };
        Ok(Caller::new("anna", By::Run(Run { id: id.into(), kind }), |_| Ok(true)))
    })
}

/// Nothing of what was said is in the log.
impl Drop for Hub {
    fn drop(&mut self) {
        if !std::thread::panicking() {
            let log = self.log.lock().unwrap().join("\n");
            assert!(!log.contains("Hello") && !log.contains("secret") && !log.contains("welcome"), "{log}");
        }
    }
}

/// The events of the page up to the one that has `last` in it, each as its name and what it carries.
async fn hears(page: &mut Response, last: &str) -> Vec<(String, Value)> {
    let mut heard = String::new();
    while !heard.contains(last) || !heard.ends_with("\n\n") {
        let frame = timeout(Duration::from_secs(5), page.body_mut().frame()).await.unwrap_or_else(|_| panic!("no {last} in {heard}")).unwrap().unwrap();
        heard.push_str(std::str::from_utf8(&frame.into_data().unwrap()).unwrap());
    }
    let events = heard.split("\n\n").filter_map(|event| event.strip_prefix("event: ")?.split_once("\ndata: "));
    events.map(|(name, data)| (name.to_owned(), serde_json::from_str(data).unwrap())).collect()
}

#[tokio::test]
async fn an_answer_is_told_as_it_is_written_and_then_kept() {
    let hub = Hub::new().await;
    let mut page = hub.answers("anna", "GET", "/api/talks/events", Value::Null).await;
    hub.does("anna", "POST", "/api/talks/talk0001/lines", json!({ "id": "line0001", "text": " Is anybody\nthere? " })).await;
    let told = hears(&mut page, "\"role\":\"answer\"").await;
    let talks: Vec<_> = told.iter().filter(|(name, _)| name == "talk").map(|(_, data)| data).collect();
    assert_eq!(talks[0], &json!({ "talk": TALK, "line": { "id": "line0001", "role": "person", "text": "Is anybody\nthere?", "at": NOON } }));
    assert_eq!(talks[1], &json!({ "talk": TALK, "writes": { "at": 0, "state": "waits", "text": "" } }));
    // Its pieces make up the answer, each from where the one before ended, in the units of a page.
    let mut text = Vec::new();
    for piece in &talks[2..talks.len() - 1] {
        assert_eq!((&piece["writes"]["at"], &piece["writes"]["state"]), (&json!(text.len()), &json!("writes")));
        text.extend(piece["writes"]["text"].as_str().unwrap().encode_utf16());
    }
    let answer = &talks.last().unwrap()["line"];
    assert!("Hello you 🎈".starts_with(&String::from_utf16(&text).unwrap()) && !text.is_empty());
    assert_eq!((&answer["text"], &answer["ended"]), (&json!("Hello you 🎈"), &Value::Null));
    hub.kit.work.settled().await;
    let open = hub.talk("anna", TALK).await;
    assert_eq!((open["lines"].as_array().unwrap().len(), &open["lines"][1], &open["writes"]), (2, answer, &Value::Null));

    let asked: Value = serde_json::from_slice(&hub.service.asked()[0].body).unwrap();
    let before = asked["messages"][0]["content"].as_str().unwrap();
    assert!(before.contains("Thursday, 24 December 2026") && before.contains("German"), "{before}");
    assert_eq!((&asked["messages"][1], &asked["reasoning_effort"]), (&json!({ "role": "user", "content": "Is anybody\nthere?" }), &json!("none")));
    assert!(asked.get("tools").is_none());
}

#[tokio::test]
async fn the_model_gives_a_conversation_its_title_unless_its_person_did() {
    let hub = Hub::new().await;
    hub.does("anna", "POST", "/api/talks/talk0001/lines", json!({ "id": "line0001", "text": "Is anybody there?" })).await;
    assert_eq!(hub.titles("anna").await, ["Is anybody there?"]);
    hub.kit.work.settled().await;
    assert_eq!(hub.titles("anna").await, ["A warm welcome"]);
    // It was asked with all that it had read before.
    assert_eq!(messages(&hub.service.asked()[1])[1..3], ["user: Is anybody there?", "assistant: Hello you 🎈"]);
    // In the language of its person.
    assert!(messages(&hub.service.asked()[1])[3].starts_with("user: Gib diesem Gespräch einen Titel"));
    hub.clock.move_by(1000);
    hub.does("anna", "POST", "/api/talks/talk0002/lines", json!({ "id": "line0001", "text": "One more" })).await;
    hub.does("anna", "PATCH", "/api/talks/talk0002", json!({ "title": "  Mine \n" })).await;
    hub.kit.work.settled().await;
    // The last one first, and only the first answer gives a title.
    assert_eq!(hub.titles("anna").await, ["Mine", "A warm welcome"]);
    hub.clock.move_by(1000);
    let before = hub.service.asked().len();
    hub.says(TALK, "line0002", "And now?").await;
    assert_eq!((hub.titles("anna").await, hub.service.asked().len()), (vec!["A warm welcome".into(), "Mine".into()], before + 1));
    assert_eq!(messages(hub.service.asked().last().unwrap())[1..], ["user: Is anybody there?", "assistant: Hello you 🎈", "user: And now?"]);
    assert_eq!(hub.refuses("anna", "PATCH", "/api/talks/talk0002", json!({ "title": " " })).await, "400 invalid_body");
    // What says more than a title is none.
    hub.clock.move_by(1000);
    hub.says("talk0003", "line0001", "What do you call this?").await;
    assert_eq!(hub.titles("anna").await[0], "What do you call this?");
}

#[tokio::test]
async fn whoever_waits_hears_how_many_come_before() {
    let hub = Hub::new().await;
    let mut page = hub.answers("anna", "GET", "/api/talks/events", Value::Null).await;
    hub.does("ben", "POST", "/api/talks/talk0001/lines", json!({ "id": "line0001", "text": "Go on for ever." })).await;
    while hub.talk("ben", TALK).await["writes"]["text"] != "Hello" {
        tokio::time::sleep(MOMENT).await;
    }
    hub.does("anna", "POST", "/api/talks/talk0001/lines", json!({ "id": "line0001", "text": "Is anybody there?" })).await;
    hears(&mut page, "\"before\":1").await;
    assert_eq!(hub.talk("anna", TALK).await["writes"], json!({ "state": "waits", "text": "", "before": 1 }));
    // What she asks in another conversation comes after this.
    hub.does("anna", "POST", "/api/talks/talk0002/lines", json!({ "id": "line0001", "text": "And here?" })).await;
    hears(&mut page, "\"before\":1").await;
    hub.does("ben", "POST", "/api/talks/talk0001/stop", Value::Null).await;
    let told = hears(&mut page, "\"role\":\"answer\"").await;
    let of = |talk: &str| told.iter().filter(|(_, data)| data["talk"] == talk).map(|(_, data)| data["writes"].clone()).collect::<Vec<_>>();
    assert_eq!(of(TALK)[0], json!({ "at": 0, "state": "waits", "text": "" }));
    assert_eq!(of("talk0002")[0], json!({ "at": 0, "state": "waits", "text": "", "before": 0 }));
    hub.kit.work.settled().await;
    assert_eq!((hub.lines(TALK).await[1].as_str(), hub.lines("talk0002").await[1].as_str()), ("answer: Hello you 🎈", "answer: Hello you 🎈"));
}

#[tokio::test]
async fn nobody_has_the_conversations_of_another() {
    let hub = Hub::new().await;
    hub.says(TALK, "line0001", "Is anybody there?").await;
    let mut bens = hub.answers("ben", "GET", "/api/talks/events", Value::Null).await;
    assert_eq!(hub.titles("ben").await, Vec::<String>::new());
    for (method, path, body) in [
        ("GET", "/api/talks/talk0001", Value::Null),
        ("PATCH", "/api/talks/talk0001", json!({ "title": "Ben's" })),
        ("DELETE", "/api/talks/talk0001", Value::Null),
        ("POST", "/api/talks/talk0001/again", json!({})),
    ] {
        assert_eq!(hub.refuses("ben", method, path, body).await, "404 unknown_talk", "{method}");
    }
    // One of his that has the same name is another one.
    hub.does("ben", "POST", "/api/talks/talk0001/lines", json!({ "id": "line0001", "text": "Mine" })).await;
    hub.kit.work.settled().await;
    hub.does("ben", "DELETE", "/api/talks/talk0001", Value::Null).await;
    hub.says(TALK, "line0002", "Still there?").await;
    assert_eq!(hub.lines(TALK).await.len(), 4);
    assert_eq!(hub.titles("ben").await, Vec::<String>::new());
    // His page heard of his alone.
    hub.does("ben", "POST", "/api/talks/bens0001/lines", json!({ "id": "line0009", "text": "Bye" })).await;
    let told = hears(&mut bens, "line0009").await;
    assert!(!told.iter().any(|(_, data)| data.to_string().contains("Still there?")), "{told:?}");
    // Anna has her own also while she acts for the choir, and the choir has none.
    assert_eq!(hub.titles("choir").await, ["A warm welcome"]);
    assert_eq!(hub.refuses("nobody", "GET", "/api/talks", Value::Null).await, "401 not_signed_in");
}

#[tokio::test]
async fn an_answer_ends_when_its_person_says_so() {
    let hub = Hub::new().await;
    let mut page = hub.answers("anna", "GET", "/api/talks/events", Value::Null).await;
    hub.does("anna", "POST", "/api/talks/talk0001/lines", json!({ "id": "line0001", "text": "Go on for ever." })).await;
    hears(&mut page, "Hello").await;
    // It is there also for a page that opens only now.
    assert_eq!(hub.talk("anna", TALK).await["writes"], json!({ "state": "writes", "text": "Hello" }));
    assert_eq!(hub.refuses("anna", "POST", "/api/talks/talk0001/lines", json!({ "id": "line0002", "text": "And?" })).await, "409 talk_underway");
    assert_eq!(hub.refuses("anna", "POST", "/api/talks/talk0001/again", json!({})).await, "409 talk_underway");
    // The same question once more is the same one.
    hub.does("anna", "POST", "/api/talks/talk0001/lines", json!({ "id": "line0001", "text": "Go on for ever." })).await;
    hub.does("anna", "POST", "/api/talks/talk0001/stop", Value::Null).await;
    hub.kit.work.settled().await;
    assert_eq!(hub.lines(TALK).await, ["person: Go on for ever.", "answer: Hello (stopped)"]);
    // The next one does not wait for it.
    hub.says(TALK, "line0002", "And?").await;
    assert_eq!(hub.lines(TALK).await[3], "answer: Hello you 🎈");
}

#[tokio::test]
async fn what_goes_wrong_leaves_the_question_there() {
    let hub = Hub::new().await;
    let mut page = hub.answers("anna", "GET", "/api/talks/events", Value::Null).await;
    hub.says("talk0001", "line0001", "Be off.").await;
    let failed = hears(&mut page, "\"failed\"").await.pop().unwrap().1;
    assert_eq!((&failed["failed"]["code"], &failed["failed"]["status"]), (&json!("model_away"), &json!(503)));
    assert_eq!(hub.lines("talk0001").await, ["person: Be off."]);
    // What came of an answer is kept, and there may be another.
    hub.says("talk0002", "line0001", "Break.").await;
    assert_eq!(hub.lines("talk0002").await, ["person: Break.", "answer: Hello (broke_off)"]);
    hub.does("anna", "POST", "/api/talks/talk0002/again", json!({ "thinks": true })).await;
    hub.kit.work.settled().await;
    assert_eq!(hub.lines("talk0002").await.len(), 2);
    let asked: Value = serde_json::from_slice(&hub.service.asked().last().unwrap().body).unwrap();
    assert_eq!((&asked["chat_template_kwargs"], &asked["reasoning_effort"]), (&json!({ "enable_thinking": true }), &Value::Null));
    hub.says("talk0003", "line0001", "Say a lot.").await;
    assert_eq!(hub.lines("talk0003").await[1], "answer: Hello (too_long)");
    hub.says("talk0004", "line0001", "Say nothing.").await;
    assert_eq!(hub.lines("talk0004").await.len(), 1);
    // It is asked again with the next one.
    hub.says("talk0004", "line0002", "Anything?").await;
    assert_eq!(messages(hub.service.asked().last().unwrap())[1..], ["user: Say nothing.\n\nAnything?"]);
}

#[tokio::test]
async fn it_says_that_it_thinks_and_not_what() {
    let hub = Hub::new().await;
    let mut page = hub.answers("anna", "GET", "/api/talks/events", Value::Null).await;
    hub.does("anna", "POST", "/api/talks/talk0001/lines", json!({ "id": "line0001", "text": "Think.", "thinks": true })).await;
    let told = hears(&mut page, "\"role\":\"answer\"").await;
    assert_eq!(told.iter().filter(|(_, data)| data["writes"]["state"] == "thinks").count(), 1);
    assert!(!told.iter().any(|(_, data)| data.to_string().contains("secret")), "{told:?}");
    hub.kit.work.settled().await;
}

#[tokio::test]
async fn a_conversation_goes_with_the_answer_that_is_written() {
    let hub = Hub::new().await;
    let mut page = hub.answers("anna", "GET", "/api/talks/events", Value::Null).await;
    hub.does("anna", "POST", "/api/talks/talk0001/lines", json!({ "id": "line0001", "text": "Go on for ever." })).await;
    hears(&mut page, "Hello").await;
    hub.does("anna", "POST", "/api/talks/talk0002/lines", json!({ "id": "line0001", "text": "Go on for ever." })).await;
    hears(&mut page, "\"state\":\"waits\"").await;
    hub.does("anna", "DELETE", "/api/talks/talk0001", Value::Null).await;
    // The other had to wait for it, and its account is deleted.
    hears(&mut page, "Hello").await;
    hub.kit.tell(&Deleting { account: "anna".into() });
    hub.kit.work.settled().await;
    assert_eq!(hub.refuses("anna", "GET", "/api/talks/talk0001", Value::Null).await, "404 unknown_talk");
    assert_eq!(hub.lines("talk0002").await, ["person: Go on for ever."]);
}

/// It is at a computer at home, which needs an hour for it.
#[tokio::test]
async fn a_model_that_is_still_fetched_is_said_to_be() {
    let hub = Hub::with(Web::start(None, |_| async { Reply::status(500) }).await, &[]).await;
    let models = hub.models.clone();
    let expected = hub.kit.change_all(move |everyone| models.expects(everyone, "anna")).await.unwrap();
    let sends = async |path: &str, token: &str, body: Value| {
        let request = Request::post(path).header(header::HOST, "tilee.example").header(header::AUTHORIZATION, format!("Bearer {token}"));
        let answer = hub.router.clone().call(request.body(Body::from(body.to_string())).unwrap()).await.unwrap();
        assert_eq!(answer.status(), 200, "{path}");
        serde_json::from_slice::<Value>(&to_bytes(answer.into_body(), 10_000).await.unwrap()).unwrap()
    };
    let secret = expected.code.rsplit('/').next().unwrap();
    let token = sends("/api/model/computer", "", json!({ "secret": secret, "name": "PC", "speaks": 1 })).await["token"].as_str().unwrap().to_owned();
    let stands = async |does: Value| {
        sends("/api/model/computer/line", &token, json!({ "does": does, "answers": [], "speaks": 1 })).await;
        let all = hub.does("anna", "GET", "/api/talks", Value::Null).await;
        all["serverAi"].clone()
    };
    let on = json!({ "is": "computer", "name": "PC" });
    assert_eq!(stands(json!({ "is": "fetching", "model": "glimmer-30b", "percent": 3 })).await, json!([{ "model": "glimmer-30b", "on": on, "stands": "comes" }]));
    assert_eq!(stands(json!({ "is": "serving", "model": "glimmer-30b", "context": 32768 })).await, json!([{ "model": "glimmer-30b", "on": on, "stands": "there" }]));
    // Of a model that somebody may not use they hear nothing.
    assert_eq!(hub.does("ben", "GET", "/api/talks", Value::Null).await["serverAi"], json!([]));
}

/// Anna has one of the server's and one of a computer at home, and chooses for each conversation.
#[tokio::test]
async fn a_conversation_goes_on_with_the_model_that_was_chosen_in_it() {
    let hub = Hub::new().await;
    hub.sql(
        "INSERT INTO models (id, has, name, asks, context, for_chosen, added_at) VALUES (7, 'computer', 'small-9b', 'small-9b', 32768, 1, '2026-12-24T08:00:00.000Z');
         INSERT INTO model_computers (model, token, name, connected_at) VALUES (7, 'x', 'PC', '2026-12-24T08:00:00.000Z');
         INSERT INTO model_people (model, account, given_at) VALUES (7, 'anna', '2026-12-24T08:00:00.000Z');"
            .into(),
    )
    .await;
    let model = async || hub.does("anna", "GET", "/api/talks", Value::Null).await["talks"][0]["model"].clone();
    let asks = async |line: &str, how: Value| {
        let mut asks = json!({ "id": line, "text": "Is anybody there?" });
        asks.as_object_mut().unwrap().extend(how.as_object().unwrap().clone());
        hub.does("anna", "POST", "/api/talks/talk0001/lines", asks).await;
        hub.kit.work.settled().await;
    };
    let mut page = hub.answers("anna", "GET", "/api/talks/events", Value::Null).await;
    asks("line0001", json!({ "model": "small-9b" })).await;
    // That computer is off, and no other takes its place by itself.
    let failed = hears(&mut page, "\"failed\"").await.pop().unwrap().1;
    assert_eq!((&failed["failed"]["code"], model().await, hub.service.asked().len()), (&json!("model_computer_off"), json!("small-9b"), 0));
    hub.does("anna", "POST", "/api/talks/talk0001/again", json!({ "model": "org/glimmer:30b" })).await;
    hub.kit.work.settled().await;
    assert_eq!((model().await, hub.lines(TALK).await.len()), (json!("org/glimmer:30b"), 2));
    // It stays with that one without a word.
    asks("line0002", json!({})).await;
    assert_eq!((model().await, hub.lines(TALK).await.len()), (json!("org/glimmer:30b"), 4));
    assert_eq!(hub.refuses("anna", "POST", "/api/talks/talk0001/again", json!({ "model": "other" })).await, "403 model_not_yours");
    assert_eq!(hub.refuses("ben", "POST", "/api/talks/talk0001/lines", json!({ "id": "line0001", "text": "Hi", "model": "small-9b" })).await, "403 model_not_yours");
    // The server has it no longer, and Anna says which one it is then.
    hub.sql("UPDATE models SET name = 'glimmer-40b' WHERE id = 1".into()).await;
    assert_eq!(hub.refuses("anna", "POST", "/api/talks/talk0001/again", json!({})).await, "403 model_not_yours");
}

#[tokio::test]
async fn whoever_may_not_ask_the_model_may_still_read() {
    let hub = Hub::new().await;
    hub.says(TALK, "line0001", "Is anybody there?").await;
    assert_eq!(hub.does("anna", "GET", "/api/talks", Value::Null).await["serverAi"], json!([{ "model": "org/glimmer:30b", "on": { "is": "server" }, "stands": "there" }]));
    let (models, told) = (hub.models.clone(), Arc::<Mutex<Vec<Arc<str>>>>::default());
    let hears = Arc::clone(&told);
    hub.kit.live.watch(move |topic, event| {
        if let (Topic::Talks(person), "talks") = (topic, event.name) {
            hears.lock().unwrap().push(Arc::clone(person));
        }
    });
    hub.kit.change_all(move |everyone| models.keeps_to_chosen(everyone, 1, true)).await.unwrap();
    // Every page of the chat hears that it may be another one's now.
    assert_eq!(*told.lock().unwrap(), ["anna", "ben", "choir"].map(Arc::from));
    let all = hub.does("anna", "GET", "/api/talks", Value::Null).await;
    assert_eq!((&all["serverAi"], all["talks"].as_array().unwrap().len()), (&json!([]), 1));
    assert_eq!(hub.refuses("anna", "POST", "/api/talks/talk0001/lines", json!({ "id": "line0002", "text": "And?" })).await, "403 model_not_yours");
    assert_eq!(hub.refuses("anna", "POST", "/api/talks/talk0001/again", json!({})).await, "403 model_not_yours");
    assert_eq!(hub.lines(TALK).await.len(), 2);
    hub.does("anna", "DELETE", "/api/talks/talk0001", Value::Null).await;
}

#[tokio::test]
async fn the_assistant_of_the_board_finds_what_its_person_talked_about() {
    let hub = Hub::new().await;
    hub.says(TALK, "line0001", "Which paint fits an old door?").await;
    hub.clock.move_by(1000);
    hub.says("talk0002", "line0001", "Where is the key?").await;
    let titles = async |words: &str| {
        let found = hub.does("br_board", "GET", &format!("/api/workspace/talks?words={words}"), Value::Null).await;
        found["talks"].as_array().unwrap().iter().map(|talk| talk["id"].as_str().unwrap().to_owned()).collect::<Vec<_>>()
    };
    assert_eq!((titles("").await, titles("PAINT%20door").await, titles("paint%20key").await), (vec!["talk0002".into(), TALK.into()], vec![TALK.to_owned()], vec![]));
    let found = hub.does("br_board", "GET", "/api/workspace/talks?words=paint", Value::Null).await;
    assert_eq!(found["talks"][0]["places"], json!([{ "role": "person", "at": NOON, "text": "Which paint fits an old door?" }]));
    let whole = hub.does("br_board", "GET", "/api/workspace/talks/talk0001", Value::Null).await;
    assert_eq!((&whole["title"], whole["lines"].as_array().unwrap().len()), (&json!("A warm welcome"), 2));
    // No other run, and it does nothing there.
    assert_eq!(hub.refuses("br_tile", "GET", "/api/workspace/talks", Value::Null).await, "403 board_chat_only");
    for (who, method, path) in [
        ("br_builder", "GET", "/api/workspace/talks"),
        ("br_routine", "GET", "/api/workspace/talks/talk0001"),
        ("br_board", "GET", "/api/talks"),
        ("br_board", "DELETE", "/api/talks/talk0001"),
        ("anna", "GET", "/api/workspace/talks"),
    ] {
        assert_eq!(hub.asks(who, method, path, Value::Null).await.0, 403, "{who} {method} {path}");
    }
}

#[tokio::test]
async fn nobody_asks_without_measure() {
    let hub = Hub::new().await;
    let long = "x".repeat(32_001);
    for (body, status) in [(json!({ "id": "line0001", "text": " " }), 400), (json!({ "id": "x", "text": "Hi" }), 400), (json!({ "id": "line0001", "text": long }), 400)] {
        assert_eq!(hub.asks("anna", "POST", "/api/talks/talk0001/lines", body).await.0, status);
    }
    assert_eq!(hub.refuses("anna", "GET", "/api/talks/a.b", Value::Null).await, "404 unknown_talk");
    for n in 10..30 {
        hub.does("anna", "POST", &format!("/api/talks/talk00{n}/lines"), json!({ "id": "line0001", "text": "Be off." })).await;
    }
    assert_eq!(hub.refuses("anna", "POST", "/api/talks/talk0030/lines", json!({ "id": "line0001", "text": "Be off." })).await, "429 too_many_requests");
    hub.kit.work.settled().await;
}

#[tokio::test]
async fn they_move_with_their_account() {
    let hub = Hub::new().await;
    hub.says(TALK, "line0001", "Go on.").await;
    hub.says("talk0002", "line0001", "Break.").await;
    let archive = tilee_talk::archive();
    let file = archive.take(&hub.kit, "anna", With::default()).await.unwrap().write().unwrap();
    let put = async |file: serde_json::Map<String, Value>, since: Option<&str>| {
        let how = How::new(&hub.kit, "anna".into(), true, With::default(), since.map(|since| since.parse().unwrap()));
        archive.read(file).unwrap().put(&hub.kit, how).await.unwrap();
    };
    let before = hub.lines("talk0002").await;
    hub.clock.move_by(60_000);
    hub.does("anna", "DELETE", "/api/talks/talk0002", Value::Null).await;
    hub.says("talk0003", "line0001", "Newer.").await;
    // One that went on since then stays.
    put(file.clone(), Some("2026-12-24T12:00:30.000Z")).await;
    assert_eq!((hub.lines("talk0002").await, hub.titles("anna").await.len()), (before, 3));
    put(file, None).await;
    assert_eq!(hub.titles("anna").await.len(), 2);
    // An older hub had none, and says nothing of them.
    put(serde_json::Map::new(), None).await;
    assert_eq!(hub.titles("anna").await.len(), 2);
    let strange = json!({ "talks": [{ "id": "../../x", "title": "T", "lines": [] }] });
    assert!(archive.read(strange.as_object().unwrap().clone()).is_err());
}

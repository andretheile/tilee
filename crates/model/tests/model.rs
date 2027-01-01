//! The model of the operator's own program, as the agents of several accounts ask it.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode, header};
use futures_util::StreamExt as _;
use futures_util::future::join_all;
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{By, Caller, Clock, Kit, Log, Refusal, Run, RunKind, Tuning};
use tilee_model::{Conversation, Models, OfferChanged, Piece, RunWaits, Speaker};
use tilee_net::{Net, Parts};
use tilee_stand_ins::{Asked, Reply, Web};
use tokio::time::sleep;
use tower_service::Service as _;

const HELLO: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"Hello\"}}]}\n\n";
const DONE: &str = "data: [DONE]\n\n";
/// After so long without a word there is a comment.
const BEAT: Duration = Duration::from_millis(60);
const MOMENT: Duration = Duration::from_millis(5);

struct Hub {
    kit: Arc<Kit>,
    models: Models,
    router: Router,
    log: Arc<Mutex<Vec<String>>>,
    data: TempDir,
}

fn read(data: &TempDir, more: &[(&str, &str)], log: &Arc<Mutex<Vec<String>>>) -> Result<(Arc<Kit>, Models), Wrong> {
    let env: Env = [("MODE", "server"), ("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", "https://tilee.example")].into_iter().chain(more.iter().copied()).collect();
    let lines = Arc::clone(log);
    let tuning = Tuning::trial([].into(), [("model".to_owned(), BEAT)].into(), [].into());
    let kit = Kit::open(&env, tuning, Clock::new(), Log::new(Box::new(move |line| lines.lock().unwrap().push(line)))).unwrap();
    let models = Models::read(&kit, &env, &Net::new(Parts::default()).unwrap())?;
    Ok((kit, models))
}

impl Hub {
    /// A hub with the accounts anna, ben and carl. The key of a run is made of its account's name, and of its own behind a dot.
    async fn new(service: &Web, more: &[(&str, &str)]) -> Self {
        let (data, log) = (tempfile::tempdir().unwrap(), Arc::default());
        let at = format!("http://{}", service.address);
        let (kit, models) = read(&data, &[&[("MODEL_URL", &at[..]), ("MODEL_NAME", "org/glimmer:30b")], more].concat(), &log).unwrap();
        let made = kit.change_all(|everyone| {
            for name in ["anna", "ben", "carl"] {
                everyone.db().execute("INSERT INTO users (id, handle, name, password, created_at, kind) VALUES (?1, ?1, ?1, '', '2026-01-01T00:00:00.000Z', 'person')", [name])?;
            }
            Ok(())
        });
        made.await.unwrap();
        let routes = models.routes(|key| async move {
            match key.trim_start_matches("bm_") {
                "over" => Err(Refusal::unknown("invalid_key", "its run has ended")),
                key => {
                    let (account, run) = key.split_once('.').unwrap_or((key, "r"));
                    Ok((Caller::new(account, By::Run(Run { id: run.into(), kind: RunKind::Assistant }), |_| Ok(true)), None))
                }
            }
        });
        Self { router: routes.serve(&kit), kit, models, log, data }
    }

    async fn sends(&self, key: &str, body: impl Into<Body>) -> axum::response::Response {
        let request = Request::post("/api/model/v1/chat/completions").header(header::HOST, "tilee.example").header(header::AUTHORIZATION, format!("Bearer {key}"));
        self.router.clone().call(request.body(body.into()).unwrap()).await.unwrap()
    }

    async fn asks(&self, key: &str) -> (u16, String) {
        let answer = self.sends(key, hello().to_string()).await;
        (answer.status().as_u16(), String::from_utf8(to_bytes(answer.into_body(), 1 << 20).await.unwrap().into()).unwrap())
    }

    /// The names of those that this account may use.
    async fn offers(&self, account: &'static str) -> Vec<String> {
        let models = self.models.clone();
        self.kit.look_at_all(move |everyone| Ok(models.offers(everyone, account)?.iter().map(|offer| offer.model.to_string()).collect())).await.unwrap()
    }

    async fn is_refused(&self, key: &str) -> (u16, String) {
        let (status, body) = self.asks(key).await;
        (status, serde_json::from_str::<Value>(&body).unwrap()["error"]["code"].as_str().unwrap().to_owned())
    }
}

fn hello() -> Value {
    json!({ "model": "x", "messages": [{ "role": "user", "content": "What is on my secret list?" }], "stream": true })
}

/// A program with a model that answers each time what `says` gives.
async fn service(says: impl Fn(&Asked) -> Reply + Send + Sync + 'static) -> Web {
    Web::start(None, move |asked| std::future::ready(says(&asked))).await
}

#[tokio::test]
async fn an_answer_comes_piece_by_piece() {
    let service = service(|_| Reply::Slowly(vec![(MOMENT, HELLO), (MOMENT, "data: [DO"), (BEAT * 2, "NE]\n\n")])).await;
    let hub = Hub::new(&service, &[]).await;
    let answer = hub.sends("bm_anna", hello().to_string()).await;
    assert_eq!((answer.status(), answer.headers()[header::CONTENT_TYPE].to_str().unwrap()), (StatusCode::OK, "text/event-stream; charset=utf-8"));
    let pieces: Vec<_> = answer.into_body().into_data_stream().map(|piece| String::from_utf8(piece.unwrap().into()).unwrap()).collect().await;
    // No comment comes into the middle of a line.
    assert_eq!(pieces, [HELLO, "data: [DO", "NE]\n\n"]);
    let asked = &service.asked()[0];
    let body: Value = serde_json::from_slice(&asked.body).unwrap();
    assert_eq!((&asked.path[..], asked.header("authorization"), &body["model"], &body["max_tokens"]), ("/v1/chat/completions", None, &json!("org/glimmer:30b"), &json!(16_384)));
    assert!(!hub.log.lock().unwrap().join("\n").contains("secret list"));
}

#[tokio::test]
async fn whoever_waits_hears_that_the_hub_is_there() {
    let service = service(|_| Reply::Slowly(vec![(BEAT * 5 / 2, HELLO), (BEAT * 3 / 2, DONE)])).await;
    let hub = Hub::new(&service, &[]).await;
    let (status, body) = hub.asks("bm_anna").await;
    let (before, after) = body.split_once(HELLO).unwrap();
    assert_eq!((status, after), (200, &format!(": waits\n{DONE}")[..]), "{body}");
    assert!(before.contains(": waits\n") && before.replace(": waits\n", "").is_empty(), "{body}");
}

#[tokio::test]
async fn an_account_has_one_answer_at_a_time_and_keeps_nobody_waiting() {
    let service = service(|_| Reply::Slowly(vec![(BEAT, HELLO), (MOMENT, DONE)])).await;
    let hub = Hub::new(&service, &[("MODEL_AT_ONCE", "2")]).await;
    // Anna asks three times before Ben does.
    let (began, asks) = (Instant::now(), |key: &'static str, after: u32| {
        let hub = &hub;
        async move {
            sleep(MOMENT * after).await;
            let (status, body) = hub.asks(key).await;
            assert!(status == 200 && body.contains(HELLO), "{body}");
            (key, Instant::now())
        }
    });
    let mut ended = join_all([asks("bm_anna", 0), asks("bm_anna", 1), asks("bm_anna", 2), asks("bm_ben", 3)]).await;
    ended.sort_by_key(|(_, at)| *at);
    assert_eq!(ended.iter().position(|(key, _)| *key == "bm_ben"), Some(1), "{ended:?}");
    assert!(began.elapsed() >= BEAT * 3);
}

#[tokio::test]
async fn a_short_question_of_a_person_goes_beside_what_an_agent_asks() {
    let service = service(|asked| {
        let is_agent = String::from_utf8_lossy(&asked.body).contains("secret list");
        Reply::Slowly(if is_agent { vec![(MOMENT, HELLO), (Duration::from_secs(60), DONE)] } else { vec![(MOMENT, HELLO), (MOMENT, DONE)] })
    })
    .await;
    for (beside, goes) in [("0", false), ("1", true)] {
        let hub = Hub::new(&service, &[("MODEL_BESIDE", beside)]).await;
        let mut agent = hub.sends("bm_anna", hello().to_string()).await.into_body().into_data_stream();
        assert_eq!(agent.next().await.unwrap().unwrap(), HELLO);
        let asks = async |text: String| {
            let conversation = Conversation { before: "Be kind.".into(), lines: vec![(Speaker::Person, text)], thinks: false, most: None };
            // The turn goes with it.
            hub.models.speaks(&"ben".into(), None, &conversation).await.unwrap().piece().await.unwrap().unwrap()
        };
        assert_eq!(asks("Hello?".into()).await, if goes { Piece::Says("Hello".into()) } else { Piece::Waits(1) });
        // A long one needs the room that the agent has.
        assert_eq!(asks("x".repeat(60_000)).await, Piece::Waits(1));
    }
}

#[tokio::test]
async fn a_run_that_waits_is_said_to_until_its_turn_comes() {
    let service = service(|_| Reply::Slowly(vec![(MOMENT * 4, HELLO), (MOMENT, DONE)])).await;
    let hub = Hub::new(&service, &[]).await;
    let told = Arc::<Mutex<Vec<_>>>::default();
    let keeps = Arc::clone(&told);
    hub.kit.on(move |RunWaits { account, run, before }: &RunWaits| keeps.lock().unwrap().push((format!("{account}.{run}"), *before)));
    let asks = async |key: &str, after: u32| {
        sleep(MOMENT * after).await;
        assert_eq!(hub.asks(key).await.0, 200);
    };
    tokio::join!(asks("bm_anna.1", 0), asks("bm_ben.1", 1), asks("bm_ben.2", 2));
    let of = |run: &str| told.lock().unwrap().iter().filter(|(told, _)| told == run).map(|(_, before)| *before).collect::<Vec<_>>();
    // The first went at once. Ben waits for her, and then for himself.
    assert_eq!([of("anna.1"), of("ben.1"), of("ben.2")], [vec![], vec![Some(1), None], vec![Some(1), Some(0), None]]);
}

#[tokio::test]
async fn whoever_leaves_gives_up_the_turn() {
    let service = service(|asked| {
        let is_long = String::from_utf8_lossy(&asked.body).contains("long");
        Reply::Slowly(if is_long { vec![(MOMENT, HELLO), (Duration::from_secs(60), DONE)] } else { vec![(MOMENT, DONE)] })
    })
    .await;
    let hub = Hub::new(&service, &[]).await;
    let mut long = hello();
    long["messages"][0]["content"] = json!("a long one");
    let mut goes = hub.sends("bm_anna", long.to_string()).await.into_body().into_data_stream();
    assert_eq!(goes.next().await.unwrap().unwrap(), HELLO);
    // This one waits, and then its agent is ended too.
    let waits = hub.sends("bm_ben", hello().to_string()).await;
    drop(waits);
    drop(goes);
    assert_eq!(hub.asks("bm_carl").await, (200, DONE.to_owned()));
    assert_eq!(service.asked().len(), 2);
}

#[tokio::test]
async fn an_account_has_only_so_many_requests_there() {
    let service = service(|_| Reply::Silence).await;
    let hub = Hub::new(&service, &[]).await;
    let mut there = join_all([(); 6].map(|()| hub.sends("bm_anna", hello().to_string()))).await;
    assert_eq!(hub.is_refused("bm_anna").await, (429, "too_many_at_once".into()));
    drop(there.pop());
    assert_eq!(hub.sends("bm_anna", hello().to_string()).await.status(), 200);
}

#[tokio::test]
async fn who_may_use_it_is_decided_for_the_server() {
    let service = service(|_| Reply::Slowly(vec![(MOMENT, DONE)])).await;
    let hub = Hub::new(&service, &[]).await;
    assert_eq!(hub.asks("bm_anna").await.0, 200);
    let gives = async |on: bool| {
        let models = hub.models.clone();
        hub.kit.change_all(move |everyone| models.gives(everyone, 1, "ben", on)).await.unwrap();
    };
    let (told, models) = (Arc::<Mutex<Vec<Vec<Arc<str>>>>>::default(), hub.models.clone());
    let hears = Arc::clone(&told);
    hub.kit.on(move |changed: &OfferChanged| hears.lock().unwrap().push(changed.accounts.clone()));
    hub.kit.change_all(move |everyone| models.keeps_to_chosen(everyone, 1, true)).await.unwrap();
    gives(true).await;
    assert_eq!((hub.is_refused("bm_anna").await, hub.asks("bm_ben").await.0), ((403, "model_not_yours".into()), 200));
    assert_eq!((hub.offers("anna").await, hub.offers("ben").await), (vec![], vec!["org/glimmer:30b".to_owned()]));
    // It is set up elsewhere, and so is no administrator's to take away.
    let removes = hub.models.clone();
    assert_eq!(hub.kit.change_all(move |everyone| removes.removes(everyone, 1)).await.unwrap_err().code(), "model_set_up");
    gives(false).await;
    assert_eq!(hub.is_refused("bm_ben").await.0, 403);
    // It is as it was, of which nobody hears.
    gives(false).await;
    let all = ["anna", "ben", "carl"].map(Arc::from).to_vec();
    assert_eq!(*told.lock().unwrap(), [all, vec!["ben".into()], vec!["ben".into()]]);
    // A run that has ended, a run's token, and nobody.
    for (key, code) in [("bm_over", "invalid_key"), ("br_anna", "token_not_allowed"), ("sk-1", "invalid_key"), ("", "invalid_key")] {
        assert_eq!(hub.is_refused(key).await.1, code, "{key}");
    }
    assert_eq!(service.asked().len(), 2);
}

#[tokio::test]
async fn what_goes_wrong_at_once_has_a_status() {
    let service = service(|asked| {
        let error = |status, message: &str| match Reply::ok(json!({ "error": { "message": message } }).to_string()) {
            Reply::Answer { body, headers, .. } => Reply::Answer { status, headers, body },
            other => other,
        };
        match asked.header("authorization") {
            Some("Bearer long") => error(400, "request (50000 tokens) exceeds the available context size (65536 tokens)"),
            Some("Bearer loads") => error(503, "Loading model"),
            Some("Bearer wrong") => error(401, "Invalid API Key"),
            Some("Bearer whole") => Reply::ok("{}"),
            _ => Reply::Raw(Vec::new()),
        }
    })
    .await;
    for (key, status, code, log) in [
        ("long", 400, "model_refused", "status_400"),
        ("loads", 503, "model_away", "status_503"),
        ("wrong", 409, "model_misconfigured", "status_401"),
        ("whole", 409, "model_misconfigured", "no_stream"),
        ("gone", 503, "model_away", "connect"),
    ] {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("key");
        std::fs::write(&file, format!("{key}\n")).unwrap();
        let hub = Hub::new(&service, &[("MODEL_KEY_FILE", file.to_str().unwrap())]).await;
        let (is, body) = hub.asks("bm_anna").await;
        let error = &serde_json::from_str::<Value>(&body).unwrap()["error"];
        assert_eq!((is, &error["code"]), (status, &json!(code)));
        // An agent shortens the conversation when it hears this.
        assert_eq!(error["message"].as_str().unwrap().contains("exceeds the available context size"), key == "long");
        assert!(hub.log.lock().unwrap().join("\n").contains(log), "{key}");
    }
}

#[tokio::test]
async fn what_goes_wrong_later_is_the_last_event() {
    let cut = format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: 1000\r\n\r\n{HELLO}data: {{");
    let service = service(move |_| Reply::Raw(cut.clone().into())).await;
    let hub = Hub::new(&service, &[]).await;
    let (status, body) = hub.asks("bm_anna").await;
    let last = body.trim_end().rsplit_once("data: ").unwrap().1;
    let error = json!({ "code": "model_broke_off", "message": "the server's AI broke off in the middle of its answer", "type": "invalid_request_error" });
    assert_eq!((status, serde_json::from_str::<Value>(last).unwrap()), (200, json!({ "error": error })), "{body}");
}

#[tokio::test]
async fn it_is_set_up_in_full_or_not_at_all() {
    let (data, log) = (tempfile::tempdir().unwrap(), Arc::default());
    let (kit, _) = read(&data, &[("MODEL_NAME", "x")], &log).unwrap();
    assert!(!kit.offered().contains("serverAi"));
    let url = ("MODEL_URL", "http://board-model:8080");
    for (more, wrong) in [
        (&[url][..], "MODEL_URL is set without MODEL_NAME"),
        (&[("MODEL_URL", "http://board-model:8080/v1"), ("MODEL_NAME", "x")], "MODEL_URL must be an http address without a path"),
        (&[url, ("MODEL_NAME", "/models/x.gguf")], "MODEL_NAME must be a name"),
        (&[url, ("MODEL_NAME", "x"), ("MODEL_CONTEXT", "16384")], "MODEL_CONTEXT must be"),
        (&[url, ("MODEL_NAME", "x"), ("MODEL_AT_ONCE", "0")], "MODEL_AT_ONCE must be"),
        (&[url, ("MODEL_NAME", "x"), ("MODEL_KEY_FILE", "/nowhere")], "MODEL_KEY_FILE /nowhere cannot be read"),
    ] {
        let Err(Wrong(why)) = read(&data, more, &log) else { panic!("{wrong}") };
        assert!(why.starts_with(wrong), "{why}");
    }
    let service = service(|_| Reply::Silence).await;
    let hub = Hub::new(&service, &[("MODEL_CONTEXT", "131072")]).await;
    let key = format!("bm_{}", "x".repeat(43));
    let models = hub.models.clone();
    let offer = hub.kit.look_at_all(move |everyone| models.offered(everyone, "anna", None)).await.unwrap();
    let model = json!(offer.with(key.clone().try_into().unwrap()));
    assert_eq!(model, json!({ "name": "org/glimmer:30b", "context": 131_072, "answer": 16_384, "key": key }));
    drop(hub.data);
}

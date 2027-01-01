//! The program's connection and the hub's, together: an agent asks the hub, a stand-in for the engine answers here.
#![cfg(target_os = "linux")]

use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::http::StatusCode;
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_ai::engine::Asker;
use tilee_ai::hub::{Hub, NotDone, Over, Tells};
use tilee_kit::settings::Env;
use tilee_kit::{By, Caller, Clock, Everyone, Kit, Log, Run, RunKind, Tuning};
use tilee_model::{Conversation, Models, Piece, ShownOn, Speaker};
use tilee_net::{Answer, Ask, Net, Parts, Url, header};
use tilee_rules::agents::ServedName;
use tilee_rules::computer::{Code, ComputerToken, Does};
use tilee_stand_ins::{Asked, Reply, Web};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, watch};
use tokio::task::JoinSet;
use tokio::time::{sleep, timeout};

const WORD: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"Hello\"}}]}\n\n";
const DONE: &str = "data: [DONE]\n\n";
const SOON: Duration = Duration::from_secs(20);

/// A hub that anna runs, at an address of this machine.
struct World {
    kit: Arc<Kit>,
    models: Models,
    /// What this computer shows, once it was connected.
    token: Mutex<Option<ComputerToken>>,
    origin: String,
    net: Net,
    _data: TempDir,
    _serves: JoinSet<()>,
}

/// The program, as far as it is connected.
struct Program {
    does: watch::Sender<Does>,
    _asker: watch::Sender<Option<Asker>>,
    tells: mpsc::UnboundedReceiver<Tells>,
    holds: JoinSet<Over>,
}

fn model() -> ServedName {
    ServedName::try_from("Qwen3.5-4B").unwrap()
}

fn serving() -> Does {
    Does::Serving { model: model(), context: 65_536, beside: 1 }
}

impl World {
    async fn new() -> Self {
        let data = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let env: Env = [("MODE", "server"), ("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", &origin)].into_iter().collect();
        let waits = [("computerLine", 400), ("computerAway", 300), ("computerLooks", 20), ("model", 200)].map(|(name, wait)| (name.to_owned(), Duration::from_millis(wait)));
        let kit = Kit::open(&env, Tuning::trial([].into(), waits.into(), [].into()), Clock::new(), Log::new(Box::new(|_| ()))).unwrap();
        let net = Net::new(Parts::default()).unwrap();
        let models = Models::read(&kit, &env, &net).unwrap();
        let made = kit.change_all(|everyone| {
            everyone
                .db()
                .execute("INSERT INTO users (id, handle, name, password, created_at, kind) VALUES ('anna', 'anna', 'anna', '', '2026-01-01T00:00:00.000Z', 'person')", [])?;
            Ok(())
        });
        made.await.unwrap();
        let routes =
            models.routes(|key| async move { Ok((Caller::new(key.trim_start_matches("bm_"), By::Run(Run { id: "r".into(), kind: RunKind::Assistant }), |_| Ok(true)), None)) });
        let (router, mut serves) = (routes.serve(&kit), JoinSet::new());
        serves.spawn(async move { axum::serve(listener, router).await.unwrap() });
        Self { kit, models, token: Mutex::default(), origin, net, _data: data, _serves: serves }
    }

    async fn code(&self) -> Code {
        let models = self.models.clone();
        self.kit.change_all(move |everyone| models.expects(everyone, "anna")).await.unwrap().code.parse().unwrap()
    }

    /// Whether the computers are there, and what they do.
    async fn computers(&self) -> Vec<(bool, Option<Does>)> {
        let models = self.models.clone();
        let all = self.kit.look_at_all(move |everyone| models.shown(everyone)).await.unwrap().models.into_iter();
        all.filter_map(|shown| if let ShownOn::Computer { there, does, .. } = shown.on { Some((there, does)) } else { None }).collect()
    }

    async fn connects(&self, engine: &Web, does: Does) -> Program {
        let was = self.token.lock().unwrap().clone();
        let token = Hub::connect(&self.net, &self.code().await, "PC", was).await.unwrap();
        *self.token.lock().unwrap() = Some(token.clone());
        let hub = Hub::new(&self.net, &self.origin, token).unwrap();
        let at: Url = format!("http://{}/", engine.address).parse().unwrap();
        let (asker, of_asker) = watch::channel(Some(Asker::new(&self.net, at, Some("key".into()))));
        let (does, of_does) = watch::channel(does);
        let (tell, tells) = mpsc::unbounded_channel();
        let mut holds = JoinSet::new();
        holds.spawn(async move { hub.hold(of_does, of_asker, move |tells| _ = tell.send(tells)).await });
        Program { does, _asker: asker, tells, holds }
    }

    async fn is(&self, does: &Does) {
        let becomes = async {
            while self.computers().await != [(true, Some(does.clone()))] {
                sleep(Duration::from_millis(5)).await;
            }
        };
        timeout(SOON, becomes).await.unwrap_or_else(|_| panic!("it never does {does:?}"));
    }

    async fn asks(&self) -> Answer {
        let url = format!("{}/api/model/v1/chat/completions", self.origin).parse().unwrap();
        let mut ask = Ask::post(url, "application/json", json!({ "messages": [{ "role": "user", "content": "Hi" }], "stream": true }).to_string());
        ask.headers.insert(header::AUTHORIZATION, "Bearer bm_anna".parse().unwrap());
        self.net.ask_configured(ask, SOON).await.unwrap()
    }

    async fn hears(&self) -> (StatusCode, String) {
        let answer = self.asks().await;
        (answer.status, String::from_utf8(answer.bytes(1 << 20).await.unwrap().into()).unwrap().replace(": waits\n", ""))
    }
}

async fn engine(says: impl Fn(&Asked) -> Reply + Send + Sync + 'static) -> Web {
    Web::start(None, move |asked| std::future::ready(says(&asked))).await
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_is_answered_by_the_computer_at_home() {
    let moment = Duration::from_millis(40);
    let engine = engine(move |_| Reply::Slowly(vec![(moment, WORD), (moment * 4, WORD), (moment, DONE)])).await;
    let world = World::new().await;
    let mut program = world.connects(&engine, Does::Fetching { model: model(), percent: 7 }).await;
    assert_eq!(program.tells.recv().await, Some(Tells::Connected));
    world.is(&Does::Fetching { model: model(), percent: 7 }).await;
    assert_eq!(world.hears().await.0, StatusCode::SERVICE_UNAVAILABLE);
    // It says at once that it has the model now, and does not wait for the end of its line.
    program.does.send_replace(serving());
    world.is(&serving()).await;
    for _ in 0..3 {
        assert_eq!(world.hears().await, (StatusCode::OK, format!("{WORD}{WORD}{DONE}")));
    }
    let asked = &engine.asked()[0];
    assert_eq!((&asked.path[..], asked.header("authorization")), ("/v1/chat/completions", Some("Bearer key")));
    assert_eq!(serde_json::from_slice::<Value>(&asked.body).unwrap()["model"], json!("Qwen3.5-4B"));
    // What the engine refuses goes back as it says it, also when the same computer came with another code.
    drop(program);
    let refuses = json!({ "error": { "code": 400, "message": "the request exceeds the available context size" } }).to_string();
    let engine = self::engine(move |_| Reply::Answer { status: 400, headers: Vec::new(), body: refuses.clone().into() }).await;
    let _program = world.connects(&engine, serving()).await;
    world.is(&serving()).await;
    let (status, said) = world.hears().await;
    assert!(status == StatusCode::BAD_REQUEST && said.contains("available context size"), "{said}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_short_question_is_answered_beside_a_long_answer() {
    let moment = Duration::from_millis(10);
    let engine = engine(move |asked| {
        let is_agent = String::from_utf8_lossy(&asked.body).contains("\"Hi\"");
        Reply::Slowly(vec![(moment, WORD), (if is_agent { Duration::from_secs(3600) } else { moment }, DONE)])
    })
    .await;
    let world = World::new().await;
    let _program = world.connects(&engine, serving()).await;
    world.is(&serving()).await;
    let mut agent = world.asks().await;
    while !agent.piece().await.unwrap().is_some_and(|piece| piece.starts_with(b"data")) {}
    // Also where both are of the same account.
    let conversation = Conversation { before: "Be kind.".into(), lines: vec![(Speaker::Person, "Is anybody there?".into())], thinks: false, most: None };
    let mut spoken = world.models.speaks(&"anna".into(), None, &conversation).await.unwrap();
    assert_eq!(timeout(SOON, spoken.piece()).await.unwrap().unwrap(), Some(Piece::Says("Hello".into())));
}

#[tokio::test(flavor = "multi_thread")]
async fn it_hears_that_it_is_connected_while_it_fetches() {
    let engine = engine(|_| Reply::Slowly(Vec::new())).await;
    let world = World::new().await;
    let mut program = world.connects(&engine, Does::Fetching { model: model(), percent: 0 }).await;
    // It says something new before a line would have ended.
    let does = program.does.clone();
    let fetches = async {
        for percent in 1..=100 {
            sleep(Duration::from_millis(100)).await;
            does.send_replace(Does::Fetching { model: model(), percent });
        }
    };
    tokio::select! {
        told = program.tells.recv() => assert_eq!(told, Some(Tells::Connected)),
        () = fetches => panic!("it was not told"),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_model_stops_when_nobody_waits_for_it() {
    let engine = engine(|_| Reply::Slowly(vec![(Duration::from_millis(10), WORD), (Duration::from_secs(3600), DONE)])).await;
    let world = World::new().await;
    let _program = world.connects(&engine, serving()).await;
    world.is(&serving()).await;
    let mut answer = world.asks().await;
    while !answer.piece().await.unwrap().is_some_and(|piece| piece.starts_with(b"data")) {}
    drop(answer);
    // The account has its turn again as soon as the first answer is given up.
    let mut next = world.asks().await;
    let first = timeout(SOON, async { while !next.piece().await.unwrap().is_some_and(|piece| piece.starts_with(b"data")) {} });
    first.await.expect("the first answer holds up the next one");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_engine_that_breaks_off_is_said_to() {
    let cut = format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: 1000\r\n\r\n{WORD}");
    let engine = engine(move |_| Reply::Raw(cut.clone().into())).await;
    let world = World::new().await;
    let _program = world.connects(&engine, serving()).await;
    world.is(&serving()).await;
    let (status, said) = world.hears().await;
    assert!(status == StatusCode::OK && said.starts_with(WORD) && said.contains("model_broke_off"), "{said}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_computer_hears_that_it_was_disconnected() {
    let engine = engine(|_| Reply::Silence).await;
    let world = World::new().await;
    let mut program = world.connects(&engine, serving()).await;
    world.is(&serving()).await;
    let models = world.models.clone();
    let leaves = move |everyone: &Everyone<'_>| models.removes(everyone, models.shown(everyone)?.models[0].id);
    world.kit.change_all(leaves).await.unwrap();
    assert_eq!(timeout(SOON, program.holds.join_next()).await.unwrap().unwrap().unwrap(), Over::Disconnected);

    let code = world.code().await;
    Hub::connect(&world.net, &code, "PC", None).await.unwrap();
    let Err(NotDone::Refused { status, code, .. }) = Hub::connect(&world.net, &code, "PC", None).await else { panic!("a code is used once") };
    assert_eq!((status, &code[..]), (StatusCode::FORBIDDEN, "invalid_code"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_computer_says_that_it_leaves() {
    let world = World::new().await;
    let token = Hub::connect(&world.net, &world.code().await, "PC", None).await.unwrap();
    let hub = Hub::new(&world.net, &world.origin, token).unwrap();
    assert_eq!(world.computers().await, [(false, None)]);
    hub.leaves().await.unwrap();
    assert_eq!(world.computers().await, []);
    assert!(matches!(hub.leaves().await, Err(NotDone::Refused { code, .. }) if code == "invalid_token"));
}

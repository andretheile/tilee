//! Hubs for the tests from outside: `tilee-trial <socket>`.
//!
//! It is the hub itself (`crates/hub`), many of them in one program, with what a real one has not: a clock that is set, rounds
//! that are made when they are asked for, shorter waits and smaller limits, and addresses in the network that stand for
//! others. `e2e/api/support/trial.ts` declares what it answers on its socket. No image has it.
//!
//! It ends when its standard input does. Without a socket it answers the questions there, one in each line (`question.rs`).

mod people;
mod question;

use std::collections::HashMap;
use std::io::{self, Read};
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use tilee_hub::{Hub, Parts, admin};
use tilee_kit::live::Event;
use tilee_kit::settings::Env;
use tilee_kit::{Clock, Console, Log, Refusal, Time, Tuning};
use tilee_net::Lookup;
use tokio::net::UnixListener;

/// Something the test is told, with the status that says of what kind it is.
struct Refused(StatusCode, String);

impl Refused {
    fn wrong(what: impl Into<String>) -> Self {
        Self(StatusCode::BAD_REQUEST, what.into())
    }
}

impl From<Refusal> for Refused {
    fn from(refusal: Refusal) -> Self {
        Self::wrong(refusal.to_string())
    }
}

impl IntoResponse for Refused {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

/// The rounds that only a server with machines for workspaces makes. On any other there is nothing to do in them.
const OF_MACHINES: [&str; 2] = ["provisioning", "sleep"];

/// The rounds that go by themselves in a trial too, as no test can ask for them: Telegram's, which answers when it likes. A
/// test says for all of them how often, as for one that is called `telegram`.
const TELEGRAMS: [&str; 4] = ["telegram", "telegram-files", "telegram-inbox", "telegram-topics"];

/// The round that looks for what changed in the folder of a hub without accounts. There a test only writes the files.
const FOLDER: (&str, Duration) = ("folder", Duration::from_millis(100));

type Told = Result<Json<Value>, Refused>;

/// The hubs here, all by one clock.
#[derive(Default)]
struct Trial {
    clock: Clock,
    hubs: Mutex<HashMap<u64, Running>>,
    made: AtomicU64,
}

struct Running {
    hub: Arc<Hub>,
    log: Lines,
}

/// The lines of a log that nobody asked for yet.
#[derive(Clone, Default)]
struct Lines(Arc<Mutex<Vec<String>>>);

impl Lines {
    fn add(&self, line: String) {
        self.all().push(line);
    }

    fn take(&self) -> Vec<String> {
        std::mem::take(&mut self.all())
    }

    fn all(&self) -> MutexGuard<'_, Vec<String>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Trial {
    fn hubs(&self) -> MutexGuard<'_, HashMap<u64, Running>> {
        self.hubs.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn hub(&self, id: u64) -> Result<(Arc<Hub>, Lines), Refused> {
        let hubs = self.hubs();
        let running = hubs.get(&id).ok_or_else(|| Refused(StatusCode::NOT_FOUND, format!("there is no hub {id}")))?;
        Ok((Arc::clone(&running.hub), running.log.clone()))
    }
}

#[derive(Deserialize)]
struct NewHub {
    env: HashMap<String, String>,
    settings: Settings,
}

/// Times in milliseconds.
#[derive(Deserialize)]
#[serde(default, deny_unknown_fields)]
#[derive(Default)]
struct Settings {
    every: HashMap<String, f64>,
    waits: HashMap<String, f64>,
    most: HashMap<String, u64>,
    reach: Option<Reach>,
}

#[derive(Default, Deserialize)]
struct Reach {
    names: HashMap<String, Vec<IpAddr>>,
    stands: HashMap<SocketAddr, SocketAddr>,
    authority: String,
}

impl Settings {
    fn into_parts(self, clock: Clock, log: &Lines) -> Parts {
        let times = |times: HashMap<String, f64>| times.into_iter().map(|(name, ms)| (name, Duration::from_secs_f64(ms / 1000.0))).collect::<HashMap<_, _>>();
        let Reach { names, stands, authority } = self.reach.unwrap_or_default();
        // A name that is not there has no address, as with no network.
        let lookup = Lookup::new(move |host, port| {
            let found = names.get(&host).map(|addresses| addresses.iter().map(|address| SocketAddr::new(*address, port)).collect());
            async move { found.ok_or_else(|| io::ErrorKind::NotFound.into()) }
        });
        let authorities = if authority.is_empty() { Vec::new() } else { vec![authority.into_bytes()] };
        let log = log.clone();
        let mut every = HashMap::from([(FOLDER.0.to_owned(), FOLDER.1)]);
        every.extend(times(self.every));
        let telegram = every.get(TELEGRAMS[0]).copied().unwrap_or(Duration::from_secs(5));
        every.extend(TELEGRAMS.map(|round| (round.to_owned(), telegram)));
        let (mut waits, others) = (times(self.waits), tilee_net::Parts::default());
        // Nobody waits here for the end of a count.
        waits.entry("events".to_owned()).or_default();
        let patience = waits.get("patience").copied().unwrap_or(others.patience);
        Parts {
            tuning: Tuning::trial(every, waits, self.most),
            clock,
            log: Log::new(Box::new(move |line| log.add(line))),
            net: tilee_net::Parts { lookup, stands, authorities, patience, ..others },
        }
    }
}

async fn start(State(trial): State<Arc<Trial>>, Json(NewHub { env, settings }): Json<NewHub>) -> Told {
    let log = Lines::default();
    let hub = Hub::start(&env.into_iter().collect(), settings.into_parts(trial.clock.clone(), &log)).await;
    let hub = hub.map_err(|error| Refused(StatusCode::UNPROCESSABLE_ENTITY, error.to_string()))?;
    // What a hub does by itself at its start, such as reading the gallery that comes with it, pages hear of once it is
    // done. So it is done before anybody connects, however busy the machine is.
    hub.kit().work.settled().await;
    let id = trial.made.fetch_add(1, Ordering::Relaxed) + 1;
    trial.hubs().insert(id, Running { hub: Arc::new(hub), log });
    Ok(Json(json!({ "id": id.to_string() })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum SetClock {
    At(Option<i64>),
    By(i64),
}

async fn clock(State(trial): State<Arc<Trial>>, Json(change): Json<SetClock>) -> Json<Value> {
    match change {
        SetClock::At(at) => trial.clock.set(at.map(Time)),
        SetClock::By(ms) => trial.clock.move_by(ms),
    }
    Json(json!({ "now": trial.clock.now().0 }))
}

#[derive(Deserialize)]
struct Given {
    env: HashMap<String, String>,
    args: Vec<String>,
    /// What is on standard input.
    input: String,
    /// Those of the hub that it is a command for: it finds the same network.
    settings: Settings,
}

#[derive(Default)]
struct Said {
    input: Vec<u8>,
    out: Lines,
    err: Lines,
}

impl Console for Said {
    fn out(&self, line: String) {
        self.out.add(line);
    }

    fn say(&self, line: String) {
        self.err.add(line);
    }

    fn read(&self, most: u64) -> io::Result<Vec<u8>> {
        let mut read = Vec::new();
        self.input.take(most.saturating_add(1)).read_to_end(&mut read)?;
        Ok(read)
    }
}

async fn command(State(trial): State<Arc<Trial>>, Json(Given { env, args, input, settings }): Json<Given>) -> Told {
    let env: Env = env.into_iter().collect();
    let said = Arc::new(Said { input: input.into_bytes(), ..Said::default() });
    let console: Arc<dyn Console> = Arc::<Said>::clone(&said);
    let net = settings.into_parts(trial.clock.clone(), &Lines::default()).net;
    let code = admin(&env, &args, trial.clock.clone(), net, console).await;
    Ok(Json(json!({ "code": code, "out": said.out.take(), "err": said.err.take() })))
}

#[derive(Deserialize)]
struct Mark {
    mark: u64,
}

/// Marks every event stream, so that whoever reads one knows that it has all that was said before.
async fn told(State(trial): State<Arc<Trial>>, Path(id): Path<u64>, Json(Mark { mark }): Json<Mark>) -> Told {
    let (hub, log) = trial.hub(id)?;
    // The log's lines with accounts in them wait for the directory (kit, names.rs).
    hub.kit().look_at_all(|_| Ok(())).await?;
    hub.kit().live.tell_all(&Event::new("trial", &mark));
    Ok(Json(json!({ "log": log.take() })))
}

#[derive(Deserialize)]
struct Round {
    /// Without one it is a round of everything.
    name: Option<String>,
}

async fn round(State(trial): State<Arc<Trial>>, Path(id): Path<u64>, Json(Round { name }): Json<Round>) -> Told {
    let (hub, _) = trial.hub(id)?;
    let Some(name) = name else {
        for name in hub.kit().work.rounds() {
            hub.kit().work.round(name).await;
        }
        return Ok(Json(json!({})));
    };
    if hub.kit().work.round(&name).await || OF_MACHINES.contains(&&*name) { Ok(Json(json!({}))) } else { Err(Refused::wrong(format!("there is no round \"{name}\""))) }
}

async fn settled(State(trial): State<Arc<Trial>>, Path(id): Path<u64>) -> Told {
    let (hub, _) = trial.hub(id)?;
    let kit = hub.kit();
    kit.work.settled().await;
    // What a change between accounts has one of them write is done before anything else is asked of that one. A test that
    // reads the account's file itself asks nothing.
    let accounts = kit.look_at_all(|everyone| Ok(everyone.accounts()?)).await?;
    for account in accounts {
        kit.look(&account.account.id, |_| Ok(())).await?;
    }
    Ok(Json(json!({})))
}

/// Every statement that was asked of the hubs' `hub.sqlite` since the last time, and how SQLite answers it.
async fn plans(State(trial): State<Arc<Trial>>, Path(id): Path<u64>) -> Told {
    let (hub, _) = trial.hub(id)?;
    Ok(Json(json!(hub.kit().look_at_all(|everyone| Ok(everyone.plans()?)).await?)))
}

async fn close(State(trial): State<Arc<Trial>>, Path(id): Path<u64>) -> Told {
    let (hub, _) = trial.hub(id)?;
    trial.hubs().remove(&id);
    hub.stop().await;
    Ok(Json(json!({})))
}

#[tokio::main]
async fn main() -> io::Result<()> {
    let Some(socket) = std::env::args().nth(1) else {
        let mut answers = question::Answers::default();
        for question in io::stdin().lines() {
            println!("{}", answers.answer(serde_json::from_str(&question?)?)?);
        }
        return Ok(());
    };
    let router = Router::new()
        .route("/hubs", post(start))
        .route("/clock", post(clock))
        .route("/admin", post(command))
        .route("/hubs/{id}/told", post(told))
        .route("/hubs/{id}/round", post(round))
        .route("/hubs/{id}/settled", post(settled))
        .route("/hubs/{id}/plans", post(plans))
        .route("/hubs/{id}/person", post(people::person))
        .route("/hubs/{id}/session", post(people::session))
        .route("/hubs/{id}/workspace", post(people::workspace))
        .route("/hubs/{id}/close", post(close))
        .with_state(Arc::new(Trial::default()));
    let listener = UnixListener::bind(socket)?;
    println!("ready");
    tokio::spawn(async move { axum::serve(listener, router).await });
    tokio::io::copy(&mut tokio::io::stdin(), &mut tokio::io::sink()).await?;
    // Not at the end of `main`, which would wait for whatever still holds on to a thread.
    std::process::exit(0)
}

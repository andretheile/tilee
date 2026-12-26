use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse as _, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use http_body_util::{BodyExt as _, Limited};
use hyper::server::conn::http1;
use hyper_util::rt::{TokioIo, TokioTimer};
use hyper_util::service::TowerToHyperService;
use serde::de::{Deserializer, Error, Visitor};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tilee_log::Log;
use tokio::net::TcpListener;
use tokio::sync::Semaphore;
use tokio::task::spawn_blocking;
use tokio::time::{sleep, timeout};

use crate::turns::{self, Full, Turns};
use crate::{LENGTH, Made, Model, Task};

const MOST_BYTES: usize = 512 * 1024;
const MOST_TEXTS: usize = 16;
/// Connections at once, those that wait included. One more is closed at once.
const CONNECTIONS: usize = turns::MOST + 8;
/// How long a caller may take to send the headers of its request, and then its body.
const SENDS: Duration = Duration::from_secs(5);
/// What is taken of a body that is too large before the answer, which would be lost to a caller that still sends.
const UNWANTED: (Duration, usize) = (Duration::from_secs(1), 2 * 1024 * 1024);

struct Service {
    /// Why there is none, when it did not load.
    model: Arc<OnceLock<Result<Arc<dyn Model>, String>>>,
    turns: Turns,
    log: Log,
}

/// Answers on this port for as long as it is asked to, at first that the model is loading.
pub async fn serve<M: Model>(listener: TcpListener, load: impl FnOnce() -> anyhow::Result<M> + Send + 'static, log: Log) {
    let model = Arc::new(OnceLock::new());
    let (loading, loads) = (Arc::clone(&model), log.clone());
    spawn_blocking(move || {
        let from = Instant::now();
        let loaded = load();
        match &loaded {
            Ok(model) => loads.info("ready", &[("model", &model.name()), ("ms", &from.elapsed().as_millis())]),
            Err(error) => loads.error("load.failed", &[("error", &format!("{error:#}"))]),
        }
        _ = loading.set(loaded.map(|model| Arc::new(model) as Arc<dyn Model>).map_err(|_| "the model did not load; the log says why".to_owned()));
    });
    let service = Arc::new(Service { model, turns: Turns::default(), log: log.clone() });
    let router = Router::new().route("/healthz", get(health)).route("/v1/embed", post(embed)).fallback(nowhere).method_not_allowed_fallback(nowhere).with_state(service);
    let free = Arc::new(Semaphore::new(CONNECTIONS));
    loop {
        let Ok((connection, _)) = listener.accept().await else {
            // Too many files are open, for one.
            sleep(Duration::from_millis(100)).await;
            continue;
        };
        let Ok(place) = Arc::clone(&free).try_acquire_owned() else {
            log.seldom("connections.full", &[]);
            continue;
        };
        let answers = TowerToHyperService::new(router.clone());
        tokio::spawn(async move {
            let mut http = http1::Builder::new();
            http.timer(TokioTimer::new()).header_read_timeout(SENDS).keep_alive(false);
            // A caller that breaks off, or sends what is not HTTP, is its own business. When one goes, so does its request.
            _ = http.serve_connection(TokioIo::new(connection), answers).await;
            drop(place);
        });
    }
}

struct Refused(StatusCode, &'static str, String);

impl Refused {
    fn invalid(why: impl Into<String>) -> Self {
        Self(StatusCode::BAD_REQUEST, "invalid_body", why.into())
    }

    fn away(code: &'static str, why: impl Into<String>) -> Self {
        Self(StatusCode::SERVICE_UNAVAILABLE, code, why.into())
    }

    fn answer(self) -> Response {
        let Self(status, code, message) = self;
        (status, Json(json!({ "error": { "code": code, "message": message } }))).into_response()
    }
}

async fn nowhere() -> Response {
    Refused(StatusCode::NOT_FOUND, "not_found", "there are GET /healthz and POST /v1/embed".into()).answer()
}

async fn health(State(service): State<Arc<Service>>) -> Response {
    match service.model() {
        Ok(model) => Json(json!({ "ok": true, "model": model.name(), "dim": LENGTH })).into_response(),
        Err(refused) => refused.answer(),
    }
}

async fn embed(State(service): State<Arc<Service>>, request: Request) -> Response {
    service.embed(request).await.unwrap_or_else(|refused| {
        service.log.warn("refused", &[("status", &refused.0.as_u16()), ("code", &refused.1)]);
        refused.answer()
    })
}

impl Service {
    fn model(&self) -> Result<Arc<dyn Model>, Refused> {
        match self.model.get() {
            Some(Ok(model)) => Ok(Arc::clone(model)),
            Some(Err(why)) => Err(Refused::away("loading", why)),
            None => Err(Refused::away("loading", "the model is loading")),
        }
    }

    async fn embed(&self, request: Request) -> Result<Response, Refused> {
        #[derive(Serialize)]
        struct Answer<'a> {
            model: &'a str,
            dim: usize,
            vectors: Vec<&'a [f32]>,
            truncated: Vec<bool>,
        }
        let from = Instant::now();
        let Asked { task, texts } = asked(request).await?;
        if !(1..=MOST_TEXTS).contains(&texts.len()) {
            return Err(Refused::invalid(format!("texts must be a list of 1 to {MOST_TEXTS} texts")));
        }
        let model = self.model()?;
        let mut waits = Waits { log: &self.log, task, texts: texts.len(), is_over: false };
        let turn = self.turns.turn(task).await;
        waits.is_over = true;
        let turn = turn.map_err(|Full| Refused::away("busy", format!("{} requests wait already; try again later", turns::MOST)))?;
        let waited = from.elapsed();
        let (task_name, many) = (task.name(), texts.len());
        let characters: Vec<_> = texts.iter().map(|Text(text)| text.chars().count()).collect();
        let by = Arc::clone(&model);
        let made = spawn_blocking(move || {
            // The next one's turn is when this is done, whether its caller is still there or not.
            let _turn = turn;
            texts.iter().map(|Text(text)| by.vector(task, text)).collect::<anyhow::Result<Vec<Made>>>()
        });
        let made = match made.await {
            Ok(Ok(made)) => made,
            // What went wrong may name a part of the text.
            Ok(Err(_)) | Err(_) => {
                self.log.error("failed", &[("task", &task_name), ("texts", &many)]);
                let why = "the model could not make vectors of these texts";
                return Ok(Refused(StatusCode::INTERNAL_SERVER_ERROR, "failed", why.into()).answer());
            }
        };
        let tokens: Vec<_> = made.iter().map(|made| made.tokens).collect();
        let truncated: Vec<_> = made.iter().map(|made| made.is_cut).collect();
        let answer = Answer { model: model.name(), dim: LENGTH, vectors: made.iter().map(|made| &made.vector[..]).collect(), truncated: truncated.clone() };
        let answer = Json(answer).into_response();
        self.log.info(
            "embed",
            &[
                ("task", &task_name),
                ("texts", &many),
                ("characters", &format!("{characters:?}")),
                ("tokens", &format!("{tokens:?}")),
                ("truncated", &truncated.iter().filter(|&&is_cut| is_cut).count()),
                ("waited_ms", &waited.as_millis()),
                ("ms", &from.elapsed().as_millis()),
            ],
        );
        Ok(answer)
    }
}

/// Says in the log that a caller went away while it waited.
struct Waits<'a> {
    log: &'a Log,
    task: Task,
    texts: usize,
    is_over: bool,
}

impl Drop for Waits<'_> {
    fn drop(&mut self) {
        if !self.is_over {
            self.log.info("gone", &[("task", &self.task.name()), ("texts", &self.texts)]);
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Asked {
    task: Task,
    texts: Vec<Text>,
}

/// Any text at all: half a character, which JSON can hold, becomes a sign for one that is missing.
struct Text(String);

impl<'de> Deserialize<'de> for Text {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        struct Reads;
        impl Visitor<'_> for Reads {
            type Value = Text;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("a text")
            }

            fn visit_bytes<E: Error>(self, text: &[u8]) -> Result<Text, E> {
                Ok(Text(String::from_utf8_lossy(text).into_owned()))
            }
        }
        from.deserialize_bytes(Reads)
    }
}

async fn asked(request: Request) -> Result<Asked, Refused> {
    let length = request.headers().get(header::CONTENT_LENGTH).and_then(|length| length.to_str().ok()?.parse::<usize>().ok());
    let length = length.ok_or_else(|| Refused::invalid("send the body with a Content-Length"))?;
    let body = request.into_body();
    if length > MOST_BYTES {
        unwanted(body).await;
        return Err(Refused(StatusCode::PAYLOAD_TOO_LARGE, "too_large", format!("the body may have at most {MOST_BYTES} bytes")));
    }
    let body = timeout(SENDS, body.collect()).await.ok().and_then(Result::ok).ok_or_else(|| Refused(StatusCode::REQUEST_TIMEOUT, "too_slow", "the body did not come".into()))?;
    serde_json::from_slice(&body.to_bytes()).map_err(|_| Refused::invalid(r#"expected { "task": "query" or "document", "texts": [1 to 16 texts] } in JSON"#))
}

async fn unwanted(body: Body) {
    let (long, much) = UNWANTED;
    let mut body = Limited::new(body, much);
    _ = timeout(long, async { while let Some(Ok(_)) = body.frame().await {} }).await;
}

//! A stand-in for the hub: its four paths on a socket. It keeps the states of a job as the hub does, so that a report
//! out of order is refused here as there. That both agree is for the test with the real hub (`e2e/scripts`).

use std::collections::HashMap;
use std::convert::Infallible;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

use axum::body::{Body, Bytes};
use axum::extract::{Request, State};
use axum::http::{Method, StatusCode, header};
use axum::response::{IntoResponse as _, Response};
use axum::{Json, Router};
use futures_util::StreamExt as _;
use serde_json::{Value, json};
use tokio::net::UnixListener;
use tokio::sync::mpsc;
use tokio::task::JoinSet;

pub const TOKEN: &str = "bp_provisionerprovisionerprovisionerprovision0";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Is {
    Sent,
    Held,
    Accepted,
    Done,
}

pub struct Job {
    kind: &'static str,
    handle: String,
    /// The number of its newest token.
    token: usize,
    pub is: Is,
    /// What it was told, in order; what it refused with its reason as `refused`.
    pub told: Vec<Value>,
}

#[derive(Default)]
pub struct Knows {
    jobs: Vec<Job>,
    tokens: usize,
    streams: Vec<mpsc::UnboundedSender<Bytes>>,
    pub connections: usize,
    pub inventories: Vec<Value>,
    /// The first part of a path that is answered with this status and nothing else.
    pub refuses: HashMap<&'static str, u16>,
    /// What the provisioner has to show; another one after a change of tokens.
    pub token: String,
}

/// It listens for as long as it lives.
pub struct Hub {
    knows: Arc<Mutex<Knows>>,
    _serving: JoinSet<()>,
}

impl Hub {
    pub fn listen(socket: &Path) -> Self {
        let knows = Arc::new(Mutex::new(Knows { token: TOKEN.into(), ..Knows::default() }));
        let routes = Router::new().fallback(answer).with_state(knows.clone());
        let listener = UnixListener::bind(socket).unwrap();
        let mut serving = JoinSet::new();
        serving.spawn(async move { axum::serve(listener, routes).await.unwrap() });
        Self { knows, _serving: serving }
    }

    pub fn knows(&self) -> MutexGuard<'_, Knows> {
        self.knows.lock().unwrap()
    }

    /// Queues a job and writes it to the provisioner. Its number is the job's id.
    pub fn queue(&self, kind: &'static str, handle: &str) -> usize {
        let mut knows = self.knows();
        knows.jobs.push(Job { kind, handle: handle.into(), token: 0, is: Is::Sent, told: vec![] });
        let number = knows.jobs.len() - 1;
        knows.write(number);
        number
    }

    /// Writes something else, as it is.
    pub fn write(&self, text: &str) {
        self.knows().send(text.to_owned());
    }

    pub fn told(&self, job: usize) -> Vec<Value> {
        self.knows().jobs[job].told.clone()
    }

    /// The end of a job, if it was told and taken.
    pub fn end(&self, job: usize) -> Option<Value> {
        self.told(job).into_iter().find(|told| told["done"] == true && told.get("refused").is_none())
    }

    pub(crate) fn drop_connections(&self) {
        self.knows().streams.clear();
    }
}

pub fn id(job: usize) -> String {
    format!("pj_{job:022}")
}

impl Knows {
    fn write(&mut self, number: usize) {
        self.tokens += 1;
        let token = self.tokens;
        let job = &mut self.jobs[number];
        let mut body = json!({ "id": id(number), "type": job.kind, "handle": job.handle });
        if job.kind == "create" {
            job.token = token;
            body["token"] = workspace_token(token).into();
        }
        self.send(format!("event: job\ndata: {body}\n\n"));
    }

    fn send(&mut self, text: String) {
        let text = Bytes::from(text);
        self.streams.retain(|stream| stream.send(text.clone()).is_ok());
    }

    /// What the hub says to a report, as a job is.
    fn hears(&mut self, number: usize, mut report: Value) -> (u16, &'static str) {
        let Some(job) = self.jobs.get_mut(number) else { return (404, "unknown_job") };
        let step = report["step"].as_str();
        let refused = match job.is {
            Is::Done => Some("job_ended"),
            _ if step == Some("accepted") && job.kind == "create" => (report["token"] != mark(job.token)).then_some("stale_token"),
            Is::Accepted if report["held"] == true => Some("already_accepted"),
            Is::Sent | Is::Held if step.is_some_and(|step| step != "accepted") || report["ok"] == true => Some("not_accepted"),
            _ => None,
        };
        if let Some(code) = refused {
            report["refused"] = code.into();
            job.told.push(report);
            return (409, code);
        }
        job.is = match (step, report["held"] == true) {
            (Some(_), _) => Is::Accepted,
            (None, true) => Is::Held,
            (None, false) => Is::Done,
        };
        job.told.push(report);
        (200, "")
    }
}

pub fn workspace_token(number: usize) -> String {
    format!("bw_{number:043}")
}

fn mark(token: usize) -> String {
    tilee_rules::provisioning::WorkspaceToken::try_from(&*workspace_token(token)).unwrap().mark().into()
}

fn says(status: u16, code: &str) -> Response {
    let body = if status == 200 { json!({ "ok": true }) } else { json!({ "error": { "code": code, "message": code } }) };
    (StatusCode::from_u16(status).unwrap(), Json(body)).into_response()
}

async fn answer(State(knows): State<Arc<Mutex<Knows>>>, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    let path = parts.uri.path().to_owned();
    let body = axum::body::to_bytes(body, 1 << 20).await.unwrap();
    let mut knows = knows.lock().unwrap();
    if parts.headers.get(header::AUTHORIZATION).is_none_or(|shown| *shown != *format!("Bearer {}", knows.token)) {
        return says(401, "invalid_token");
    }
    if let Some(status) = knows.refuses.iter().find(|(begins, _)| path.starts_with(**begins)).map(|(_, status)| *status) {
        return says(status, "refused");
    }
    let json = || serde_json::from_slice::<Value>(&body).unwrap();
    match (&parts.method, &*path) {
        (&Method::GET, "/api/provisioner/jobs") => {
            let (stream, lines) = mpsc::unbounded_channel();
            knows.connections += 1;
            knows.streams.push(stream);
            (0..knows.jobs.len()).filter(|job| matches!(knows.jobs[*job].is, Is::Sent | Is::Held)).collect::<Vec<_>>().into_iter().for_each(|job| knows.write(job));
            let lines = futures_util::stream::unfold(lines, |mut lines| async { lines.recv().await.map(|line| (Ok::<_, Infallible>(line), lines)) });
            ([(header::CONTENT_TYPE, "text/event-stream")], Body::from_stream(lines.boxed())).into_response()
        }
        (&Method::PUT, "/api/provisioner/inventory") => {
            knows.inventories.push(json());
            says(200, "")
        }
        (&Method::POST, "/api/provisioner/admin") => Json(json!({ "code": 3, "out": json()["args"], "err": ["busy"] })).into_response(),
        (&Method::POST, path) => {
            let job = path.strip_prefix("/api/provisioner/jobs/pj_").and_then(|rest| rest.strip_suffix("/events")).and_then(|job| job.parse().ok());
            let (status, code) = knows.hears(job.unwrap_or(usize::MAX), json());
            says(status, code)
        }
        _ => says(404, "not_found"),
    }
}

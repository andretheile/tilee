//! The provisioner of a machine, as it connects to the hub's socket and does what that says.

use std::path::PathBuf;

use axum::body::{Body, to_bytes};
use axum::http::{Request, header};
use hyper::client::conn::http1;
use hyper_util::rt::TokioIo;
use serde_json::{Value, json};
use tilee_kit::secrets;
use tokio::net::UnixStream;

use crate::hub::{Hub, Reader, answer, ok};

pub const JOBS: &str = "/api/provisioner/jobs";
pub const INVENTORY: &str = "/api/provisioner/inventory";
pub const COMMAND: &str = "/api/provisioner/admin";

/// As the real one does, it has the newest copy of a job.
pub struct Provisioner {
    pub socket: PathBuf,
    pub machine: &'static str,
    pub token: String,
    pub line: Option<Reader>,
}

pub async fn asks(socket: &PathBuf, request: Request<Body>) -> (u16, Body) {
    let (mut sends, connection) = http1::handshake(TokioIo::new(UnixStream::connect(socket).await.unwrap())).await.unwrap();
    tokio::spawn(connection);
    let answered = sends.send_request(request).await.unwrap();
    (answered.status().as_u16(), Body::new(answered.into_body()))
}

impl Provisioner {
    pub async fn new(hub: &Hub, machine: &'static str) -> Self {
        let token = hub.admin(&["provisioner-token", machine]).await.out.remove(0);
        Self { socket: hub.socket(), machine, token, line: None }
    }

    /// One that is connected.
    pub async fn at(hub: &Hub, machine: &'static str) -> Self {
        let mut provisioner = Self::new(hub, machine).await;
        provisioner.connects(hub).await;
        provisioner
    }

    pub async fn connects(&mut self, hub: &Hub) {
        let (status, body) = self.sends("GET", JOBS, Body::empty()).await;
        assert_eq!(status, 200);
        let mut reader = Reader(body);
        assert!(reader.frame().await.unwrap().contains(": connected"));
        hub.ask(|_| ()).await;
        self.line = Some(reader);
    }

    pub async fn leaves(&mut self, hub: &Hub) {
        self.line = None;
        hub.logs(&format!("provision.disconnected machine={}", self.machine)).await;
    }

    pub async fn sends(&self, method: &str, path: &str, body: impl Into<Body>) -> (u16, Body) {
        let request = Request::builder().method(method).uri(path).header(header::HOST, "hub").header(header::AUTHORIZATION, format!("Bearer {}", self.token));
        asks(&self.socket, request.body(body.into()).unwrap()).await
    }

    pub async fn says(&self, method: &str, path: &str, body: impl Into<Body>) -> (u16, String) {
        let (status, body) = self.sends(method, path, body).await;
        answer(status, &to_bytes(body, 100_000).await.unwrap())
    }

    /// The next job that it is given.
    pub async fn job(&mut self) -> Value {
        self.line.as_mut().unwrap().hears("job").await
    }

    pub async fn is_idle(&mut self) -> bool {
        self.line.as_mut().unwrap().is_quiet().await
    }

    pub async fn reports(&self, job: &Value, what: Value) -> (u16, String) {
        self.says("POST", &format!("{JOBS}/{}/events", job["id"].as_str().unwrap()), what.to_string()).await
    }

    /// Accepts a job, with the token that it came with.
    pub async fn accepts(&self, job: &Value) -> (u16, String) {
        let named = job["token"].as_str().map(|token| secrets::hash(token)[..16].to_owned());
        self.reports(job, named.map_or(json!({ "step": "accepted" }), |token| json!({ "step": "accepted", "token": token }))).await
    }

    /// Accepts the next job, and says how it ended.
    pub async fn does(&mut self, end: Value) -> Value {
        let job = self.job().await;
        assert_eq!(self.accepts(&job).await, ok());
        assert_eq!(self.reports(&job, end).await, ok());
        job
    }

    /// Has these workspaces, and places for so many.
    pub async fn has(&self, handles: &[&str], places: usize, memory: &str) {
        let workspaces: Vec<_> = handles.iter().map(|handle| on(handle, true, true)).collect();
        self.says_it_has(&workspaces, places, memory).await;
    }

    /// Has these workspaces, each with whether it runs, and whether it is started and stopped.
    pub async fn lists(&self, workspaces: &[(&str, bool, bool)]) {
        let workspaces: Vec<_> = workspaces.iter().map(|(handle, runs, sleeps)| on(handle, *runs, *sleeps)).collect();
        self.says_it_has(&workspaces, 8, "12g").await;
    }

    async fn says_it_has(&self, workspaces: &[Value], places: usize, memory: &str) {
        let capacity = json!({ "maxWorkspaces": places, "workspaces": workspaces.len(), "memoryBudget": memory, "memoryCommitted": 0 });
        assert_eq!(self.says("PUT", INVENTORY, json!({ "machine": self.machine, "workspaces": workspaces, "capacity": capacity }).to_string()).await, ok());
    }
}

fn on(handle: &str, runs: bool, sleeps: bool) -> Value {
    json!({ "handle": handle, "running": runs, "managed": true, "memory": "1536m", "deleteAt": null, "sleep": sleeps })
}

pub fn well() -> Value {
    json!({ "done": true, "ok": true, "message": "made", "image": "board-workspace:latest" })
}

pub fn failed(code: &str) -> Value {
    json!({ "done": true, "ok": false, "code": code, "message": format!("what went wrong: {code}") })
}

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use aws_lc_rs::digest::{SHA256, digest};
use serde_json::{Value, json};
use tokio::time::sleep;

use crate::{Asked, Reply, Web};

const LENGTH: usize = 768;

/// The service that turns texts into vectors, as `crates/embed` answers without a model (`EMBED_BACKEND=hash`): texts
/// that have words in common are close to each other.
pub struct EmbeddingStandIn {
    web: Web,
    state: Arc<Mutex<State>>,
}

/// How it is with the service.
#[derive(Clone, Debug)]
pub struct Embedding {
    pub model: String,
    /// It ends every connection without a word.
    pub is_down: bool,
    /// It has no model yet.
    pub is_loading: bool,
    /// A text with this word is too long for it.
    pub refuses: Option<&'static str>,
    /// How long it takes for the vector of a request, and for those of texts that may be found.
    pub takes: Takes,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Takes {
    pub request: Duration,
    pub texts: Duration,
}

struct State {
    is: Embedding,
    now: usize,
    most: usize,
}

impl EmbeddingStandIn {
    pub async fn start() -> Self {
        let is = Embedding { model: "hash".into(), is_down: false, is_loading: false, refuses: None, takes: Takes::default() };
        let state = Arc::new(Mutex::new(State { is, now: 0, most: 0 }));
        let of = Arc::clone(&state);
        Self { web: Web::start(None, move |asked| answer(Arc::clone(&of), asked)).await, state }
    }

    /// Its address, for `EMBED_URL`.
    pub fn address(&self) -> String {
        format!("http://{}", self.web.address)
    }

    pub fn is(&self, change: impl FnOnce(&mut Embedding)) {
        change(&mut lock(&self.state).is);
    }

    /// The texts of every request for vectors so far that it was there for, with what they are: `query` or `document`.
    pub fn asked(&self) -> Vec<(String, Vec<String>)> {
        let asked = self.web.asked().into_iter().filter(|asked| asked.path == "/v1/embed");
        asked.map(|Asked { body, .. }| asked_for(&serde_json::from_slice(&body).unwrap())).collect()
    }

    /// The most requests for vectors that it had at once.
    pub fn most_at_once(&self) -> usize {
        lock(&self.state).most
    }
}

async fn answer(state: Arc<Mutex<State>>, asked: Asked) -> Reply {
    let is = lock(&state).is.clone();
    let loading = json!({ "ok": false, "error": { "code": "loading" } });
    match (&*asked.method, &*asked.path) {
        _ if is.is_down => Reply::Raw(Vec::new()),
        ("GET", "/healthz") | ("POST", "/v1/embed") if is.is_loading => said(503, &loading),
        ("GET", "/healthz") => said(200, &json!({ "ok": true, "model": is.model, "dim": LENGTH })),
        ("POST", "/v1/embed") => {
            let (task, texts) = asked_for(&serde_json::from_slice(&asked.body).unwrap());
            if is.refuses.is_some_and(|word| texts.iter().any(|text| text.contains(word))) {
                return said(413, &json!({ "error": { "code": "too_large" } }));
            }
            {
                let mut state = lock(&state);
                state.now += 1;
                state.most = state.most.max(state.now);
            }
            sleep(if task == "query" { is.takes.request } else { is.takes.texts }).await;
            lock(&state).now -= 1;
            let vectors: Vec<_> = texts.iter().map(|text| vector(text)).collect();
            said(200, &json!({ "model": is.model, "dim": LENGTH, "vectors": vectors, "truncated": vec![false; texts.len()] }))
        }
        _ => said(404, &json!({ "error": { "code": "not_found" } })),
    }
}

fn said(status: u16, body: &Value) -> Reply {
    Reply::Answer { status, headers: vec![("content-type", "application/json".into())], body: body.to_string().into() }
}

fn asked_for(body: &Value) -> (String, Vec<String>) {
    let texts = body["texts"].as_array().unwrap().iter().map(|text| text.as_str().unwrap().to_owned());
    (body["task"].as_str().unwrap().to_owned(), texts.collect())
}

/// Each word counts for the number that its hash says (`crates/embed/src/hashed.rs`).
fn vector(text: &str) -> Vec<f64> {
    let mut vector = vec![0.0_f64; LENGTH];
    for word in text.to_lowercase().split(|c: char| !c.is_alphanumeric() && c != '_').filter(|word| !word.is_empty()) {
        let hash = digest(&SHA256, word.as_bytes());
        let hash = u64::from_le_bytes(*hash.as_ref().first_chunk().unwrap());
        vector[(hash % LENGTH as u64) as usize] += if hash >> 63 == 1 { 1.0 } else { -1.0 };
    }
    let length = vector.iter().map(|number| number * number).sum::<f64>().sqrt();
    if length == 0.0 {
        vector[0] = 1.0;
        return vector;
    }
    vector.iter().map(|number| number / length).collect()
}

fn lock(state: &Mutex<State>) -> MutexGuard<'_, State> {
    state.lock().unwrap_or_else(PoisonError::into_inner)
}

//! The embedding service, `board-embed`: it turns texts into vectors, by which the hub finds tiles by meaning. Only the hub
//! reaches it.
//!
//! ```text
//! GET  /healthz   200 { "ok": true, "model", "dim": 768 } once the model is there, 503 `loading` before
//! POST /v1/embed  { "task": "query" | "document", "texts": [1 to 16 texts] }, at most 512 KB:
//!                 200 { "model", "dim", "vectors", "truncated" }
//! ```
//!
//! It works on one request at a time. At most 32 others wait, a search before any text that may be found, and beyond that
//! the answer is 503 `busy`. A request whose caller has gone meanwhile is dropped. It keeps nothing, and its log has
//! neither a text nor a vector: of each request only the task, how many texts came and how long they were, whether one was
//! cut, how long it waited and how long it took.

mod gemma;
mod hashed;
mod onnx;
mod service;
mod tokens;
mod turns;

use serde::Deserialize;

pub use gemma::Gemma;
pub use hashed::Hashed;
pub use service::serve;

/// How many numbers a vector has.
pub const LENGTH: usize = 768;
/// The most that is read of one text, in the model's pieces, its instruction included. The model itself takes 8,192, but
/// this many take some seconds, and time grows faster than the length. The hub's parts of a tile are about 1,000.
pub const MOST_TOKENS: usize = 2048;

/// What a vector is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Task {
    /// What somebody asks for.
    Query,
    /// Something that may be found.
    Document,
}

impl Task {
    fn name(self) -> &'static str {
        match self {
            Self::Query => "query",
            Self::Document => "document",
        }
    }
}

pub struct Made {
    /// Of length 1.
    pub vector: Vec<f32>,
    pub tokens: usize,
    /// The text was longer than what is read of one.
    pub is_cut: bool,
}

/// What makes the vectors.
pub trait Model: Send + Sync + 'static {
    /// Vectors of two models by the same name can be compared.
    fn name(&self) -> &str;
    fn vector(&self, task: Task, text: &str) -> anyhow::Result<Made>;
}

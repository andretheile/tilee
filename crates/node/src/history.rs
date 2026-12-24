//! The history of the boards that live on the hub (`crates/history`).

use std::sync::Arc;

use napi::bindgen_prelude::AsyncTask;
use napi_derive::napi;
use tilee_history::Head;

use crate::views::ViewFile;
use crate::work::{Work, off_the_loop};

#[napi(object)]
pub struct StateHead {
    pub id: String,
    pub at: String,
    pub message: String,
    pub author: String,
}

#[napi]
pub struct History(Arc<tilee_history::History>);

#[napi]
impl History {
    #[napi(constructor)]
    pub fn new(data_dir: String) -> Self {
        Self(Arc::new(tilee_history::History::new(data_dir)))
    }

    /// As JSON.
    #[napi]
    pub fn states(&self, account: String) -> AsyncTask<Work<String>> {
        let history = self.0.clone();
        off_the_loop(move || Ok(serde_json::to_string(&history.states(&account)?)?))
    }

    #[napi]
    pub fn text(&self, account: String, sha256: String) -> AsyncTask<Work<Option<String>>> {
        let history = self.0.clone();
        off_the_loop(move || history.text(&account, &sha256))
    }

    #[napi]
    pub fn record(&self, account: String, head: StateHead, files: Vec<ViewFile>) -> AsyncTask<Work<()>> {
        let history = self.0.clone();
        off_the_loop(move || {
            let head = Head { id: &head.id, at: &head.at, message: &head.message, author: &head.author };
            history.record(&account, &head, files.iter().map(|file| (file.path.as_str(), file.text.as_str())))
        })
    }

    #[napi]
    pub fn trim(&self, account: String, most: i64) -> AsyncTask<Work<()>> {
        let history = self.0.clone();
        off_the_loop(move || history.trim(&account, most.try_into().unwrap_or(0)))
    }

    #[napi]
    pub fn size(&self, account: String) -> AsyncTask<Work<i64>> {
        let history = self.0.clone();
        off_the_loop(move || Ok(history.size(&account)?.try_into()?))
    }

    #[napi]
    pub fn clear(&self, account: String) -> AsyncTask<Work<()>> {
        let history = self.0.clone();
        off_the_loop(move || history.clear(&account))
    }

    /// As JSON.
    #[napi]
    pub fn taken(&self, account: String) -> AsyncTask<Work<String>> {
        let history = self.0.clone();
        off_the_loop(move || Ok(serde_json::to_string(&history.taken(&account)?)?))
    }

    #[napi]
    pub fn note_taken(&self, account: String, name: String, entry: String, html: String, manifest: String) -> AsyncTask<Work<()>> {
        let history = self.0.clone();
        off_the_loop(move || history.note_taken(&account, &name, &entry, &html, &manifest))
    }
}

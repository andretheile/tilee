//! `tilee_events`: what happens on this server, for a monitoring program beside it.

use std::path::Path;
use std::sync::Arc;

use napi::bindgen_prelude::{AsyncTask, Result};
use napi_derive::napi;
use serde_json::Value;
use tilee_events as events;

use crate::work::{Told, failed, from_js, now, told};

#[napi]
pub struct Events(Arc<events::Events>);

#[napi]
impl Events {
    /// Opens the file, and makes it the first time.
    #[napi(factory)]
    pub fn open(file: String, count_for_ms: i64) -> Result<Self> {
        let options = events::Options { file: Path::new(&file), clock: Box::new(now), count_for: count_for_ms };
        Ok(Self(Arc::new(events::Events::open(options).map_err(failed)?)))
    }

    /// Takes an event into memory, which is done at once.
    #[napi]
    pub fn tell(&self, kind: String, fields: Value) -> Result<()> {
        self.0.tell(&kind, from_js(fields)?).map_err(failed)
    }

    /// What an account is called in the events.
    #[napi]
    pub fn account(&self, id: String) -> String {
        self.0.account(&id)
    }

    #[napi]
    pub fn keep(&self, all: bool) -> AsyncTask<Told> {
        let events = Arc::clone(&self.0);
        told(move || events.keep(all))
    }

    #[napi]
    pub fn after(&self, last: Option<String>) -> Result<AsyncTask<Told>> {
        let last = last.map(|last| last.parse()).transpose().map_err(failed)?;
        let events = Arc::clone(&self.0);
        Ok(told(move || events.after(last)))
    }
}

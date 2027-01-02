use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde_json::json;
use tokio::time::sleep;

use crate::{Reply, Web};

/// The service that turns what somebody said into words, as `docker/speech/server.py` answers without a model
/// (`SPEECH_BACKEND=length`): with how long the sound was.
pub struct SpeechStandIn {
    web: Web,
    is: Arc<Mutex<Hearing>>,
}

/// How it is with the service.
#[derive(Clone, Copy, Debug, Default)]
pub struct Hearing {
    /// It ends every connection without a word.
    pub is_down: bool,
    /// It refuses with this: `loading`, `busy`.
    pub refuses: Option<&'static str>,
    /// How long it takes for an answer.
    pub takes: Duration,
}

impl SpeechStandIn {
    pub async fn start() -> Self {
        let is = Arc::new(Mutex::new(Hearing::default()));
        let of = Arc::clone(&is);
        let web = Web::start(None, move |asked| {
            let is = *of.lock().unwrap_or_else(PoisonError::into_inner);
            async move {
                sleep(is.takes).await;
                let (status, body) = match is.refuses {
                    _ if is.is_down => return Reply::Raw(Vec::new()),
                    Some(code) => (503, json!({ "error": { "code": code, "message": "not now" } })),
                    None if (&*asked.method, &*asked.path) == ("POST", "/v1/words") => {
                        let is_quiet = asked.body.iter().all(|byte| *byte == 0);
                        let text = if is_quiet { String::new() } else { format!("{:.1} seconds", asked.body.len() as f64 / 32_000.0) };
                        (200, json!({ "model": "length", "text": text }))
                    }
                    None => (404, json!({ "error": { "code": "not_found", "message": "" } })),
                };
                Reply::Answer { status, headers: vec![("content-type", "application/json".into())], body: body.to_string().into() }
            }
        });
        Self { web: web.await, is }
    }

    /// Its address, for `SPEECH_URL`.
    pub fn address(&self) -> String {
        format!("http://{}", self.web.address)
    }

    pub fn is(&self, change: impl FnOnce(&mut Hearing)) {
        change(&mut self.is.lock().unwrap_or_else(PoisonError::into_inner));
    }

    /// How many sounds it was sent.
    pub fn heard(&self) -> usize {
        self.web.asked().len()
    }
}

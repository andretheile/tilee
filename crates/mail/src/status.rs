use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use serde::Serialize;
use tilee_kit::{Log, Time};
use tokio::task::spawn_blocking;

/// Read by `tilee-hub admin mail-status`, which runs beside the hub.
const FILE: &str = "mail-status.json";
const KEPT: usize = 20;

/// How mail does: the last check of the relay, since when it is away, and the last mails, without an address.
#[derive(Clone)]
pub struct Status(Arc<Kept>);

struct Kept {
    file: PathBuf,
    shown: Mutex<Shown>,
    log: Log,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Shown {
    check: Option<Check>,
    down_until: Option<Time>,
    sends: VecDeque<Tried>,
}

#[derive(Serialize)]
struct Check {
    at: Time,
    ok: bool,
    result: String,
}

/// One try of a mail.
#[derive(Serialize)]
pub struct Tried {
    pub at: Time,
    pub kind: String,
    #[serde(rename = "ref")]
    pub reference: String,
    #[serde(rename = "try")]
    pub number: i64,
    pub ok: bool,
    /// The relay's code, or the step that failed and its code.
    pub result: String,
}

impl Status {
    pub fn new(data_dir: &Path, log: Log) -> Self {
        Self(Arc::new(Kept { file: data_dir.join(FILE), shown: Mutex::default(), log }))
    }

    /// The relay is away until it is looked for again.
    pub fn is_down(&self) -> bool {
        self.0.shown.lock().unwrap_or_else(PoisonError::into_inner).down_until.is_some()
    }

    pub async fn checked(&self, at: Time, result: Result<(), String>, down_until: Option<Time>) {
        let (ok, result) = (result.is_ok(), result.err().unwrap_or_else(|| "ready".into()));
        self.change(move |shown| {
            shown.check = Some(Check { at, ok, result });
            shown.down_until = down_until;
        })
        .await;
    }

    pub async fn tried(&self, tried: Tried) {
        self.change(move |shown| {
            if tried.ok {
                shown.down_until = None;
            }
            shown.sends.push_front(tried);
            shown.sends.truncate(KEPT);
        })
        .await;
    }

    async fn change(&self, change: impl FnOnce(&mut Shown) + Send + 'static) {
        let kept = Arc::clone(&self.0);
        let written = spawn_blocking(move || {
            let mut shown = kept.shown.lock().unwrap_or_else(PoisonError::into_inner);
            change(&mut shown);
            // Written while nobody else changes it, so that the last one written is the last one made.
            let json = serde_json::to_string_pretty(&*shown).unwrap_or_default() + "\n";
            if let Err(error) = tilee_disk::replace(&kept.file, json.as_bytes()) {
                kept.log.warn("mail.status-not-written", &[("error", &error)]);
            }
        });
        // It ends early only with the hub.
        let _ = written.await;
    }
}

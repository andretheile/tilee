use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use tilee_kit::{Log, Time};
use tokio::task::spawn_blocking;

/// Read by `tilee-hub admin mail-status`, which runs beside the hub.
const FILE: &str = "mail-status.json";
const KEPT: usize = 20;

/// How mail does: the last check of the relay, since when it is away, and the last mails, without an address.
#[derive(Clone)]
pub struct Status(Arc<Kept>);

struct Kept {
    file: Mutex<PathBuf>,
    shown: Mutex<Shown>,
    log: Log,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    pub check: Option<Check>,
    pub down_until: Option<Time>,
    /// The newest first.
    pub sends: VecDeque<Tried>,
}

#[derive(Serialize, Deserialize)]
pub struct Check {
    pub at: Time,
    pub ok: bool,
    /// Why it is away.
    pub result: String,
}

/// One try of a mail.
#[derive(Serialize, Deserialize)]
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
        Self(Arc::new(Kept { file: Mutex::new(data_dir.join(FILE)), shown: Mutex::default(), log }))
    }

    /// The relay is away until it is looked for again.
    pub fn is_down(&self) -> bool {
        self.0.shown().down_until.is_some()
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

    async fn change(&self, change: impl FnOnce(&mut Shown)) {
        change(&mut self.0.shown());
        let kept = Arc::clone(&self.0);
        let written = spawn_blocking(move || {
            let file = kept.file.lock().unwrap_or_else(PoisonError::into_inner);
            // Read while nobody else writes, so that the last one written is the last one made.
            let json = serde_json::to_string_pretty(&*kept.shown()).unwrap_or_default() + "\n";
            if let Err(error) = tilee_disk::replace(&file, json.as_bytes()) {
                kept.log.warn("mail.status-not-written", &[("error", &error)]);
            }
        });
        // It ends early only with the hub.
        let _ = written.await;
    }
}

impl Shown {
    /// What a hub wrote, if it did.
    pub fn read(data_dir: &Path) -> Option<Self> {
        serde_json::from_slice(&fs::read(data_dir.join(FILE)).ok()?).ok()
    }
}

impl Kept {
    fn shown(&self) -> MutexGuard<'_, Shown> {
        self.shown.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

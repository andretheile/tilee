//! What a workspace may send at once, and how much of it may stay on the hub. Its software can be anybody's.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError, RwLock};
use std::time::Duration;

use axum::body::Bytes;
use axum::http::StatusCode;
use futures_util::future::BoxFuture;
use tilee_disk::{account_folder, folder_size, regular_file};
use tilee_kit::limits::{Opened, Wait};
use tilee_kit::{Answer, Kit, Refusal, Sent};
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tokio::sync::Semaphore;

use crate::aside;

/// So many uploads of an account come in at once.
const AT_ONCE: usize = 2;
/// What the uploads of all accounts that come in take of the memory together.
const COMING: usize = 128 * 1024 * 1024;

/// News: something about the board that its person has to know, wherever they are told such things. Each is told once: that
/// the workspace has as much on the hub as it may, that it has not taken over the board, and what it did not take of it.
#[derive(Clone, Debug)]
pub struct Notice {
    pub account: Arc<str>,
    pub what: Sentence,
}

/// The room for what workspaces send: one for all areas, whatever it is that they take in.
pub struct Space {
    kit: Arc<Kit>,
    /// For all that a workspace keeps on the hub.
    most: u64,
    open: Opened<Arc<str>>,
    coming: Arc<Semaphore>,
    counted: RwLock<Vec<Counted>>,
    told: Mutex<HashSet<Arc<str>>>,
}

type Counted = Arc<dyn Fn(Arc<str>) -> BoxFuture<'static, Answer<u64>> + Send + Sync>;

impl Space {
    pub(crate) fn new(kit: &Arc<Kit>, most: u64) -> Self {
        let coming = kit.tuning.most("uploads-coming", COMING as u64) as usize;
        Self { kit: Arc::clone(kit), most, open: Opened::default(), coming: Arc::new(Semaphore::new(coming)), counted: RwLock::default(), told: Mutex::default() }
    }

    /// What all that a workspace keeps on the hub may take, and so may a board that the hub keeps itself.
    #[must_use]
    pub fn most(&self) -> u64 {
        self.most
    }

    /// Takes in what a workspace sends, at most `most` bytes, and has `read` make something of it beside the threads that
    /// answer. 503 `busy` before any of it is read while there is no room: two of an account at once, and so much of all.
    pub async fn take_in<T: Send + 'static>(&self, account: &Arc<str>, sent: Sent, most: usize, read: impl FnOnce(Bytes) -> Answer<T> + Send + 'static) -> Answer<T> {
        let busy = || {
            Refusal::new(StatusCode::SERVICE_UNAVAILABLE, "busy", "the hub takes in as many uploads as it can at once; send it again in a moment")
                .retry_after(Wait(Duration::from_secs(10)))
        };
        let open = self.open.open(Arc::clone(account), AT_ONCE).ok_or_else(busy)?;
        let coming = u32::try_from(sent.at_most(most)).map_err(|_| busy())?;
        let coming = Arc::clone(&self.coming).try_acquire_many_owned(coming).map_err(|_| busy())?;
        let bytes = sent.bytes(most).await?;
        aside(move || {
            let read = read(bytes);
            drop((open, coming));
            read
        })
        .await
    }

    /// Whether so many `bytes` may be kept for an account's workspace in the place of `replaced` that are there: 413
    /// `workspace_uploads_full`. What takes no more than it replaces always fits, so that an account can come down.
    pub async fn fits(&self, account: &Arc<str>, replaced: u64, bytes: u64) -> Answer<()> {
        if bytes > replaced {
            let would_be = self.kept(account).await?.saturating_sub(replaced) + bytes;
            if would_be > self.most {
                if self.told().insert(Arc::clone(account)) {
                    let what = say!("workspace.uploads_full", holds = megabytes(would_be), limit = megabytes(self.most));
                    self.kit.tell(&Notice { account: Arc::clone(account), what });
                }
                return Err(Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, "workspace_uploads_full", self.full(would_be)));
            }
        }
        self.told().remove(account);
        Ok(())
    }

    /// Counts what an area keeps of what an account's workspace sent, besides the board and its history. `kept` is asked
    /// while a board waits to be put in its place, so it does not ask for the board itself.
    pub fn counts(&self, kept: impl Fn(Arc<str>) -> BoxFuture<'static, Answer<u64>> + Send + Sync + 'static) {
        self.counted.write().unwrap_or_else(PoisonError::into_inner).push(Arc::new(kept));
    }

    pub(crate) fn forget(&self, account: &Arc<str>) {
        self.told().remove(account);
    }

    /// How many bytes an account's workspace has on the hub.
    pub async fn kept(&self, account: &Arc<str>) -> Answer<u64> {
        let folder = account_folder(&self.kit.settings.data_dir, account).map_err(|_| Refusal::impossible("the id of an account names a folder"))?;
        let mut kept = aside(move || on_disk(folder)).await?;
        let counted = self.counted.read().unwrap_or_else(PoisonError::into_inner).clone();
        for counted in counted {
            kept += counted(Arc::clone(account)).await?;
        }
        Ok(kept)
    }

    fn told(&self) -> std::sync::MutexGuard<'_, HashSet<Arc<str>>> {
        self.told.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn full(&self, would_be: u64) -> String {
        format!(
            "what this workspace keeps on the hub (its snapshots, sites and history, and the files and pictures it gave) may take at most {} on the hub, and this one would make it {}; make a site or the board smaller, or remove a site, a tile or a file it gave (`bin/board file list`, `bin/board file remove <file:id>`)",
            megabytes(self.most),
            megabytes(would_be)
        )
    }
}

pub(crate) fn megabytes(bytes: u64) -> String {
    format!("{} MB", bytes.div_ceil(1024 * 1024))
}

/// The board in both views, and the history of either kind.
fn on_disk(account: PathBuf) -> Answer<u64> {
    let folders = folder_size(&account.join("snapshots")).and_then(|views| Ok(views + folder_size(&account.join("hub-history"))?));
    let history = regular_file(&account, "history.json").map_or(0, |(_, meta)| meta.len());
    Ok(folders.map_err(Refusal::broken)? + history)
}

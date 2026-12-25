//! The originals that tiles keep: files that stay as they came, whatever happens to the workspace, until their person
//! removes them at the page.
//!
//! A script or a job names a file. A program that runs as the script's own user opens it and hands it over
//! ([`tilee_workspace::open`]), so that a script has nothing kept that it could not read itself. What the runner copies
//! is the open file, wherever its name leads by then.

mod turns;

use std::collections::BTreeSet;
use std::convert::Infallible;
use std::path::Path;
use std::sync::atomic::Ordering::Relaxed;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_log::Log;
use tilee_rules::names::{KeptFile, KeptName, TileName};
use tilee_workspace::kept::{Checked, Original, Page, Removed, Store, Work};
use tilee_workspace::refusal::Refusal;
use tilee_workspace::start::FileSpace;
use tokio::time::Instant;

use crate::allowance::Allowance;
use crate::hub::{Hub, Id, Patience};
use crate::triggers::{Answer, Kinds};
use crate::users::{User, Users};
use turns::{Limit, NotNow, Times, Turns};

const LARGEST: u64 = 500 << 20;
/// So many files are on a page of the list, and removed at once.
const PAGE: usize = 200;
/// How often the workspace may look at the list.
const LOOKS: Limit = Limit { most: 30, within: Duration::from_secs(60) };
const ANSWERING: Patience = Patience { least: Duration::from_millis(500), most: Duration::from_secs(2), tries: 3 };

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Kept(Arc<Inner>);

struct Inner {
    /// Where they are, or why there are none.
    store: Result<Store, NotKept>,
    users: Users,
    allowance: Allowance,
    state: Mutex<State>,
    hub: Hub,
    log: Log,
}

#[derive(Default)]
struct State {
    turns: Turns,
    looks: Times,
    is_checking: bool,
    /// Of all that this runner did.
    last_check: Option<Checked>,
}

/// Why a file is not kept, or a list not shown: a word for programs, and a sentence.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotKept {
    pub code: String,
    message: String,
    /// It may be asked again after so many milliseconds.
    #[serde(skip_serializing_if = "Option::is_none")]
    retry_after_ms: Option<u128>,
    /// So many files are copied before.
    #[serde(skip_serializing_if = "Option::is_none")]
    ahead: Option<usize>,
}

fn not_kept(code: &str, message: impl Into<String>) -> NotKept {
    NotKept { code: code.to_owned(), message: message.into(), retry_after_ms: None, ahead: None }
}

impl NotKept {
    fn after(self, again: Duration) -> Self {
        Self { retry_after_ms: Some(again.as_millis()), ..self }
    }
}

impl From<Refusal> for NotKept {
    fn from(Refusal { code, message }: Refusal) -> Self {
        // The system's own names of what goes wrong are nobody's to act on.
        let is_own = !code.starts_with('E');
        not_kept(if is_own { &code } else { "failed" }, message)
    }
}

impl From<NotNow> for NotKept {
    fn from(why: NotNow) -> Self {
        match why {
            NotNow::TooManyKept { most, again } => not_kept("too_often", format!("at most {most} files are kept an hour for one widget; ask again later")).after(again),
            NotNow::TooManyFailed { most, again } => not_kept("too_often", format!("{most} keepings of this widget failed within a minute; ask again in a moment")).after(again),
            NotNow::Wait { ahead, is_copying, again } => {
                let why = if is_copying {
                    "another file is being kept just now; ask again in a moment"
                } else {
                    "other widgets have waited longer to keep a file; this one's turn comes after theirs"
                };
                NotKept { ahead: Some(ahead), ..not_kept("busy", why).after(again) }
            }
        }
    }
}

/// A file that was kept.
#[derive(Debug, Serialize)]
pub struct KeptNow {
    widget: TileName,
    name: KeptName,
    path: String,
    #[serde(flatten)]
    original: Original,
}

/// Which part of the list somebody looks at.
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Span {
    offset: usize,
    limit: usize,
}

/// A page of the list, and how it stands with the check of the files.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct List {
    #[serde(flatten)]
    page: Page,
    verifying: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_check: Option<Checked>,
}

/// Does something long on the disk, away from everything that must not wait for it. It is given up as soon as nobody waits
/// for it any more.
async fn aside<T: Send + 'static>(this: &Kept, work: impl FnOnce(&Store, &Work) -> Result<T, Refusal> + Send + 'static) -> (Result<T, NotKept>, bool) {
    struct Waits(Arc<Work>);
    impl Drop for Waits {
        fn drop(&mut self) {
            self.0.is_given_up.store(true, Relaxed);
        }
    }
    let waits = Waits(Arc::default());
    let (this, going) = (this.clone(), Arc::clone(&waits.0));
    let done = tokio::task::spawn_blocking(move || work(this.0.store.as_ref().map_err(Clone::clone)?, &going).map_err(NotKept::from)).await;
    (done.unwrap_or_else(|error| Err(not_kept("failed", error.to_string()))), waits.0.has_read.load(Relaxed))
}

impl Kept {
    pub fn new(files: FileSpace, users: Users, allowance: Allowance, hub: Hub, log: Log) -> Self {
        Self(Arc::new(Inner { store: Store::of(files).map_err(Into::into), users, allowance, state: Mutex::default(), hub, log }))
    }

    /// What the hub asks of them, for their person.
    pub fn answer(&self, kinds: &mut Kinds) {
        #[derive(Deserialize)]
        struct These {
            refs: BTreeSet<KeptFile>,
        }
        #[derive(Deserialize)]
        struct TheseOrAll {
            refs: Option<BTreeSet<KeptFile>>,
        }
        let this = self.clone();
        kinds.add_answering("kept-list", move |id, span| {
            let this = this.clone();
            async move { this.tell(id, this.list(span).await).await }
        });
        let this = self.clone();
        kinds.add_answering("kept-remove", move |id, These { refs }| {
            let this = this.clone();
            async move { this.tell(id, this.remove(refs).await).await }
        });
        let this = self.clone();
        kinds.add("kept-verify", move |TheseOrAll { refs }| std::future::ready(this.begin_check(refs)));
    }

    /// Puts in order what was cut off when the workspace last ended. Nothing is to be done for them after that.
    pub async fn keep_order(self) -> Infallible {
        match aside(&self, Store::put_in_order).await.0 {
            Ok(0) => {}
            Err(_) if self.0.store.is_err() => {}
            Ok(files) => self.0.log.warn("kept.recorded", &[("files", &files), ("reason", &"kept files that nothing was written down of, recorded as found")]),
            Err(why) => self.0.log.warn("kept.tidy-failed", &[("error", &why.message)]),
        }
        std::future::pending().await
    }

    /// Keeps a copy of the file at `path` for a tile, as far as `user` can read it, under its own name or another. Nothing
    /// is kept when this is given up.
    pub async fn keep(&self, tile: &TileName, user: User, path: &str, name: Option<String>) -> Result<KeptNow, NotKept> {
        let Inner { store, allowance, log, .. } = &*self.0;
        let store = store.as_ref().map_err(Clone::clone)?;
        if !path.starts_with('/') {
            return Err(not_kept("invalid_path", "a file to keep is named by its absolute path"));
        }
        let name = name.unwrap_or_else(|| Path::new(path).file_name().unwrap_or_default().to_string_lossy().into_owned());
        let name = KeptName::try_from(name).map_err(|_| {
            not_kept("invalid_name", "a kept name is one part of a path without a leading dot or control characters, at most 180 characters; choose one with --name")
        })?;
        let which = KeptFile { tile: tile.clone(), name: name.clone() };
        let mut turn = Turn::take(self, tile)?;
        if let Some(full) = allowance.refusal() {
            return Err(not_kept("over_allowance", full.text));
        }
        let most = allowance.left().min(LARGEST);
        let file = self.0.users.open(user, path).await?;
        let kept = which.clone();
        let (done, has_read) = aside(self, move |store, work| store.keep(&kept, &file, most, work)).await;
        turn.has_read = has_read;
        let original = done?;
        allowance.came(original.bytes);
        log.info("kept.added", &[("widget", tile), ("name", &name), ("bytes", &original.bytes), ("by", &user.name())]);
        Ok(KeptNow { widget: tile.clone(), name, path: store.path(&which).display().to_string(), original })
    }

    /// A look from the workspace itself, which may come only so often.
    pub async fn look(&self, span: Span) -> Result<List, NotKept> {
        {
            let (mut state, now) = (self.state(), Instant::now());
            if let Some(again) = state.looks.wait(LOOKS, now) {
                return Err(not_kept("too_often", format!("at most {} looks a minute; ask again in a moment", LOOKS.most)).after(again));
            }
            state.looks.add(now);
        }
        self.list(span).await
    }

    async fn list(&self, Span { offset, limit }: Span) -> Result<List, NotKept> {
        if !(1..=PAGE).contains(&limit) {
            return Err(not_kept("invalid", format!("offset is a whole number, limit 1 to {PAGE}")));
        }
        let page = aside(self, move |store, _| store.page(offset, limit)).await.0?;
        let state = self.state();
        Ok(List { page, verifying: state.is_checking, last_check: state.last_check })
    }

    async fn remove(&self, these: BTreeSet<KeptFile>) -> Result<Removed, NotKept> {
        let said = aside(self, move |store, _| store.remove(these)).await.0?;
        self.0.allowance.was_written();
        self.0.log.info("kept.removed", &[("files", &said.removed.len())]);
        Ok(said)
    }

    /// Their person has these compared with what they were, or all. That may take long, and the page looks how far it is.
    fn begin_check(&self, these: Option<BTreeSet<KeptFile>>) -> Answer {
        if let Err(why) = &self.0.store {
            return Answer::failed(why.message.clone());
        }
        if std::mem::replace(&mut self.state().is_checking, true) {
            return Answer::failed("a check of the kept originals is going already".to_owned());
        }
        let this = self.clone();
        tokio::spawn(async move {
            let done = aside(&this, move |store, work| store.check(these.as_ref(), work)).await.0;
            let log = &this.0.log;
            match &done {
                Ok(Checked { checked, changed, missing, .. }) => log.info("kept.checked", &[("checked", checked), ("changed", changed), ("missing", missing)]),
                Err(why) => log.warn("kept.check-failed", &[("reason", &why.message)]),
            }
            let mut state = this.state();
            state.is_checking = false;
            state.last_check = done.ok().or(state.last_check);
        });
        Answer::yes()
    }

    /// Tells the hub what it asked for, or why it cannot have it.
    async fn tell(&self, id: Id, said: Result<impl Serialize, NotKept>) -> Answer {
        let Inner { hub, log, .. } = &*self.0;
        let (body, answer): (Value, _) = match said {
            Ok(said) => (serde_json::to_value(said).unwrap_or_default(), Answer::yes()),
            Err(why) => (json!({ "error": why }), Answer::failed(why.message)),
        };
        let path = format!("/api/workspace/kept-answers/{id}");
        if let Err(failure) = ANSWERING.with(|| hub.post(&path, &body), |_, _| {}).await {
            log.warn("kept.answer-failed", &[("id", &id), ("error", &failure)]);
        }
        answer
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.0.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The turn of a tile, until this is dropped.
struct Turn {
    kept: Kept,
    tile: TileName,
    has_read: bool,
}

impl Turn {
    fn take(kept: &Kept, tile: &TileName) -> Result<Self, NotNow> {
        kept.state().turns.take(tile, Instant::now())?;
        Ok(Self { kept: kept.clone(), tile: tile.clone(), has_read: false })
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        self.kept.state().turns.give_back(&self.tile, self.has_read, Instant::now());
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Of a workspace without a file space.
    pub fn of_nothing(hub: &Hub) -> Kept {
        Kept::new(FileSpace::Missing, Users::together(), crate::allowance::tests::of_nothing(hub), hub.clone(), Log::new(Box::new(drop)))
    }
}

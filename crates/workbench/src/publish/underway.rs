//! What is on its way from a source into a workspace: of each tile and site one at a time.
//!
//! | It | until |
//! |---|---|
//! | arrives | it is whole and checked |
//! | waits | the workspace is there and was told of it |
//! | is sent | the workspace fetched it, and is about to commit it |
//! | is taken | the workspace says with which commit it did |
//!
//! At each of these the workspace can refuse it, and until it is taken it ends with its source. All of this is in memory:
//! what a hub had on its way when it ended is lost, and its source publishes it again.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use axum::http::StatusCode;
use serde::Deserialize;
use tilee_kit::secrets::random;
use tilee_kit::{Answer, Refusal, Time};
use tilee_rules::names::TileName;
use tilee_rules::triggers::PublishKind;
use tilee_workspaces::{Need, When};
use tokio::sync::oneshot;

use super::source::Source;

/// With which commit the workspace took it, or why it did not.
pub(super) type End = Result<String, NotTaken>;

#[derive(Clone, Debug, PartialEq)]
pub(super) struct NotTaken {
    pub why: Why,
    /// More about it for the account's person. The source never gets it, as it may name what else there is.
    pub message: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Why {
    // What a workspace says.
    NotYours,
    WorkspaceChanges,
    TooManySites,
    Invalid,
    Failed,
    // What the hub finds.
    #[serde(skip)]
    NoAnswer,
    #[serde(skip)]
    NotWoken,
    #[serde(skip)]
    SourceEnded,
}

impl Why {
    /// As it is kept, and as the source gets it.
    pub fn code(self) -> &'static str {
        match self {
            Self::NotYours => "not_yours",
            Self::WorkspaceChanges => "workspace_changes",
            Self::TooManySites => "too_many_sites",
            Self::Invalid => "invalid",
            Self::Failed => "failed",
            Self::NoAnswer => "no_answer",
            Self::NotWoken => "not_woken",
            Self::SourceEnded => "source_ended",
        }
    }

    /// The same for the source, which learns nothing else of the account.
    pub fn refusal(self) -> Refusal {
        let (status, message) = match self {
            Self::NotYours => (StatusCode::CONFLICT, "this name holds something this source did not publish; the person decides what to do with it"),
            Self::WorkspaceChanges => (StatusCode::CONFLICT, "this folder has changes in the workspace that are not committed yet; publish again later"),
            Self::TooManySites => (StatusCode::CONFLICT, super::TOO_MANY_SITES),
            Self::Invalid => (StatusCode::UNPROCESSABLE_ENTITY, "the workspace refused what was sent"),
            Self::Failed => (StatusCode::INTERNAL_SERVER_ERROR, "the workspace could not take it; publish again later"),
            Self::NoAnswer => (StatusCode::SERVICE_UNAVAILABLE, "the workspace did not say in time whether it took it; look at the account, or publish again"),
            Self::NotWoken => (StatusCode::SERVICE_UNAVAILABLE, "the workspace could not be woken; publish again later"),
            Self::SourceEnded => return super::invalid_token(),
        };
        Refusal::new(status, self.code(), message)
    }

    pub fn because(self, message: &str) -> NotTaken {
        NotTaken { why: self, message: message.to_owned() }
    }
}

/// All that is on its way, by its id.
#[derive(Default)]
pub(super) struct Underway(Mutex<HashMap<String, Publish>>);

struct Publish {
    source: Source,
    kind: PublishKind,
    name: TileName,
    since: Time,
    stage: Stage,
    /// Where its end is told; `None` once it was.
    ends: Option<oneshot::Sender<(End, oneshot::Sender<()>)>>,
}

#[derive(Clone, Debug, PartialEq)]
enum Stage {
    Arrives,
    Waits,
    /// The workspace fetches it here.
    Sent(PathBuf),
    Taken(PathBuf),
}

impl Publish {
    /// What the workspace can fetch of it.
    fn file(&self) -> Option<&Path> {
        match &self.stage {
            Stage::Sent(file) | Stage::Taken(file) if self.ends.is_some() => Some(file),
            _ => None,
        }
    }
}

/// Something on its way, which it is until this is dropped.
pub(super) struct Going {
    all: Arc<Underway>,
    pub id: String,
    ended: oneshot::Receiver<(End, oneshot::Sender<()>)>,
    /// Whoever told its end hears with this that all of it was done.
    _done: Option<oneshot::Sender<()>>,
}

impl Underway {
    /// Something of this name begins to arrive. 409 `publish_pending` while another one is on its way.
    pub fn begin(self: &Arc<Self>, source: &Source, kind: PublishKind, name: &TileName, now: Time) -> Answer<Going> {
        let mut all = self.all();
        if all.values().any(|publish| publish.is(&source.account, kind, name)) {
            return Err(pending());
        }
        let (ends, ended) = oneshot::channel();
        let id = format!("pb_{}", random::<12>());
        all.insert(id.clone(), Publish { source: source.clone(), kind, name: name.clone(), since: now, stage: Stage::Arrives, ends: Some(ends) });
        Ok(Going { all: Arc::clone(self), id, ended, _done: None })
    }

    pub fn has(&self, account: &str, kind: PublishKind, name: &str) -> bool {
        self.all().values().any(|publish| publish.is(account, kind, name))
    }

    /// What a workspace was sent with this id: what it is, where it lies, and who published it.
    pub fn sent(&self, account: &str, id: &str) -> Option<(PublishKind, PathBuf, Source)> {
        let all = self.all();
        let publish = all.get(id).filter(|publish| *publish.source.account == *account)?;
        Some((publish.kind, publish.file()?.to_owned(), publish.source.clone()))
    }

    /// The workspace is about to commit what it was sent. It does not when this is `false`: it ended meanwhile.
    pub fn take(&self, account: &str, id: &str) -> bool {
        let mut all = self.all();
        let Some(publish) = all.get_mut(id).filter(|publish| *publish.source.account == *account && publish.ends.is_some()) else { return false };
        let Stage::Sent(file) = &publish.stage else { return false };
        publish.stage = Stage::Taken(file.clone());
        true
    }

    /// The workspace says how it went with what it was sent. What is received is over when all that follows from it was
    /// done; `None` when there is nothing with this id any more.
    pub fn over(&self, account: &str, id: &str, end: End) -> Option<oneshot::Receiver<()>> {
        let mut all = self.all();
        let publish = all.get_mut(id).filter(|publish| *publish.source.account == *account && publish.file().is_some())?;
        let (done, is_done) = oneshot::channel();
        publish.ends.take()?.send((end, done)).ok()?;
        Some(is_done)
    }

    /// Ends what is on its way from a source, or from all of an account, that is no more. What the workspace takes already
    /// stays there.
    pub fn end(&self, is_gone: impl Fn(&Source) -> bool) {
        let mut all = self.all();
        for publish in all.values_mut().filter(|publish| is_gone(&publish.source) && !matches!(publish.stage, Stage::Taken(_))) {
            if let Some(ends) = publish.ends.take() {
                _ = ends.send((Err(Why::SourceEnded.because("its source was ended")), oneshot::channel().0));
            }
        }
    }

    /// What workspaces are needed for, once it arrived.
    pub fn needs(&self) -> Vec<Need> {
        let arrived = |publish: &&Publish| publish.stage != Stage::Arrives;
        let need = |publish: &Publish| Need {
            account: Arc::clone(&publish.source.account),
            when: When::Now,
            what: format!("a publish waits for the workspace ({} {}, since {})", publish.kind.as_str(), publish.name, publish.since),
        };
        self.all().values().filter(arrived).map(need).collect()
    }

    fn all(&self) -> MutexGuard<'_, HashMap<String, Publish>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Publish {
    fn is(&self, account: &str, kind: PublishKind, name: &str) -> bool {
        *self.source.account == *account && self.kind == kind && *self.name == *name
    }
}

pub(super) fn pending() -> Refusal {
    Refusal::conflict("publish_pending", "the last publish of this name is still being taken; publish again when it is done")
}

impl Going {
    /// All of it came, and it waits for the workspace.
    pub fn waits(&self) {
        self.is(Stage::Waits);
    }

    /// The workspace is told of it, and can fetch it.
    pub fn is_sent(&self, file: &Path) {
        self.is(Stage::Sent(file.to_owned()));
    }

    fn is(&self, stage: Stage) {
        if let Some(publish) = self.all.all().get_mut(&self.id) {
            publish.stage = stage;
        }
    }

    /// Waits until somebody says that it is over.
    pub async fn ended(&mut self) -> End {
        let Ok((end, done)) = (&mut self.ended).await else { return Err(Why::Failed.because("it was ended")) };
        self._done = Some(done);
        end
    }
}

impl Drop for Going {
    fn drop(&mut self) {
        self.all.all().remove(&self.id);
    }
}

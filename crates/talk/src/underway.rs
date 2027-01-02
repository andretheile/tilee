//! The answers that are being written. They are in memory alone: a hub that ends in the middle of one leaves the question
//! without an answer, and the person asks for another.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use schemars::JsonSchema;
use serde::Serialize;
use tokio::sync::Notify;

/// A conversation of a person.
type Name = (Arc<str>, Arc<str>);

#[derive(Default)]
pub(crate) struct Underway(Mutex<HashMap<Name, Arc<Shared>>>);

/// An answer as far as it is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[schemars(rename = "TalkAnswer")]
pub(crate) struct SoFar {
    pub state: State,
    pub text: String,
    /// While it waits for its turn: how many other people come before, or none where something else of its person does.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before: Option<usize>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "TalkState")]
pub(crate) enum State {
    /// For its turn, or for the model to have read the conversation.
    Waits,
    Thinks,
    Writes,
}

struct Shared {
    answer: Mutex<SoFar>,
    stop: Notify,
    /// Nobody is to have it any more.
    is_void: AtomicBool,
}

/// The place in which the answer of a conversation is written, until this is dropped. There is one.
pub(crate) struct Place {
    all: Arc<Underway>,
    pub person: Arc<str>,
    pub talk: Arc<str>,
    shared: Arc<Shared>,
}

impl Underway {
    /// The place for the next answer, unless one is being written.
    pub fn place(self: &Arc<Self>, person: &Arc<str>, talk: &Arc<str>) -> Option<Place> {
        let name = (Arc::clone(person), Arc::clone(talk));
        let mut all = self.all();
        if all.contains_key(&name) {
            return None;
        }
        let answer = Mutex::new(SoFar { state: State::Waits, text: String::new(), before: None });
        let shared = Arc::new(Shared { answer, stop: Notify::new(), is_void: AtomicBool::new(false) });
        all.insert(name, Arc::clone(&shared));
        Some(Place { all: Arc::clone(self), person: Arc::clone(person), talk: Arc::clone(talk), shared })
    }

    pub fn of(&self, person: &Arc<str>, talk: &Arc<str>) -> Option<SoFar> {
        let shared = self.all().get(&(Arc::clone(person), Arc::clone(talk))).cloned()?;
        let answer = shared.answer().clone();
        Some(answer)
    }

    /// Ends the answer of a conversation as far as it is.
    pub fn stop(&self, person: &Arc<str>, talk: &Arc<str>) {
        if let Some(shared) = self.all().get(&(Arc::clone(person), Arc::clone(talk))) {
            shared.stop.notify_one();
        }
    }

    /// Ends all answers for somebody whose account is no longer served. Nothing of them is kept.
    pub fn forget(&self, account: &str) {
        for ((person, _), shared) in self.all().iter() {
            if **person == *account {
                shared.is_void.store(true, Ordering::Release);
                shared.stop.notify_one();
            }
        }
    }

    fn all(&self) -> MutexGuard<'_, HashMap<Name, Arc<Shared>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Shared {
    fn answer(&self) -> MutexGuard<'_, SoFar> {
        self.answer.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Place {
    /// Waits until somebody ends it.
    pub async fn stopped(&self) {
        self.shared.stop.notified().await;
    }

    pub fn is_void(&self) -> bool {
        self.shared.is_void.load(Ordering::Acquire)
    }

    pub fn says(&self, text: &str) {
        let mut answer = self.shared.answer();
        (answer.state, answer.before) = (State::Writes, None);
        answer.text += text;
    }

    /// So many people come before, or none any more: it is its turn.
    pub fn waits(&self, before: Option<usize>) {
        self.shared.answer().before = before;
    }

    /// The model thinks, which is news as long as it said nothing.
    pub fn thinks(&self) -> bool {
        let mut answer = self.shared.answer();
        let is_news = answer.state == State::Waits;
        if is_news {
            (answer.state, answer.before) = (State::Thinks, None);
        }
        is_news
    }

    pub fn so_far(&self) -> SoFar {
        self.shared.answer().clone()
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        self.all.all().remove(&(Arc::clone(&self.person), Arc::clone(&self.talk)));
    }
}

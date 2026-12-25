//! The assistant's notes as their owner sees and corrects them at the page: what the hub asks for the page, and the answer.
//!
//! The notes stay in the workspace: no log names a file of them or a word in one.

use std::sync::Arc;
use std::time::{Duration, SystemTime};

use serde::de::DeserializeOwned;
use tilee_clock::Time;
use tilee_log::Log;
use tilee_rules::notes::{Answer, Refusal, Refused};
use tilee_workspace::memory::{Asked, Memory, OwnersNotes};
use tilee_workspace::refusal::Result as Done;

use crate::hub::{Hub, Id, Patience};
use crate::person::Person;
use crate::runs::Runs;
use crate::triggers::{self, Kinds};

/// The page waits for it.
const ANSWERING: Patience = Patience { least: Duration::from_secs(1), most: Duration::from_secs(4), tries: 3 };

/// A copy of it is the same one.
#[derive(Clone)]
pub struct NotesPage(Arc<Inner>);

struct Inner {
    notes: OwnersNotes,
    runs: Runs,
    person: Person,
    hub: Hub,
    log: Log,
}

impl NotesPage {
    pub fn new(memory: Memory, runs: Runs, person: Person, hub: Hub, log: Log) -> Self {
        Self(Arc::new(Inner { notes: OwnersNotes::of(memory), runs, person, hub, log }))
    }

    pub fn answer(&self, kinds: &mut Kinds) {
        self.on(kinds, "notes-list", Asked::List);
        self.on(kinds, "notes-page", Asked::Page);
        self.on(kinds, "notes-entries", Asked::Entries);
        self.on(kinds, "notes-change", Asked::Change);
    }

    fn on<T: DeserializeOwned + 'static>(&self, kinds: &mut Kinds, kind: &'static str, asked: fn(T) -> Asked) {
        let this = self.clone();
        kinds.add_answering(kind, move |id, carried| this.clone().tell(id, asked(carried)));
    }

    async fn tell(self, id: Id, asked: Asked) -> triggers::Answer {
        let Inner { runs, person, hub, log, .. } = &*self.0;
        let (this, is_a_change, today) = (self.clone(), asked.is_a_change(), person.zone().day(Time::from(SystemTime::now()).0));
        let answer = move || this.0.notes.answer(asked, today);
        let answer: Option<Done<Answer>> = if is_a_change {
            runs.between(move |_| answer()).await
        } else {
            Some(tokio::task::spawn_blocking(answer).await.unwrap_or_else(|_| Ok(Refused::from(Refusal::Unavailable).into())))
        };
        let answer = answer.unwrap_or_else(|| Ok(Refused::from(Refusal::Working).into())).unwrap_or_else(|refusal| {
            // The words of a failure may name a file.
            log.warn("notes.not-read", &[("code", &refusal.code)]);
            Refused::from(Refusal::Unavailable).into()
        });
        let path = format!("/api/workspace/notes-answers/{id}");
        if let Err(failure) = ANSWERING.with(|| hub.post(&path, &answer), |_, _| {}).await {
            log.warn("notes.answer-failed", &[("error", &failure)]);
        }
        match answer {
            Answer::Refused(Refused { error, .. }) => triggers::Answer::failed(error.code.to_string()),
            _ => triggers::Answer::yes(),
        }
    }
}

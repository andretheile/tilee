//! The assistant's notes as their owner sees and corrects them at the page.
//!
//! What a set holds, how it is changed and what somebody else could be shown of it is decided in [`tilee_rules::notes`]. The
//! runner reads the set that is asked for, does what is to be done in its folder, and answers. The notes stay in the
//! workspace: no log names a file of them or a word in one.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime};

use serde::Deserialize;
use tilee_clock::Time;
use tilee_log::Log;
use tilee_rules::clock::Date;
use tilee_rules::names::TileName;
use tilee_rules::notes::{Answer, Change, EntryId, Gone, Notes, Refusal, Refused};
use tilee_workspace::memory::Memory;
use tilee_workspace::refusal::Result as Done;

use crate::hub::{Hub, Id, Patience};
use crate::person::Person;
use crate::runs::Runs;
use crate::triggers::{self, Kinds};

/// The page waits for it.
const ANSWERING: Patience = Patience { least: Duration::from_secs(1), most: Duration::from_secs(4), tries: 3 };

/// Whose chat a set belongs to: a tile's or folder's, or the board's.
type Set = Option<TileName>;

/// A copy of it is the same one.
#[derive(Clone)]
pub struct NotesPage(Arc<Inner>);

struct Inner {
    memory: Memory,
    runs: Runs,
    person: Person,
    /// The suggestions of each set that went with their note.
    gone: Mutex<HashMap<Set, Gone>>,
    hub: Hub,
    log: Log,
}

#[derive(Deserialize)]
struct List {
    #[serde(deserialize_with = "Option::deserialize")]
    set: Set,
    /// The tiles that others may change too.
    #[serde(default)]
    theirs: HashSet<String>,
}

#[derive(Deserialize)]
struct Page {
    #[serde(deserialize_with = "Option::deserialize")]
    set: Set,
    path: String,
}

/// The page in this file, or whatever holds any of these.
#[derive(Deserialize)]
struct Entries {
    #[serde(deserialize_with = "Option::deserialize")]
    set: Set,
    path: Option<String>,
    entries: Option<HashSet<EntryId>>,
}

#[derive(Deserialize)]
struct Changed {
    #[serde(deserialize_with = "Option::deserialize")]
    set: Set,
    change: Change,
    /// What somebody else sees of the set.
    shown: Option<HashSet<EntryId>>,
}

impl NotesPage {
    pub fn new(memory: Memory, runs: Runs, person: Person, hub: Hub, log: Log) -> Self {
        Self(Arc::new(Inner { memory, runs, person, gone: Mutex::default(), hub, log }))
    }

    pub fn answer(&self, kinds: &mut Kinds) {
        let this = self.clone();
        kinds.add_answering("notes-list", move |id, List { set, theirs }| {
            this.clone().looks(id, set, move |memory, set, notes| {
                let mut outline = notes.outline(&theirs);
                outline.sets = if set.is_none() { Some(memory.others()?) } else { None };
                Ok(Answer::Outline { outline })
            })
        });
        let this = self.clone();
        kinds.add_answering("notes-page", move |id, Page { set, path }| {
            this.clone().looks(id, set, move |_, _, notes| Ok(notes.page(&path).map_or_else(Answer::from, |page| Answer::Page { page: Some(page), was: None, now: None })))
        });
        let this = self.clone();
        kinds.add_answering("notes-entries", move |id, Entries { set, path, entries }| {
            this.clone().looks(id, set, move |_, _, notes| {
                let of_path = || path.and_then(|path| notes.entries_of(&path)).into_iter().collect();
                Ok(Answer::Entries { pages: entries.as_ref().map_or_else(of_path, |entries| notes.entries(entries)) })
            })
        });
        let this = self.clone();
        kinds.add_answering("notes-change", move |id, changed| this.clone().change(id, changed));
    }

    async fn looks(self, id: Id, set: Set, look: impl FnOnce(&Memory, Option<&TileName>, &Notes) -> Done<Answer> + Send + 'static) -> triggers::Answer {
        let memory = self.0.memory.clone();
        let looked = tokio::task::spawn_blocking(move || look(&memory, set.as_ref(), &Notes::read(memory.read(set.as_ref())?))).await;
        let answer = looked.unwrap_or_else(|_| Ok(Refused::from(Refusal::Unavailable).into()));
        self.tell(id, answer).await
    }

    async fn change(self, id: Id, Changed { set, change, shown }: Changed) -> triggers::Answer {
        let today = self.0.person.zone().day(Time::from(SystemTime::now()).0);
        let this = self.clone();
        let changed = move |memory: &Memory| {
            let mut gone = this.0.gone.lock().unwrap_or_else(PoisonError::into_inner);
            changed(memory, set.as_ref(), &change, shown.as_ref(), gone.entry(set.clone()).or_default(), today)
        };
        let answer = self.0.runs.between(changed).await.unwrap_or_else(|| Ok(Refused::from(Refusal::Working).into()));
        self.tell(id, answer).await
    }

    async fn tell(self, id: Id, answer: Done<Answer>) -> triggers::Answer {
        let Inner { hub, log, .. } = &*self.0;
        let answer = answer.unwrap_or_else(|refusal| {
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

fn changed(memory: &Memory, set: Option<&TileName>, change: &Change, shown: Option<&HashSet<EntryId>>, gone: &mut Gone, today: Date) -> Done<Answer> {
    let read = || memory.read(set).map(Notes::read);
    let before = read()?;
    let step = match before.change(change, today) {
        Ok(step) => step,
        Err(refused) => return Ok(refused.into()),
    };
    if !memory.carry_out(set, &step)? {
        return Ok(Refused::from(Refusal::Kept).into());
    }
    let mut after = read()?;
    if let Some(step) = after.tidy(change, gone) {
        memory.carry_out(set, &step)?;
        after = read()?;
    }
    Ok(after.answer(change, &before, shown))
}

//! The notes as their owner sees and corrects them at the page.
//!
//! What a set holds, how it is changed and what somebody else could be shown of it is decided in [`tilee_rules::notes`].
//! Here the set that is asked for is read, and what is to be done is done in its folder.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, PoisonError};

use serde::Deserialize;
use tilee_rules::clock::Date;
use tilee_rules::names::TileName;
use tilee_rules::notes::{Answer, Change, EntryId, Gone, Notes, Refusal, Refused};

use super::Memory;
use crate::refusal::Result;

/// Whose chat a set belongs to: a tile's or folder's, or the board's.
type Set = Option<TileName>;

/// What the page asks.
#[derive(Deserialize)]
#[serde(tag = "type")]
pub enum Asked {
    #[serde(rename = "notes-list")]
    List(List),
    #[serde(rename = "notes-page")]
    Page(Page),
    #[serde(rename = "notes-entries")]
    Entries(Entries),
    #[serde(rename = "notes-change")]
    Change(Changed),
}

#[derive(Deserialize)]
pub struct List {
    #[serde(deserialize_with = "Option::deserialize")]
    set: Set,
    /// The tiles that others may change too.
    #[serde(default)]
    theirs: HashSet<String>,
}

#[derive(Deserialize)]
pub struct Page {
    #[serde(deserialize_with = "Option::deserialize")]
    set: Set,
    path: String,
}

/// The page in this file, or whatever holds any of these.
#[derive(Deserialize)]
pub struct Entries {
    #[serde(deserialize_with = "Option::deserialize")]
    set: Set,
    path: Option<String>,
    entries: Option<HashSet<EntryId>>,
}

#[derive(Deserialize)]
pub struct Changed {
    #[serde(deserialize_with = "Option::deserialize")]
    set: Set,
    change: Change,
    /// What somebody else sees of the set.
    shown: Option<HashSet<EntryId>>,
}

impl Asked {
    /// Whether it changes notes, which no assistant may have open then.
    pub fn is_a_change(&self) -> bool {
        matches!(self, Self::Change(_))
    }
}

/// What answers the page.
pub struct OwnersNotes {
    memory: Memory,
    /// The suggestions of each set that went with their note.
    gone: Mutex<HashMap<Set, Gone>>,
}

impl OwnersNotes {
    pub fn of(memory: Memory) -> Self {
        Self { memory, gone: Mutex::default() }
    }

    /// It takes the disk's time.
    pub fn answer(&self, asked: Asked, today: Date) -> Result<Answer> {
        match asked {
            Asked::List(List { set, theirs }) => {
                let mut outline = self.read(&set)?.outline(&theirs);
                outline.sets = if set.is_none() { Some(self.memory.others()?) } else { None };
                Ok(Answer::Outline { outline })
            }
            Asked::Page(Page { set, path }) => Ok(self.read(&set)?.page(&path).map_or_else(Answer::from, |page| Answer::Page { page: Some(page), was: None, now: None })),
            Asked::Entries(Entries { set, path, entries }) => {
                let notes = self.read(&set)?;
                let of_path = || path.and_then(|path| notes.entries_of(&path)).into_iter().collect();
                Ok(Answer::Entries { pages: entries.as_ref().map_or_else(of_path, |entries| notes.entries(entries)) })
            }
            Asked::Change(Changed { set, change, shown }) => {
                let mut gone = self.gone.lock().unwrap_or_else(PoisonError::into_inner);
                self.change(&set, &change, shown.as_ref(), gone.entry(set.clone()).or_default(), today)
            }
        }
    }

    fn read(&self, set: &Set) -> Result<Notes> {
        self.memory.read(set.as_ref()).map(Notes::read)
    }

    fn change(&self, set: &Set, change: &Change, shown: Option<&HashSet<EntryId>>, gone: &mut Gone, today: Date) -> Result<Answer> {
        let before = self.read(set)?;
        let step = match before.change(change, today) {
            Ok(step) => step,
            Err(refused) => return Ok(refused.into()),
        };
        if !self.memory.carry_out(set.as_ref(), &step)? {
            return Ok(Refused::from(Refusal::Kept).into());
        }
        let mut after = self.read(set)?;
        if let Some(step) = after.tidy(change, gone) {
            self.memory.carry_out(set.as_ref(), &step)?;
            after = self.read(set)?;
        }
        Ok(after.answer(change, &before, shown))
    }
}

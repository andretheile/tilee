//! The notes, which the runs of the assistant and their owner use in turn.
//!
//! A run finds those open that it may use, and every other set closed; they are all closed once it is over. Their owner
//! changes them between two runs. A run that only looks through them has them open as any other, since its suggestions go
//! there too: so every page is kept as it was before such a run, and put back after it. That is also done for one that was
//! cut off with the container, before anybody else gets at the notes.

use std::io;
use std::path::Path;

use tilee_log::Log;
use tilee_rules::triggers::RunNotes;
use tilee_workspace::memory::{Kept, Memory, Pages, Settled, folder_of};
use tilee_workspace::refusal::{Refusal, Result};
use tokio::sync::Mutex;

use crate::hub::Id;
use crate::own_file::OwnFile;

const LOOK: &str = ".board-runner/notes-look.json";

pub struct Keeper {
    memory: Memory,
    /// Where everybody is the same user, nobody could be kept from any.
    are_apart: bool,
    /// The pages before a run that only looks, until they are put back. Whoever has them has the notes.
    before: Mutex<Pages>,
    file: OwnFile<Pages>,
    log: Log,
}

impl Keeper {
    pub fn open(memory: Memory, are_apart: bool, home: &Path, log: Log) -> io::Result<Self> {
        let (file, before) = OwnFile::open(home.join(LOOK), &log)?;
        Ok(Self { memory, are_apart, before: Mutex::new(before.ok().flatten().unwrap_or_default()), file, log })
    }

    /// Opens the notes of a run. Some of them may be open when that fails.
    pub async fn open_for(&self, run: &Id, notes: &RunNotes) -> Result<()> {
        let mut before = self.before.lock().await;
        self.put_back(&mut before).await?;
        self.give(Some(run), Some(notes.clone())).await?;
        if notes.only_looks {
            let pages = self.aside(Memory::pages).await?;
            self.write(&pages)?;
            *before = pages;
        }
        Ok(())
    }

    /// Closes all of them, and gives the folders of the sets that a run changed which was only to look.
    pub async fn close(&self, run: Option<&Id>) -> Vec<String> {
        let mut before = self.before.lock().await;
        let run = shown(run);
        let sets = self.put_back(&mut before).await.unwrap_or_else(|refusal| {
            // The next run, and the next change of their owner, begins with that.
            self.log.error("run.notes-not-put-back", &[("run", &run), ("error", &refusal.code)]);
            Vec::new()
        });
        if !sets.is_empty() {
            self.log.warn("run.notes-put-back", &[("run", &run), ("sets", &sets.len())]);
        }
        if let Err(refusal) = self.give(None, None).await {
            self.log.error("run.notes-not-closed", &[("run", &run), ("error", &refusal)]);
        }
        sets
    }

    /// Lets their owner change them, unless a run uses them or waits for them (`is_in_use`): none then. A run that begins
    /// meanwhile finds them as they are after it.
    pub async fn change<T: Send + 'static>(&self, is_in_use: impl Fn() -> bool, change: impl FnOnce(&Memory) -> Result<T> + Send + 'static) -> Option<Result<T>> {
        let mut before = self.before.lock().await;
        if is_in_use() {
            return None;
        }
        if let Err(refusal) = self.put_back(&mut before).await {
            return Some(Err(refusal));
        }
        Some(self.aside(change).await)
    }

    async fn put_back(&self, before: &mut Pages) -> Result<Vec<String>> {
        if before.is_empty() {
            return Ok(Vec::new());
        }
        let was = std::mem::take(before);
        let (was, done) = self.aside(move |memory| Ok((memory.put_back(&was), was))).await.map(|(done, was)| (was, done))?;
        let done = done.and_then(|sets| self.write(&Pages::default()).map(|()| sets));
        if done.is_err() {
            *before = was;
        }
        done
    }

    /// Opens the notes of one run and closes all others, or closes every set.
    async fn give(&self, run: Option<&Id>, notes: Option<RunNotes>) -> Result<()> {
        if !self.are_apart {
            return Ok(());
        }
        let (Kept { aside, restored, made, mode, others }, Settled { moved, stuck }) = self.aside(move |memory| memory.open_for(notes.as_ref())).await?;
        let run = shown(run);
        if aside.is_some() || restored.is_some() || made || mode {
            let [aside, restored] = [&aside, &restored].map(|name| name.as_deref().unwrap_or("none"));
            self.log.warn("run.memory-put-right", &[("run", &run), ("aside", &aside), ("restored", &restored), ("made", &made), ("mode", &mode), ("others", &others.join(","))]);
        }
        if moved > 0 {
            self.log.info("run.notes-moved", &[("run", &run), ("entries", &moved), ("to", &folder_of(None))]);
        }
        if !stuck.is_empty() {
            self.log.warn("run.notes-not-moved", &[("run", &run), ("names", &stuck.join(","))]);
        }
        Ok(())
    }

    fn write(&self, pages: &Pages) -> Result<()> {
        self.file.write(pages).map_err(|error| Refusal::new("EIO", error.to_string()))
    }

    /// Takes the disk's time away from everything that must not wait for it.
    async fn aside<T: Send + 'static>(&self, work: impl FnOnce(&Memory) -> Result<T> + Send + 'static) -> Result<T> {
        let memory = self.memory.clone();
        tokio::task::spawn_blocking(move || work(&memory)).await.map_err(|_| Refusal::new("EIO", "it was cut off"))?
    }
}

fn shown(run: Option<&Id>) -> String {
    run.map_or_else(|| "none".to_owned(), ToString::to_string)
}

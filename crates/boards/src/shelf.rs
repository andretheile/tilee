//! Where the boards are kept: on the disk, and those that were asked for last in memory.

use std::collections::HashMap;
use std::path::{Path as FilePath, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError, Weak};

use tilee_kit::{Answer, Everyone, Kit, Log, Refusal, Time};
use tilee_rules::snapshot::Path;
use tilee_views::{File, NewView, Stored, View, Views};
use tokio::sync::{Mutex as Turns, OwnedMutexGuard};

use crate::board::{Board, Files};
use crate::memory::Memory;
use crate::upload::Upload;
use crate::{aside, read};

pub(crate) struct Shelf {
    place: Place,
    memory: Memory,
    log: Log,
    /// The files of an account come one read or write after another: its two views share them.
    turns: Mutex<HashMap<Arc<str>, Weak<Turns<()>>>>,
    /// Whether it was said that boards share nothing on this disk.
    shares: OnceLock<bool>,
}

enum Place {
    /// The one board of a hub without accounts is what this folder has now.
    Folder(PathBuf),
    Accounts(Arc<Views>),
}

#[derive(Debug, thiserror::Error)]
#[error("the files of a board: {0:#}")]
struct Fault(anyhow::Error);

impl Shelf {
    pub fn of_accounts(data: &FilePath, most: usize, log: Log) -> Self {
        Self::at(Place::Accounts(Arc::new(Views::new(data))), most, log)
    }

    pub fn of_folder(folder: PathBuf, log: Log) -> Self {
        Self::at(Place::Folder(folder), 0, log)
    }

    fn at(place: Place, most: usize, log: Log) -> Self {
        Self { place, memory: Memory::new(most), log, turns: Mutex::default(), shares: OnceLock::new() }
    }

    /// The board as it is now. One that was never sent has no tiles.
    pub async fn board(&self, account: &str, view: View) -> Answer<Arc<Board>> {
        let views = match &self.place {
            Place::Folder(folder) => {
                let (folder, memory) = (folder.clone(), self.memory.clone());
                return aside(move || Ok(read::folder(&folder, &memory))).await;
            }
            Place::Accounts(views) => views,
        };
        let account = account.into();
        match self.memory.get(&(Arc::clone(&account), view)) {
            Some(board) => Ok(board),
            None => self.turn_of(views, &account).await.board(view).await,
        }
    }

    /// The board as it is this moment, if it is in memory: for whoever decides something by one that they read a moment ago.
    pub fn here(&self, account: &str, view: View) -> Option<Arc<Board>> {
        self.memory.get(&(account.into(), view))
    }

    /// The boards of an account for as long as it takes to change them.
    pub async fn turn(&self, account: &Arc<str>) -> Answer<Turn<'_>> {
        let Place::Accounts(views) = &self.place else { return Err(Refusal::impossible("on a hub without accounts nobody sends a board")) };
        Ok(self.turn_of(views, account).await)
    }

    async fn turn_of<'a>(&'a self, views: &'a Arc<Views>, account: &Arc<str>) -> Turn<'a> {
        let turn = {
            let mut turns = self.turns.lock().unwrap_or_else(PoisonError::into_inner);
            turns.retain(|_, turn| turn.strong_count() > 0);
            let turn = turns.get(account).and_then(Weak::upgrade).unwrap_or_default();
            turns.insert(Arc::clone(account), Arc::downgrade(&turn));
            turn
        };
        Turn { _alone: turn.lock_owned().await, shelf: self, views, account: Arc::clone(account) }
    }

    pub fn forget(&self, account: &Arc<str>) {
        self.memory.forget(account);
    }

    /// Removes what boards that were replaced left on the disk, and gives what boards have in common one place there. It
    /// takes nothing that a board still has, whatever else goes on.
    pub async fn tidy(&self) -> Answer<()> {
        let Place::Accounts(views) = &self.place else { return Ok(()) };
        let shares = match self.shares.get() {
            Some(shares) => *shares,
            None => {
                let why = on(views, Views::cannot_share).await?;
                if let Some(why) = &why {
                    self.log.warn("snapshots.no-links", &[("why", why), ("so", &"every board keeps its own copies on this disk")]);
                }
                *self.shares.get_or_init(|| why.is_none())
            }
        };
        let (mut leftovers, mut shared, mut kept, mut removed, mut bytes) = (0, 0, 0, 0, 0);
        for account in on(views, Views::accounts).await? {
            let turn = self.turn_of(views, &account.as_str().into()).await;
            let of = account.clone();
            match on(views, move |views| views.tidy(&of, shares)).await {
                Ok(tidied) => {
                    leftovers += tidied.leftovers;
                    shared += tidied.shared;
                    for sha256 in tidied.repaired {
                        self.log.warn("snapshots.store-repaired", &[("copy", &sha256)]);
                    }
                }
                // The others do not wait for it.
                Err(fault) => self.log.warn("snapshots.tidy-failed", &[("account", &account), ("error", &fault)]),
            }
            drop(turn);
        }
        // After the sharing, so that a copy which a board has just taken is not removed before.
        for shelf in 0..=u8::MAX {
            let swept = on(views, move |views| views.sweep(shelf)).await?;
            leftovers += swept.leftovers;
            kept += swept.kept;
            removed += swept.removed;
            bytes += swept.removed_bytes;
        }
        if leftovers + shared + removed > 0 {
            self.log.info("snapshots.collected", &[("removed", &removed), ("bytes", &bytes), ("leftovers", &leftovers), ("shared", &shared), ("store", &kept)]);
        }
        Ok(())
    }
}

/// Files are read and written beside the threads that answer.
async fn on<T: Send + 'static>(views: &Arc<Views>, work: impl FnOnce(&Views) -> anyhow::Result<T> + Send + 'static) -> Answer<T> {
    let views = Arc::clone(views);
    aside(move || work(&views).map_err(|error| Refusal::broken(Fault(error)))).await
}

/// The two views of one account, for nobody else as long as this is there.
pub(crate) struct Turn<'a> {
    shelf: &'a Shelf,
    views: &'a Arc<Views>,
    account: Arc<str>,
    _alone: OwnedMutexGuard<()>,
}

impl Turn<'_> {
    pub async fn board(&self, view: View) -> Answer<Arc<Board>> {
        let key = (Arc::clone(&self.account), view);
        // Somebody else had the same wish while this one waited.
        if let Some(board) = self.shelf.memory.get(&key) {
            return Ok(board);
        }
        let (memory, log) = (self.shelf.memory.clone(), self.shelf.log.clone());
        on(self.views, move |views| {
            let stored = views.read(&key.0, view)?;
            stored.as_ref().inspect(|stored| tell_damage(stored, &key.0, view, &log));
            let board = read::stored(stored, &memory);
            memory.put(key, &board);
            Ok(board)
        })
        .await
    }

    /// What a view takes on the disk.
    pub async fn size(&self, view: View) -> Answer<u64> {
        let account = Arc::clone(&self.account);
        on(self.views, move |views| views.size(&account, view)).await
    }

    /// Puts a board in the place of a view, whole or not at all. `last` is asked in the step that does it, once everything
    /// is on the disk and nobody sees any of it: the board as it will be. When that refuses, nothing has changed.
    pub async fn put(&self, kit: &Kit, view: View, upload: Upload, last: impl FnOnce(&Everyone<'_>, &Arc<Board>) -> Answer<()> + Send + 'static) -> Answer<()> {
        let key = (Arc::clone(&self.account), view);
        let (memory, now) = (self.shelf.memory.clone(), kit.clock.now());
        let (new, board) = on(self.views, {
            let key = key.clone();
            move |views| write(views, &key.0, view, upload, now, &memory)
        })
        .await?;
        let memory = self.shelf.memory.clone();
        let replaced = kit.change_all(move |everyone| {
            last(everyone, &board)?;
            let replaced = new.put_in_place().map_err(Refusal::broken)?;
            memory.put(key, &board);
            Ok(replaced)
        });
        let replaced = replaced.await?;
        // The new one is there, whether or not the old one can be removed: that is tried again later.
        if let Err(fault) = aside(move || replaced.remove().map_err(Refusal::broken)).await {
            self.shelf.log.warn("snapshots.replaced-left", &[("account", &self.account), ("error", &fault)]);
        }
        Ok(())
    }
}

fn write(views: &Views, account: &str, view: View, upload: Upload, now: Time, memory: &Memory) -> anyhow::Result<(NewView, Arc<Board>)> {
    let head = upload.head(now)?;
    let folders = upload.files.keys().filter_map(|path| if let Path::Tile(tile, _) = path { Some(tile.clone()) } else { None }).collect();
    let (paths, files): (Vec<_>, Vec<_>) = upload.files.into_iter().map(|(path, text)| (path.clone(), File { path: path.to_string(), text })).unzip();
    let new = views.write(account, view, &head, &files)?;
    let texts = paths.into_iter().zip(files).zip(new.files()).map(|((path, file), (_, recorded))| (path, memory.page(file.text, recorded.sha256.clone())));
    let files = Files { texts: texts.collect(), folders, problems: upload.problems, ..Files::default() };
    Ok((new, read::board(Ok(files), memory)))
}

fn tell_damage(stored: &Stored, account: &str, view: View, log: &Log) {
    let damaged: Vec<_> = stored.files.iter().filter(|file| file.text.is_none()).map(|file| file.path.as_str()).collect();
    let what = match &stored.unrecorded {
        Some(why) => why.clone(),
        None if damaged.is_empty() => return,
        None => damaged.join(", "),
    };
    log.warn("snapshots.damaged", &[("account", &account), ("view", &view), ("what", &what), ("so", &"it is served without them until the next upload")]);
}

//! Where the boards are kept: on the disk, and those that were asked for last in memory.

use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use tilee_history::History;
use tilee_kit::{Answer, Everyone, Kit, Log, Refusal, Time, Turns};
use tilee_rules::snapshot::Path;
use tilee_views::{File, NewView, Stored, Swept, View, Views};

use crate::board::{Board, Files};
use crate::memory::Memory;
use crate::texts::Texts;
use crate::upload::Upload;
use crate::{Both, aside, fault, read};

pub(crate) struct Shelf {
    place: Place,
    memory: Memory,
    log: Log,
    /// The files of an account come one read or write after another: its two views share them.
    turns: Turns,
    /// Whether it was said that boards share nothing on this disk.
    shares: OnceLock<bool>,
}

enum Place {
    /// The one board of a hub without accounts is what this folder has now.
    Folder(PathBuf),
    Accounts(Arc<Views>),
}

impl Shelf {
    /// `most`: how much memory the boards may take that were asked for last.
    pub fn of_accounts(kit: &Kit, most: usize) -> Self {
        Self::at(Place::Accounts(Arc::new(Views::new(&kit.settings.data_dir))), kit, most)
    }

    pub fn of_folder(folder: PathBuf, kit: &Kit) -> Self {
        Self::at(Place::Folder(folder), kit, 0)
    }

    fn at(place: Place, kit: &Kit, most: usize) -> Self {
        Self { place, memory: Memory::new(most, &kit.numbers), log: kit.log.clone(), turns: Turns::default(), shares: OnceLock::new() }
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

    /// The board as it is this moment, if it is in memory.
    pub fn here(&self, account: &str, view: View) -> Option<Arc<Board>> {
        self.memory.get(&(account.into(), view))
    }

    /// The boards of an account for as long as it takes to change them.
    pub async fn turn(&self, account: &Arc<str>) -> Answer<Turn<'_>> {
        let Place::Accounts(views) = &self.place else { return Err(Refusal::impossible("on a hub without accounts nobody sends a board")) };
        Ok(self.turn_of(views, account).await)
    }

    async fn turn_of<'a>(&'a self, views: &'a Arc<Views>, account: &Arc<str>) -> Turn<'a> {
        Turn { _alone: self.turns.at(account).await, shelf: self, views, account: Arc::clone(account) }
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
        let (mut leftovers, mut shared) = (0, 0);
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
                Err(fault) => self.log.warn("snapshots.tidy-failed", &[("account", &format_args!("@{account}")), ("error", &fault)]),
            }
            drop(turn);
        }
        // After the sharing, so that a copy which a board has just taken is not removed before.
        let Swept { kept, removed, removed_bytes, leftovers: unshared } = sweep(views).await?;
        leftovers += unshared;
        if leftovers + shared + removed > 0 {
            self.log.info("snapshots.collected", &[("removed", &removed), ("bytes", &removed_bytes), ("leftovers", &leftovers), ("shared", &shared), ("store", &kept)]);
        }
        Ok(())
    }
}

/// Removes the files that boards had in common and that none has any more.
pub(crate) async fn sweep(views: &Arc<Views>) -> Answer<Swept> {
    let mut all = Swept::default();
    for shelf in 0..=u8::MAX {
        let Swept { kept, removed, removed_bytes, leftovers } = on(views, move |views| views.sweep(shelf)).await?;
        all.kept += kept;
        all.removed += removed;
        all.removed_bytes += removed_bytes;
        all.leftovers += leftovers;
    }
    Ok(all)
}

/// Files are read and written beside the threads that answer.
pub(crate) async fn on<T: Send + 'static>(views: &Arc<Views>, work: impl FnOnce(&Views) -> anyhow::Result<T> + Send + 'static) -> Answer<T> {
    let views = Arc::clone(views);
    aside(move || work(&views).map_err(fault)).await
}

/// The two views of one account, for nobody else as long as this is there.
pub(crate) struct Turn<'a> {
    pub account: Arc<str>,
    shelf: &'a Shelf,
    views: &'a Arc<Views>,
    _alone: tilee_kit::Turn,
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

    pub async fn boards(&self) -> Answer<Both<Arc<Board>>> {
        Ok(Both { draft: self.board(View::Draft).await?, published: self.board(View::Published).await? })
    }

    /// The files of a board that the hub keeps itself, to be changed; `None` for a view that was never stored.
    pub async fn texts(&self, history: &Arc<History>) -> Answer<Both<Option<Texts>>> {
        let (account, history, log) = (Arc::clone(&self.account), Arc::clone(history), self.shelf.log.clone());
        on(self.views, move |views| Both::read(views, &history, &account, &log)).await
    }

    /// A view with these files in the place of its own. What was said of it when it was sent stays.
    pub async fn instead(&self, view: View, texts: &Texts) -> Answer<Upload> {
        let account = Arc::clone(&self.account);
        let stored = on(self.views, move |views| views.read(&account, view)).await?;
        let (commit, problems) = stored.map(|stored| (stored.commit, read::reported(stored.problems.as_deref()))).unwrap_or_default();
        Ok(Upload { commit, problems, ..Upload::of(texts, "")? })
    }

    /// What a view takes on the disk.
    pub async fn size(&self, view: View) -> Answer<u64> {
        let account = Arc::clone(&self.account);
        on(self.views, move |views| views.size(&account, view)).await
    }

    /// Puts boards in the place of views, whole or not at all, and all of them in one step. `last` is asked in that step, once
    /// everything is on the disk and nobody sees any of it: it is given the views as they will be. When it says `None` or
    /// refuses, nothing has changed.
    pub async fn put<T: Send + 'static>(
        &self,
        kit: &Kit,
        new: Vec<(View, Upload)>,
        last: impl FnOnce(&Everyone<'_>, Vec<(View, Arc<Board>)>) -> Answer<Option<T>> + Send + 'static,
    ) -> Answer<Option<T>> {
        let (account, memory, now) = (Arc::clone(&self.account), self.shelf.memory.clone(), kit.clock.now());
        let written = on(self.views, move |views| {
            let mut written: Vec<(View, (NewView, Arc<Board>))> = Vec::with_capacity(new.len());
            for (view, upload) in new {
                let beside = written.last().map(|(_, (other, _))| other);
                let new = write(views, &account, (view, upload), beside, now, &memory)?;
                written.push((view, new));
            }
            Ok(written)
        });
        let written = written.await?;
        let (account, memory) = (Arc::clone(&self.account), self.shelf.memory.clone());
        let step = kit.change_all(move |everyone| {
            let Some(said) = last(everyone, written.iter().map(|(view, (_, board))| (*view, Arc::clone(board))).collect())? else { return Ok(None) };
            let (mut replaced, mut failed) = (Vec::new(), None);
            for (view, (new, board)) in written {
                match new.put_in_place() {
                    Ok(old) => replaced.push(old),
                    // Nothing is in its place yet, and so nothing of this step stays.
                    Err(error) if replaced.is_empty() => return Err(Refusal::broken(error)),
                    // What this step noted of the first view belongs to it.
                    Err(error) => {
                        failed = Some(error);
                        break;
                    }
                }
                memory.put((Arc::clone(&account), view), &board);
            }
            Ok(Some((said, replaced, failed)))
        });
        let Some((said, replaced, failed)) = step.await? else { return Ok(None) };
        // The new ones are there, whether or not the old ones can be removed: that is tried again later.
        let removed = aside(move || replaced.into_iter().try_for_each(|old| old.remove()).map_err(Refusal::broken));
        if let Err(fault) = removed.await {
            self.shelf.log.warn("snapshots.replaced-left", &[("account", &format_args!("@{}", self.account)), ("error", &fault)]);
        }
        failed.map_or(Ok(Some(said)), |error| Err(Refusal::broken(error)))
    }
}

fn write(views: &Views, account: &str, (view, upload): (View, Upload), beside: Option<&NewView>, now: Time, memory: &Memory) -> anyhow::Result<(NewView, Arc<Board>)> {
    let head = upload.head(now)?;
    let folders = upload.files.keys().filter_map(|path| if let Path::Tile(tile, _) = path { Some(tile.clone()) } else { None }).collect();
    let (paths, files): (Vec<_>, Vec<_>) = upload.files.into_iter().map(|(path, text)| (path.clone(), File { path: path.to_string(), text })).unzip();
    let new = views.write(account, view, &head, &files, beside)?;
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
    log.warn("snapshots.damaged", &[("account", &format_args!("@{account}")), ("view", &view), ("what", &what), ("so", &"it is served without them until the next upload")]);
}

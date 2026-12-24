//! Where the boards are kept: on the disk, and those that were asked for last in memory.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path as FilePath, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};

use tilee_disk::{dir_is_real, regular_file, sha256};
use tilee_kit::{Answer, Refusal};
use tilee_rules::names::TileName;
use tilee_rules::snapshot::{FILE_MAX_BYTES, Path, TileFile};
use tilee_views::{View, Views};
use tokio::sync::Mutex as Turn;

use crate::board::{Board, File};

pub(crate) struct Shelf {
    place: Place,
    memory: Arc<Mutex<Memory>>,
    turns: Mutex<HashMap<Arc<str>, Weak<Turn<()>>>>,
}

enum Place {
    /// The one board of a hub without accounts is what this folder has now.
    Folder(PathBuf),
    Accounts(Arc<Views>),
}

/// The files of an account come one read or write after another: its two views share them.
impl Shelf {
    pub fn of_accounts(data: &FilePath, most: usize) -> Self {
        Self::at(Place::Accounts(Arc::new(Views::new(data))), most)
    }

    pub fn of_folder(folder: PathBuf) -> Self {
        Self::at(Place::Folder(folder), 0)
    }

    fn at(place: Place, most: usize) -> Self {
        let memory = Memory { most, held: Arc::default(), pages: HashMap::new(), boards: HashMap::new(), kept: HashMap::new(), order: BTreeMap::new(), asked: 0 };
        Self { place, memory: Arc::new(Mutex::new(memory)), turns: Mutex::default() }
    }

    /// The board as it is now. One that was never sent has no tiles.
    pub async fn board(&self, account: &Arc<str>, view: View) -> Answer<Arc<Board>> {
        let views = match &self.place {
            Place::Folder(folder) => {
                let (folder, memory) = (folder.clone(), Arc::clone(&self.memory));
                return aside(move || Ok(read_folder(&folder, &memory))).await;
            }
            Place::Accounts(views) => Arc::clone(views),
        };
        let key = (Arc::clone(account), view);
        if let Some(board) = self.memory().get(&key) {
            return Ok(board);
        }
        let _turn = self.turn(account).await;
        // Somebody else had the same wish.
        if let Some(board) = self.memory().get(&key) {
            return Ok(board);
        }
        let memory = Arc::clone(&self.memory);
        aside(move || {
            let stored = views.read(&key.0, key.1).map_err(|error| Refusal::broken(Unread(error)))?;
            let mut files = BTreeMap::new();
            let mut folders = BTreeSet::new();
            for file in stored.into_iter().flat_map(|stored| stored.files) {
                let Some(path) = Path::read(&file.path) else { continue };
                if let Path::Tile(tile, _) = &path {
                    folders.insert(tile.clone());
                }
                if let Some(text) = file.text {
                    files.insert(path, page(&memory, text, file.recorded.sha256));
                }
            }
            let board = Arc::new(Board::of(&files, folders, |bytes| lock(&memory).weigh(bytes)));
            lock(&memory).put(key, &board);
            Ok(board)
        })
        .await
    }

    /// The board as it is this moment, if it is in memory: for whoever decides something by one that they read a moment ago.
    pub fn here(&self, account: &Arc<str>, view: View) -> Option<Arc<Board>> {
        self.memory().boards.get(&(Arc::clone(account), view))?.upgrade()
    }

    pub fn forget(&self, account: &Arc<str>) {
        let mut memory = self.memory();
        for view in View::BOTH {
            memory.remove(&(Arc::clone(account), view));
        }
    }

    fn memory(&self) -> MutexGuard<'_, Memory> {
        lock(&self.memory)
    }

    async fn turn(&self, account: &Arc<str>) -> tokio::sync::OwnedMutexGuard<()> {
        let turn = {
            let mut turns = self.turns.lock().unwrap_or_else(PoisonError::into_inner);
            turns.retain(|_, turn| turn.strong_count() > 0);
            let turn = turns.get(account).and_then(Weak::upgrade).unwrap_or_default();
            turns.insert(Arc::clone(account), Arc::downgrade(&turn));
            turn
        };
        turn.lock_owned().await
    }
}

/// Files are read beside the threads that answer.
async fn aside<T: Send + 'static>(work: impl FnOnce() -> Answer<T> + Send + 'static) -> Answer<T> {
    tokio::task::spawn_blocking(work).await.unwrap_or_else(|error| Err(Refusal::broken(error)))
}

#[derive(Debug, thiserror::Error)]
#[error("a board cannot be read: {0:#}")]
struct Unread(anyhow::Error);

/// What the folder of a workspace has of a board. A link in it leads nowhere.
fn read_folder(folder: &FilePath, memory: &Mutex<Memory>) -> Arc<Board> {
    let read = |path: &Path| {
        let (file, meta) = regular_file(folder, &path.to_string())?;
        let text = (meta.len() <= FILE_MAX_BYTES as u64).then(|| std::fs::read_to_string(file).ok())??;
        let sha256 = sha256(text.as_bytes());
        Some(page(memory, text, sha256))
    };
    let tiles = folder.join("widgets");
    let names = tilee_disk::names(&tiles).unwrap_or_default();
    let folders: BTreeSet<TileName> = names.iter().filter(|name| dir_is_real(&tiles.join(name))).filter_map(|name| name.as_str().try_into().ok()).collect();
    let paths = [Path::Board, Path::Theme].into_iter().chain(folders.iter().flat_map(|name| {
        [Path::Tile(name.clone(), TileFile::Manifest), Path::Tile(name.clone(), TileFile::Page), Path::Playbook(name.clone())]
    }));
    let files = paths.filter_map(|path| Some((read(&path)?, path))).map(|(file, path)| (path, file)).collect();
    Arc::new(Board::of(&files, folders, |bytes| lock(memory).weigh(bytes)))
}

fn page(memory: &Mutex<Memory>, text: String, sha256: String) -> File {
    lock(memory).page(text, sha256)
}

fn lock(memory: &Mutex<Memory>) -> MutexGuard<'_, Memory> {
    memory.lock().unwrap_or_else(PoisonError::into_inner)
}

type Key = (Arc<str>, View);

/// The boards in memory. What takes the most in them are the tiles' pages, and many boards have the same: such a page
/// is here once.
struct Memory {
    /// How much they may take, in bytes.
    most: usize,
    held: Arc<AtomicUsize>,
    pages: HashMap<String, Weak<Page>>,
    /// The boards as they are now, also one that is not kept any more while somebody still has it.
    boards: HashMap<Key, Weak<Board>>,
    /// Those that are kept, with when each was asked for last.
    kept: HashMap<Key, (u64, Arc<Board>)>,
    order: BTreeMap<u64, Key>,
    asked: u64,
}

/// What something takes in memory, counted until it is let go.
pub(crate) struct Weight {
    bytes: usize,
    of: Arc<AtomicUsize>,
}

impl Drop for Weight {
    fn drop(&mut self) {
        self.of.fetch_sub(self.bytes, Ordering::Relaxed);
    }
}

/// A text of a board's file.
pub(crate) struct Page {
    text: Box<str>,
    sha256: String,
    _weight: Weight,
}

impl Page {
    pub fn text(&self) -> &str {
        &self.text
    }

    pub fn sha256(&self) -> &str {
        &self.sha256
    }
}

/// What a board or a page takes besides its texts, about.
const BESIDES: usize = 1024;

impl Memory {
    fn weigh(&self, bytes: usize) -> Weight {
        let bytes = bytes + BESIDES;
        self.held.fetch_add(bytes, Ordering::Relaxed);
        Weight { bytes, of: Arc::clone(&self.held) }
    }

    fn page(&mut self, text: String, sha256: String) -> Arc<Page> {
        if let Some(page) = self.pages.get(&sha256).and_then(Weak::upgrade) {
            return page;
        }
        let page = Arc::new(Page { _weight: self.weigh(text.len()), text: text.into(), sha256: sha256.clone() });
        self.pages.insert(sha256, Arc::downgrade(&page));
        page
    }

    fn get(&mut self, key: &Key) -> Option<Arc<Board>> {
        let board = self.boards.get(key)?.upgrade()?;
        self.keep(key.clone(), &board);
        Some(board)
    }

    fn put(&mut self, key: Key, board: &Arc<Board>) {
        self.boards.insert(key.clone(), Arc::downgrade(board));
        self.keep(key, board);
        while self.held.load(Ordering::Relaxed) > self.most && self.order.len() > 1 {
            let Some((_, oldest)) = self.order.pop_first() else { break };
            self.kept.remove(&oldest);
        }
        // What nobody has any more leaves its name behind.
        if self.boards.len() > 2 * self.kept.len() + 100 {
            self.boards.retain(|_, board| board.strong_count() > 0);
        }
        if self.pages.len() > 100 * self.kept.len() + 1000 {
            self.pages.retain(|_, page| page.strong_count() > 0);
        }
    }

    fn keep(&mut self, key: Key, board: &Arc<Board>) {
        self.asked += 1;
        self.order.insert(self.asked, key.clone());
        if let Some((before, _)) = self.kept.insert(key, (self.asked, Arc::clone(board))) {
            self.order.remove(&before);
        }
    }

    fn remove(&mut self, key: &Key) {
        self.boards.remove(key);
        if let Some((asked, _)) = self.kept.remove(key) {
            self.order.remove(&asked);
        }
    }
}

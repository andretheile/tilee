//! Where the boards are kept: on the disk, and those that were asked for last in memory.

use std::collections::{BTreeMap, HashMap};
use std::io;
use std::iter;
use std::path::{Path as FilePath, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};

use serde::Deserialize;
use tilee_disk::{dir_is_real, sha256};
use tilee_kit::{Answer, Refusal};
use tilee_rules::names::TileName;
use tilee_rules::problems::{Level, Problem};
use tilee_rules::said::Sentence;
use tilee_rules::say;
use tilee_rules::snapshot::{Path, TileFile};
use tilee_views::{Stored, StoredFile, View, Views};
use tokio::sync::Mutex as Turn;

use crate::board::{Board, Files};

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
    pub async fn board(&self, account: &str, view: View) -> Answer<Arc<Board>> {
        let views = match &self.place {
            Place::Folder(folder) => {
                let (folder, memory) = (folder.clone(), Arc::clone(&self.memory));
                return aside(move || Ok(board_of(of_folder(&folder, &memory), &memory))).await;
            }
            Place::Accounts(views) => Arc::clone(views),
        };
        let key: Key = (account.into(), view);
        if let Some(board) = self.memory().get(&key) {
            return Ok(board);
        }
        let _turn = self.turn(&key.0).await;
        // Somebody else had the same wish.
        if let Some(board) = self.memory().get(&key) {
            return Ok(board);
        }
        let memory = Arc::clone(&self.memory);
        aside(move || {
            let stored = views.read(&key.0, key.1).map_err(|error| Refusal::broken(Unread(error)))?;
            let files = stored.map_or_else(|| Err(vec![problem(Level::Warning, ".", say!("problem.no_snapshot"))]), |stored| of_stored(stored, &memory));
            let board = board_of(files, &memory);
            lock(&memory).put(key, &board);
            Ok(board)
        })
        .await
    }

    /// The board as it is this moment, if it is in memory: for whoever decides something by one that they read a moment ago.
    pub fn here(&self, account: &str, view: View) -> Option<Arc<Board>> {
        self.memory().boards.get(&(account.into(), view))?.upgrade()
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

/// What was read, or why nothing could be.
type Read = Result<Files, Vec<Problem>>;

fn board_of(files: Read, memory: &Mutex<Memory>) -> Arc<Board> {
    let weigh = |bytes| lock(memory).weigh(bytes);
    Arc::new(files.map_or_else(|problems| Board::without_files(problems, weigh), |files| Board::of(files, weigh)))
}

fn problem(level: Level, file: &str, what: Sentence) -> Problem {
    Problem { level, file: file.to_owned(), message: what.text, message_said: what.said }
}

fn of_stored(stored: Stored, memory: &Mutex<Memory>) -> Read {
    let damaged = |path: &str| problem(Level::Error, path, say!("problem.damaged"));
    let reported = reported(stored.problems.as_deref());
    // Nobody can say what the folder should hold, so nothing in it is shown.
    if stored.unrecorded.is_some() {
        return Err(iter::once(damaged(".snapshot.json")).chain(reported).collect());
    }
    let mut files = Files::default();
    for StoredFile { path, recorded, text } in stored.files {
        let Some(read) = Path::read(&path) else { continue };
        if let Path::Tile(tile, _) = &read {
            files.folders.insert(tile.clone());
        }
        match text {
            Some(text) => _ = files.texts.insert(read, page(memory, text, recorded.sha256)),
            None => files.problems.push(damaged(&path)),
        }
    }
    files.problems.extend(reported);
    Ok(files)
}

/// What the workspace said was wrong when it sent the board, such as a file that it had to leave out.
fn reported(problems: Option<&str>) -> Vec<Problem> {
    #[derive(Deserialize)]
    struct Reported {
        level: String,
        file: String,
        message: String,
    }
    let reported: Vec<Reported> = problems.and_then(|problems| serde_json::from_str(problems).ok()).unwrap_or_default();
    let level = |level: &str| if level == "error" { Level::Error } else { Level::Warning };
    reported.into_iter().map(|Reported { level: how, file, message }| Problem { level: level(&how), file, message, message_said: None }).collect()
}

/// What the folder of a workspace has of a board.
fn of_folder(folder: &FilePath, memory: &Mutex<Memory>) -> Read {
    let root = folder.canonicalize().map_err(|_| {
        let message = format!("workspace directory not found: {} (run \"pnpm dev:init\" to create one)", folder.display());
        vec![problem(Level::Error, ".", Sentence::plain(message))]
    })?;
    let mut files = Files::default();
    let mut paths = vec![Path::Board, Path::Theme];
    let tiles = root.join("widgets");
    for name in tilee_disk::names(&tiles).unwrap_or_default().into_iter().filter(|name| !name.starts_with('.') && dir_is_real(&tiles.join(name))) {
        let Ok(tile) = TileName::try_from(name.as_str()) else {
            files.problems.push(problem(Level::Error, &format!("widgets/{name}"), say!("problem.widget_name")));
            continue;
        };
        paths.extend([Path::Tile(tile.clone(), TileFile::Manifest), Path::Tile(tile.clone(), TileFile::Page), Path::Playbook(tile.clone())]);
        files.folders.insert(tile);
    }
    for path in paths {
        match read_inside(&root, &path.to_string()) {
            Ok(Some(text)) => {
                let sha256 = sha256(text.as_bytes());
                files.texts.insert(path, page(memory, text, sha256));
            }
            Ok(None) => {}
            Err(why) => _ = files.unread.insert(path, why),
        }
    }
    Ok(files)
}

/// The text of a file below `root`, `None` where there is none. A link may lead to another file in there, and never out
/// of it.
fn read_inside(root: &FilePath, path: &str) -> Result<Option<String>, Sentence> {
    let plain = |error: io::Error| Sentence::plain(error.to_string());
    let Some(file) = tilee_disk::unless_gone(root.join(path).canonicalize().map(Some), None).map_err(plain)? else { return Ok(None) };
    if !file.starts_with(root) {
        return Err(Sentence::plain("links to a file outside the workspace"));
    }
    if !file.is_file() {
        return Err(say!("problem.not_a_file"));
    }
    let bytes = tilee_disk::unless_gone(std::fs::read(file).map(Some), None).map_err(plain)?;
    Ok(bytes.map(|bytes| String::from_utf8_lossy(&bytes).into_owned()))
}

fn page(memory: &Mutex<Memory>, text: String, sha256: String) -> Arc<Page> {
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

#[cfg(test)]
mod tests {
    use super::*;

    const DESCRIBED: &str = r#"{ "version": 1, "title": "T" }"#;

    /// A board of one tile, whose page is this text a thousand times.
    fn board(memory: &Mutex<Memory>, account: &str, text: &str) -> Arc<Board> {
        let text = text.repeat(1000);
        let tile: TileName = "todo".try_into().unwrap();
        let mut files = Files::default();
        files.folders.insert(tile.clone());
        let sha256 = sha256(text.as_bytes());
        files.texts.insert(Path::Tile(tile.clone(), TileFile::Page), page(memory, text, sha256));
        files.texts.insert(Path::Tile(tile, TileFile::Manifest), page(memory, DESCRIBED.into(), "-".into()));
        let board = board_of(Ok(files), memory);
        lock(memory).put((account.into(), View::Draft), &board);
        board
    }

    #[test]
    fn memory_has_the_boards_asked_for_last_and_a_page_once() {
        const BOARD: usize = BESIDES + DESCRIBED.len();
        const PAGE: usize = BESIDES + 2000;
        // Room for four boards and two pages.
        let shelf = Shelf::of_accounts(FilePath::new("/none"), 4 * BOARD + 2 * PAGE);
        let memory = &shelf.memory;
        for account in ["a", "b", "c"] {
            board(memory, account, "xy");
        }
        assert_eq!(lock(memory).held.load(Ordering::Relaxed), 3 * BOARD + PAGE);
        assert!(shelf.here("a", View::Draft).is_some());
        lock(memory).get(&("a".into(), View::Draft));
        let held = board(memory, "d", "ab");
        board(memory, "e", "cd");
        // The third page is one too many: the boards go that nobody asked for since.
        let there: Vec<_> = ["a", "b", "c", "d", "e"].into_iter().filter(|account| shelf.here(account, View::Draft).is_some()).collect();
        assert_eq!(there, ["d", "e"]);
        shelf.forget(&"d".into());
        assert!(shelf.here("d", View::Draft).is_none());
        drop(held);
        assert_eq!(lock(memory).held.load(Ordering::Relaxed), BOARD + PAGE);
    }
}

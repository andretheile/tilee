//! The boards that were asked for last, in memory. What takes the most in them are the tiles' pages, and many boards have
//! the same: such a page is here once.

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};

use tilee_kit::numbers::{Count, Numbers};
use tilee_views::View;

use crate::board::Board;

/// Clones are the same memory.
#[derive(Clone)]
pub(crate) struct Memory(Arc<Mutex<Inner>>);

/// Whose board, and which of the two.
pub(crate) type Key = (Arc<str>, View);

struct Inner {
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
    /// How often one had to go for others.
    gone: Count,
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
    pub fn new(most: usize, numbers: &Numbers) -> Self {
        let held = Arc::new(AtomicUsize::new(0));
        let gone = numbers.count("tilee_snapshot_cache_evictions_total", "Total snapshot cache LRU evictions.");
        let inner = Inner { most, held: Arc::clone(&held), pages: HashMap::new(), boards: HashMap::new(), kept: HashMap::new(), order: BTreeMap::new(), asked: 0, gone };
        let this = Self(Arc::new(Mutex::new(inner)));
        numbers.level("tilee_snapshot_cache_entries", "Loaded user snapshot views currently held in the in-memory cache.", &this.0, |inner| {
            inner.lock().unwrap_or_else(PoisonError::into_inner).kept.len() as f64
        });
        numbers.level("tilee_snapshot_cache_bytes", "Estimated memory bytes held by the snapshot cache.", &held, |held| held.load(Ordering::Relaxed) as f64);
        this
    }

    pub(crate) fn weigh(&self, bytes: usize) -> Weight {
        self.inner().weigh(bytes)
    }

    /// A text with its hash, which is the same one for everybody who has it.
    pub fn page(&self, text: String, sha256: String) -> Arc<Page> {
        let mut inner = self.inner();
        if let Some(page) = inner.pages.get(&sha256).and_then(Weak::upgrade) {
            return page;
        }
        let page = Arc::new(Page { _weight: inner.weigh(text.len()), text: text.into(), sha256: sha256.clone() });
        inner.pages.insert(sha256, Arc::downgrade(&page));
        page
    }

    pub fn get(&self, key: &Key) -> Option<Arc<Board>> {
        let mut inner = self.inner();
        let board = inner.boards.get(key)?.upgrade()?;
        inner.keep(key.clone(), &board);
        Some(board)
    }

    /// The board is this one from now on.
    pub fn put(&self, key: Key, board: &Arc<Board>) {
        let mut inner = self.inner();
        inner.boards.insert(key.clone(), Arc::downgrade(board));
        inner.keep(key, board);
        while inner.held.load(Ordering::Relaxed) > inner.most && inner.order.len() > 1 {
            let Some((_, oldest)) = inner.order.pop_first() else { break };
            inner.kept.remove(&oldest);
            inner.gone.up();
        }
        // What nobody has any more leaves its name behind.
        if inner.boards.len() > 2 * inner.kept.len() + 100 {
            inner.boards.retain(|_, board| board.strong_count() > 0);
        }
        if inner.pages.len() > 100 * inner.kept.len() + 1000 {
            inner.pages.retain(|_, page| page.strong_count() > 0);
        }
    }

    pub fn forget(&self, account: &Arc<str>) {
        let mut inner = self.inner();
        for view in View::BOTH {
            let key = (Arc::clone(account), view);
            inner.boards.remove(&key);
            if let Some((asked, _)) = inner.kept.remove(&key) {
                inner.order.remove(&asked);
            }
        }
    }

    fn inner(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Inner {
    fn weigh(&self, bytes: usize) -> Weight {
        let bytes = bytes + BESIDES;
        self.held.fetch_add(bytes, Ordering::Relaxed);
        Weight { bytes, of: Arc::clone(&self.held) }
    }

    fn keep(&mut self, key: Key, board: &Arc<Board>) {
        self.asked += 1;
        self.order.insert(self.asked, key.clone());
        if let Some((before, _)) = self.kept.insert(key, (self.asked, Arc::clone(board))) {
            self.order.remove(&before);
        }
    }
}

#[cfg(test)]
mod tests {
    use tilee_disk::sha256;
    use tilee_kit::numbers::Value;
    use tilee_rules::names::TileName;
    use tilee_rules::snapshot::{Path, TileFile};

    use super::*;
    use crate::board::Files;

    const DESCRIBED: &str = r#"{ "version": 1, "title": "T" }"#;

    /// A board of one tile, whose page is this text a thousand times.
    fn board(memory: &Memory, account: &str, text: &str) -> Arc<Board> {
        let text = text.repeat(1000);
        let tile: TileName = "todo".try_into().unwrap();
        let mut files = Files::default();
        files.folders.insert(tile.clone());
        let sha256 = sha256(text.as_bytes());
        files.texts.insert(Path::Tile(tile.clone(), TileFile::Page), memory.page(text, sha256));
        files.texts.insert(Path::Tile(tile, TileFile::Manifest), memory.page(DESCRIBED.into(), "-".into()));
        let board = Arc::new(Board::of(files, |bytes| memory.weigh(bytes)));
        memory.put((account.into(), View::Draft), &board);
        board
    }

    #[test]
    fn has_the_boards_asked_for_last_and_a_page_once() {
        const BOARD: usize = BESIDES + DESCRIBED.len();
        const PAGE: usize = BESIDES + 2000;
        // Room for four boards and two pages.
        let numbers = Numbers::default();
        let memory = Memory::new(4 * BOARD + 2 * PAGE, &numbers);
        let held = || memory.inner().held.load(Ordering::Relaxed);
        for account in ["a", "b", "c"] {
            board(&memory, account, "xy");
        }
        assert_eq!(held(), 3 * BOARD + PAGE);
        assert!(memory.get(&("a".into(), View::Draft)).is_some());
        let last = board(&memory, "d", "ab");
        board(&memory, "e", "cd");
        // The third page is one too many: the boards go that nobody asked for since.
        let there: Vec<_> = ["a", "b", "c", "d", "e"].into_iter().filter(|account| memory.get(&((*account).into(), View::Draft)).is_some()).collect();
        assert_eq!(there, ["d", "e"]);
        let told: Vec<_> = numbers.read().into_iter().map(|reading| reading.values[0].1).collect();
        assert_eq!(told, [Value::Count(3), Value::Level(2.0), Value::Level(held() as f64)]);
        memory.forget(&"d".into());
        assert!(memory.get(&("d".into(), View::Draft)).is_none());
        drop(last);
        assert_eq!(held(), BOARD + PAGE);
    }
}

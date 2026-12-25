//! A store in a folder of its own, with a clock that stands.

#![allow(dead_code, reason = "each test program uses its own part of it")]

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use tempfile::TempDir;
use tilee_storage::tiles::{Kind, NewContents, NewProposal, NoteCopy, Written};
use tilee_storage::{Account, Clock, Forgotten, Options, Own, Person, Result, Store, Swept, Time};

/// What the clock shows until a test moves it.
pub const NOW: Time = Time(1_797_000_000_000);
pub const DAY: i64 = 24 * 60 * 60 * 1000;

pub struct Hub {
    pub store: Store,
    pub clock: Clock,
    pub folder: Arc<TempDir>,
}

impl Hub {
    pub fn new() -> Self {
        Self::with(|_| {})
    }

    /// One that keeps more or less than others do.
    pub fn with(limits: impl FnOnce(&mut Options)) -> Self {
        Self::of(Arc::new(tempfile::tempdir().unwrap()), limits)
    }

    /// A second store of the same folder is as one of another process.
    pub fn of(folder: Arc<TempDir>, limits: impl FnOnce(&mut Options)) -> Self {
        let mut options = Options { proposed_days: 7, ..Options::with(20_000_000) };
        limits(&mut options);
        let clock = Clock::new();
        clock.set(Some(NOW));
        Self { store: Store::new(folder.path(), &options, clock.clone()), clock, folder }
    }

    pub fn file(&self, account: &str) -> PathBuf {
        self.folder.path().join("users").join(account).join("data.sqlite")
    }

    /// How large the write-ahead log beside an account's file is.
    pub fn log(&self, account: &str) -> u64 {
        fs::metadata(self.file(account).with_file_name("data.sqlite-wal")).map_or(0, |log| log.len())
    }

    /// Whether the account's folder has this text anywhere in its bytes.
    pub fn has_bytes(&self, account: &str, text: &str) -> bool {
        let files = fs::read_dir(self.file(account).parent().unwrap()).unwrap();
        files.flatten().any(|file| fs::read(file.path()).unwrap().windows(text.len()).any(|bytes| bytes == text.as_bytes()))
    }

    pub fn looks<T: Send + 'static>(&self, account: &str, work: impl FnOnce(&Account<'_>) -> Result<T> + Send + 'static) -> T {
        self.store.look(account, work).wait().unwrap()
    }

    pub fn changes<T: Send + 'static>(&self, account: &str, work: impl FnOnce(&Own<'_>) -> Result<T> + Send + 'static) -> T {
        self.store.change(account, work).wait().unwrap()
    }

    pub fn contents(&self, account: &str, tile: &str) -> Option<String> {
        let tile = tile.to_owned();
        self.looks(account, move |account| account.contents(&tile)).map(|contents| contents.json)
    }

    /// How many bytes the account's contents take.
    pub fn used(&self, account: &str) -> i64 {
        self.looks(account, |account| account.size_of_contents())
    }

    pub fn write(&self, account: &str, tile: &str, contents: impl ToString) {
        self.write_as(account, tile, account, contents);
    }

    pub fn write_as(&self, account: &str, tile: &str, person: &str, contents: impl ToString) {
        let (new, json) = (by(tile, person), contents.to_string());
        assert!(matches!(self.changes(account, move |own| own.write_contents(&new, &json)), Written::Done { .. }));
    }

    pub fn propose(&self, account: &str, tile: &str) {
        let new = NewProposal {
            tile: tile.into(),
            base: None,
            before: None,
            from: "list.pdf".into(),
            run: "r1".into(),
            routine: None,
            conversation: "board".into(),
            data_version: None,
            read: None,
        };
        self.changes(account, move |own| own.propose(&new, "[]"));
    }

    pub fn show(&self, account: &str, words: &str) {
        let copy = NoteCopy { entry: "p1".into(), sha: "s1".into(), set: None, page: "Page".into(), words: words.into() };
        self.changes(account, move |own| own.set_shown(&[copy], &["p1 s1".into()]));
    }

    /// The pass over all files, this long after now.
    pub fn sweep(&self, later: i64) -> Result<Swept> {
        self.clock.set(Some(at(later)));
        let swept = self.store.sweep().wait();
        self.clock.set(Some(NOW));
        swept
    }

    pub fn forget(&self, person: &str, accounts: &[&str], everywhere: bool) -> Result<Forgotten> {
        let person = Person { id: person.into(), handle: person.into() };
        self.store.forget_person(person, accounts.iter().map(ToString::to_string), everywhere).wait()
    }

    pub fn close(&self) {
        self.store.close().wait().unwrap();
    }
}

/// A moment this many milliseconds after now.
pub fn at(later: i64) -> Time {
    Time(NOW.0 + later)
}

/// Contents that a person writes as a change of its own.
pub fn by(tile: &str, person: &str) -> NewContents {
    NewContents {
        tile: tile.into(),
        kind: Kind::Person,
        person: Some(person.into()),
        by: Some(person.into()),
        run: None,
        data_version: None,
        put_back: None,
        alone: true,
        base: None,
    }
}

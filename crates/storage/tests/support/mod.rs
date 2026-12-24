//! A store in a folder of its own, asked as the hub asks it.

#![allow(dead_code, reason = "each test program uses its own part of it")]

use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, mpsc};
use std::time::Duration;

use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_storage::{Asked, Clock, DueRecord, Forgotten, Options, Person, Result, Store, Swept, Time};

/// The time of every question that names no other.
pub const NOW: Time = Time(1_797_000_000_000);
pub const DAY: i64 = 24 * 60 * 60 * 1000;

pub struct Hub {
    pub store: Store,
    pub folder: Arc<TempDir>,
}

impl Hub {
    pub fn new() -> Self {
        Self::with(json!({}))
    }

    /// `budgets` may also have an option of the store's.
    pub fn with(budgets: Value) -> Self {
        Self::of(Arc::new(tempfile::tempdir().unwrap()), budgets)
    }

    /// A second store of the same folder is as one of another process.
    pub fn of(folder: Arc<TempDir>, mut budgets: Value) -> Self {
        let messages = budgets.as_object_mut().unwrap().remove("messagesPerConversation").unwrap_or(json!(500));
        let options = json!({ "dataLimit": 20_000_000, "earlierPerTile": 20, "earlierDays": 30, "proposedDays": 7, "messagesPerConversation": messages, "budgets": budgets });
        let options: Options = serde_json::from_value(options).unwrap();
        Self { store: Store::new(folder.path(), &options, Clock::new()), folder }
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

    pub fn asked(&self, account: &str, question: Value, contents: Option<String>) -> Asked {
        Asked { account: account.into(), stands: true, now: NOW, question: question.to_string(), contents }
    }

    pub fn try_ask(&self, asked: Asked) -> Result<(Value, Option<String>)> {
        wait(|done| self.store.ask(asked, done)).map(|answer| (serde_json::from_str(&answer.said).unwrap(), answer.contents))
    }

    pub fn ask(&self, account: &str, question: Value) -> Value {
        self.try_ask(self.asked(account, question, None)).unwrap().0
    }

    pub fn contents(&self, account: &str, tile: &str) -> Option<String> {
        self.try_ask(self.asked(account, tiles(json!({ "get": { "tile": tile } })), None)).unwrap().1
    }

    pub fn write(&self, account: &str, tile: &str, contents: impl ToString) {
        self.write_as(account, tile, account, contents);
    }

    pub fn write_as(&self, account: &str, tile: &str, person: &str, contents: impl ToString) {
        let written = self.try_ask(self.asked(account, write(tile, person), Some(contents.to_string()))).unwrap().0;
        assert_eq!(written["ok"], json!(true));
    }

    pub fn propose(&self, account: &str, tile: &str) {
        let question = tiles(json!({ "propose": {
            "tile": tile, "base": null, "before": null, "from": "list.pdf", "run": "r1", "routine": null, "conversation": "board", "dataVersion": null, "read": null,
        } }));
        self.try_ask(self.asked(account, question, Some("[]".into()))).unwrap();
    }

    pub fn show(&self, account: &str, words: &str) {
        self.ask(account, tiles(json!({ "setShown": { "copies": [{ "entry": "p1", "sha": "s1", "set": null, "page": "Page", "words": words }], "wanted": ["p1 s1"] } })));
    }

    pub fn sweep(&self, now: Time) -> Result<Swept> {
        wait(|done| self.store.sweep(now, done))
    }

    pub fn due(&self, kind: &str, until: Time) -> Vec<DueRecord> {
        wait(|done| self.store.due(kind.into(), until, NOW, done)).unwrap()
    }

    pub fn forget(&self, person: &str, accounts: &[&str], everywhere: bool) -> Result<Forgotten> {
        let person = Person { id: person.into(), handle: person.into() };
        wait(|done| self.store.forget_person(person, accounts.iter().map(ToString::to_string).collect(), everywhere, NOW, done))
    }

    pub fn close(&self) {
        wait(|done| self.store.close(done)).unwrap();
    }
}

/// A question about the tiles.
pub fn tiles(question: impl Into<Value>) -> Value {
    json!({ "tiles": question.into() })
}

/// The question that writes a tile's contents as a change of its own.
pub fn write(tile: &str, person: &str) -> Value {
    tiles(json!({ "write": { "tile": tile, "kind": "person", "person": person, "by": person, "run": null, "dataVersion": null, "putBack": null, "alone": true } }))
}

/// Waits for what is given to `done`.
pub fn wait<T: Send + 'static>(ask: impl FnOnce(Box<dyn FnOnce(Result<T>) + Send>)) -> Result<T> {
    let (done, answer) = mpsc::channel();
    ask(Box::new(move |given| done.send(given).unwrap()));
    answer.recv_timeout(Duration::from_secs(30)).expect("an answer")
}

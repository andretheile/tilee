//! What the store promises about its files, its threads and the passes over every account. What its
//! questions answer is tested through the hub (`hub/test/`), which asks them.

use std::fs;
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::Duration;

use rusqlite::Connection;
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_storage::{Asked, Error, Forgotten, LargeFile, Options, Person, Result, Swept, Tiles, Time};

/// The time of every question that names no other.
const NOW: Time = Time(1_797_000_000_000);
const DAY: i64 = 24 * 60 * 60 * 1000;

struct Store {
    tiles: Tiles,
    folder: TempDir,
}

impl Store {
    fn new() -> Self {
        Self::with(json!({}))
    }

    fn with(budgets: Value) -> Self {
        let folder = tempfile::tempdir().unwrap();
        let options = json!({ "dataLimit": 20_000_000, "earlierPerTile": 20, "earlierDays": 30, "proposedDays": 7, "budgets": budgets });
        let options: Options = serde_json::from_value(options).unwrap();
        Self { tiles: Tiles::new(folder.path(), &options), folder }
    }

    fn file(&self, account: &str) -> PathBuf {
        self.folder.path().join("users").join(account).join("data.sqlite")
    }

    /// How large the write-ahead log beside an account's file is.
    fn log(&self, account: &str) -> u64 {
        fs::metadata(self.file(account).with_file_name("data.sqlite-wal")).map_or(0, |log| log.len())
    }

    /// Whether the account's folder has this text anywhere in its bytes.
    fn has_bytes(&self, account: &str, text: &str) -> bool {
        let files = fs::read_dir(self.file(account).parent().unwrap()).unwrap();
        files.flatten().any(|file| fs::read(file.path()).unwrap().windows(text.len()).any(|bytes| bytes == text.as_bytes()))
    }

    fn asked(&self, account: &str, question: Value, contents: Option<String>) -> Asked {
        Asked { account: account.into(), stands: true, now: NOW, question: question.to_string(), contents }
    }

    fn try_ask(&self, asked: Asked) -> Result<(Value, Option<String>)> {
        wait(|done| self.tiles.ask(asked, done)).map(|answer| (serde_json::from_str(&answer.said).unwrap(), answer.contents))
    }

    fn ask(&self, account: &str, question: Value) -> Value {
        self.try_ask(self.asked(account, question, None)).unwrap().0
    }

    fn contents(&self, account: &str, tile: &str) -> Option<String> {
        self.try_ask(self.asked(account, json!({ "get": { "tile": tile } }), None)).unwrap().1
    }

    fn write(&self, account: &str, tile: &str, contents: impl ToString) {
        self.write_as(account, tile, account, contents);
    }

    fn write_as(&self, account: &str, tile: &str, person: &str, contents: impl ToString) {
        let written = self.try_ask(self.asked(account, write(tile, person), Some(contents.to_string()))).unwrap().0;
        assert_eq!(written["ok"], json!(true));
    }

    fn propose(&self, account: &str, tile: &str) {
        let question = json!({ "propose": {
            "tile": tile, "base": null, "before": null, "from": "list.pdf", "run": "r1", "routine": null, "conversation": "board", "dataVersion": null, "read": null,
        } });
        self.try_ask(self.asked(account, question, Some("[]".into()))).unwrap();
    }

    fn show(&self, account: &str, words: &str) {
        self.ask(account, json!({ "setShown": { "copies": [{ "entry": "p1", "sha": "s1", "set": null, "page": "Page", "words": words }], "wanted": ["p1 s1"] } }));
    }

    fn sweep(&self, now: Time) -> Result<Swept> {
        wait(|done| self.tiles.sweep(now, done))
    }

    fn forget(&self, person: &str, accounts: &[&str], everywhere: bool) -> Result<Forgotten> {
        let person = Person { id: person.into(), handle: person.into() };
        wait(|done| self.tiles.forget_person(person, accounts.iter().map(ToString::to_string).collect(), everywhere, NOW, done))
    }

    fn close(&self) {
        wait(|done| self.tiles.close(done)).unwrap();
    }
}

/// The question that writes a tile's contents as a change of its own.
fn write(tile: &str, person: &str) -> Value {
    json!({ "write": { "tile": tile, "kind": "person", "person": person, "by": person, "run": null, "dataVersion": null, "putBack": null, "alone": true } })
}

/// Waits for what is given to `done`.
fn wait<T: Send + 'static>(ask: impl FnOnce(Box<dyn FnOnce(Result<T>) + Send>)) -> Result<T> {
    let (done, answer) = mpsc::channel();
    ask(Box::new(move |given| done.send(given).unwrap()));
    answer.recv_timeout(Duration::from_secs(30)).expect("an answer")
}

#[test]
fn an_account_that_nobody_wrote_to_has_no_file() {
    let store = Store::new();
    assert_eq!(store.ask("anna", json!("hasData")), json!(false));
    assert_eq!(store.contents("anna", "todo"), None);
    assert_eq!(store.ask("anna", json!("scrub")), json!("done"));
    assert!(!store.folder.path().join("users").exists());
}

#[test]
fn a_deleted_account_reads_as_empty_and_gets_no_file_by_a_late_write() {
    let store = Store::new();
    store.write("anna", "todo", "[1]");
    let ask_gone = |question: Value, contents: Option<&str>| {
        let asked = Asked { stands: false, ..store.asked("anna", question, contents.map(Into::into)) };
        store.try_ask(asked).unwrap()
    };
    assert_eq!(ask_gone(json!({ "get": { "tile": "todo" } }), None), (json!(null), None));

    ask_gone(json!("forget"), None);
    assert!(!store.file("anna").exists() && store.log("anna") == 0);
    assert_eq!(ask_gone(write("todo", "anna"), Some("[2]")).0["ok"], json!(true));
    assert_eq!(ask_gone(json!("usage"), None).0, json!(0));
    assert!(!store.file("anna").exists());
}

#[test]
fn an_id_that_names_no_folder_is_refused() {
    let store = Store::new();
    for id in ["", "../anna", "a/b", ".", "Anna", "-anna", "anna\0", &"a".repeat(41)] {
        assert!(matches!(store.try_ask(store.asked(id, json!("usage"), None)), Err(Error::Account(_))), "{id:?}");
    }
    assert!(matches!(store.try_ask(store.asked("anna", json!("everything"), None)), Err(Error::Question(_))));
    assert_eq!(store.ask("482177305591043", json!("usage")), json!(0));
}

#[test]
fn what_is_asked_of_one_account_takes_effect_in_that_order() {
    let store = Store::new();
    let (told, heard) = mpsc::channel();
    for n in 0..300 {
        store.tiles.ask(store.asked("anna", write("todo", "anna"), Some(format!("[{n}]"))), |written| assert!(written.is_ok()));
        let told = told.clone();
        store.tiles.ask(store.asked("anna", json!({ "get": { "tile": "todo" } }), None), move |read| told.send((n, read.unwrap().contents)).unwrap());
    }
    drop(told);
    let read: Vec<_> = heard.iter().collect();
    assert_eq!(read, (0..300).map(|n| (n, Some(format!("[{n}]")))).collect::<Vec<_>>());
}

#[test]
fn of_many_files_those_used_last_stay_open_and_the_others_leave_no_log() {
    let store = Store::with(json!({ "openFiles": 8 }));
    let accounts: Vec<_> = (0..60).map(|n| format!("user{n}")).collect();
    for account in &accounts {
        store.write(account, "todo", format!("[\"{account}\"]"));
    }
    let open = accounts.iter().filter(|account| store.log(account) > 0).count();
    assert!((1..=8).contains(&open), "{open} files are open");
    assert!(store.log("user59") > 0);
    for account in &accounts {
        assert_eq!(store.contents(account, "todo"), Some(format!("[\"{account}\"]")));
    }
    store.close();
    assert_eq!(accounts.iter().filter(|account| store.log(account) > 0).count(), 0);
}

#[test]
fn a_file_and_its_log_take_little_more_than_the_rows_and_keep_nothing_deleted() {
    let store = Store::with(json!({ "earlier": 100_000 }));
    for n in 100..300 {
        store.write("anna", "todo", json!([n.to_string().repeat(6_000)]));
    }
    let (file, log) = (fs::metadata(store.file("anna")).unwrap().len(), store.log("anna"));
    assert!(file < 400_000 && log < 600_000, "{file} and {log} bytes");
    store.close();
    assert!(store.has_bytes("anna", "299299") && !store.has_bytes("anna", "101101"));
}

#[test]
fn a_file_of_another_form_is_refused_and_stays_as_it_is() {
    let store = Store::new();
    for (account, form) in [("older", "CREATE TABLE widget_data (name TEXT)"), ("newer", "PRAGMA user_version = 2")] {
        fs::create_dir_all(store.file(account).parent().unwrap()).unwrap();
        Connection::open(store.file(account)).unwrap().execute_batch(form).unwrap();
        let before = fs::read(store.file(account)).unwrap();
        let refused = store.try_ask(store.asked(account, json!("hasData"), None)).unwrap_err();
        assert!(matches!(refused, Error::OtherForm { .. }), "{refused}");
        assert!(refused.to_string().starts_with(&format!("users/{account}/data.sqlite has another form than this hub writes")), "{refused}");
        assert_eq!(fs::read(store.file(account)).unwrap(), before);
        assert_eq!(fs::read_dir(store.file(account).parent().unwrap()).unwrap().count(), 1);
    }
    // The passes leave them out, and what is no database at all.
    fs::create_dir_all(store.file("broken").parent().unwrap()).unwrap();
    fs::write(store.file("broken"), "no database, but long enough to be looked at as one: ".repeat(40)).unwrap();
    store.show("anna", "words");
    assert_eq!(store.sweep(NOW).unwrap(), Swept { gone: 0, showing: vec!["anna".into()] });
    assert_eq!(store.forget("bob", &[], true).unwrap(), Forgotten::default());
}

#[test]
fn a_panic_ends_what_it_happened_in_and_nothing_else() {
    let store = Store::new();
    store.write("anna", "todo", "[1]");
    // Whoever hears an answer does so on the account's thread.
    store.tiles.ask(store.asked("anna", json!("usage"), None), |_| panic!("made up by this test"));
    assert_eq!(store.contents("anna", "todo"), Some("[1]".into()));
    store.write("anna", "todo", "[2]");
    store.close();
}

#[test]
fn after_its_end_everything_has_an_error_for_an_answer() {
    let store = Store::new();
    store.write("anna", "todo", "[1]");
    let (told, heard) = mpsc::channel();
    for _ in 0..50 {
        let told = told.clone();
        store.tiles.ask(store.asked("anna", json!("usage"), None), move |usage| told.send(usage.is_ok()).unwrap());
    }
    drop(told);
    store.close();
    // What was asked before the end is answered.
    assert_eq!(heard.iter().filter(|answered| *answered).count(), 50);
    assert!(matches!(store.try_ask(store.asked("anna", json!("usage"), None)), Err(Error::Closed)));
    assert!(matches!(store.sweep(NOW), Err(Error::Closed)));
    assert!(matches!(store.forget("bob", &["anna"], false), Err(Error::Closed)));
    store.close();
}

#[test]
fn a_pass_deletes_what_was_kept_for_long_enough_and_tells_who_shows_something() {
    let store = Store::new();
    for account in ["anna", "bob"] {
        store.write(account, "todo", "[1]");
        store.write(account, "todo", "[2]");
        store.propose(account, "todo");
    }
    store.show("bob", "words");
    fs::create_dir_all(store.folder.path().join("users/without-a-file")).unwrap();
    assert_eq!(store.sweep(NOW).unwrap(), Swept { gone: 0, showing: vec!["bob".into()] });
    assert_eq!(store.sweep(Time(NOW.0 + 8 * DAY)).unwrap().gone, 2);
    assert_eq!(store.sweep(Time(NOW.0 + 31 * DAY)).unwrap().gone, 2);
    assert_eq!(store.contents("anna", "todo"), Some("[2]".into()));
}

#[test]
fn a_deleted_person_is_named_in_no_other_file_any_more() {
    let store = Store::new();
    for account in ["anna", "bob", "carl"] {
        store.write_as(account, "todo", "quentin", "[1]");
        store.write_as(account, "todo", "quentin", "[2]");
    }
    store.write("dora", "todo", "[1]");
    store.propose("dora", "@quentin/todo");
    store.write("quentin", "todo", "[1]");

    assert!(store.forget("quentin", &["anna", "nobody"], false).unwrap().changed > 0);
    assert!(!store.has_bytes("anna", "quentin") && store.has_bytes("bob", "quentin"));
    let forgotten = store.forget("quentin", &[], true).unwrap();
    assert_eq!((forgotten.held.len(), forgotten.large.len()), (0, 0));
    for account in ["bob", "carl", "dora"] {
        assert!(!store.has_bytes(account, "quentin"), "{account}");
        assert!(store.contents(account, "todo").is_some());
    }
    // Their own file goes with their account.
    assert!(store.has_bytes("quentin", "quentin"));
    assert_eq!(store.forget("quentin", &[], true).unwrap(), Forgotten::default());
}

#[test]
fn rows_name_a_person_by_their_id_and_their_tiles_by_their_handle() {
    let store = Store::new();
    store.write_as("anna", "todo", "482177305591043", "[1]");
    store.propose("anna", "@quentin/todo");
    store.propose("anna", "@quentina/todo");
    let person = Person { id: "482177305591043".into(), handle: "quentin".into() };
    let forgotten = wait(|done| store.tiles.forget_person(person, Vec::new(), true, NOW, done)).unwrap();
    assert_eq!(forgotten.changed, 2);
    assert!(!store.has_bytes("anna", "482177305591043") && !store.has_bytes("anna", "@quentin/") && store.has_bytes("anna", "@quentina/"));
}

#[test]
fn a_file_that_another_process_reads_is_scrubbed_later() {
    let store = Store::new();
    store.write_as("anna", "todo", "quentin", "[1]");
    let reader = Connection::open(store.file("anna")).unwrap();
    reader.execute_batch("BEGIN; SELECT * FROM tiles").unwrap();
    assert_eq!(store.forget("quentin", &[], true).unwrap(), Forgotten { changed: 1, held: vec!["anna".into()], large: Vec::new() });
    assert_eq!(store.ask("anna", json!("scrub")), json!("busy"));
    reader.execute_batch("COMMIT").unwrap();
    assert_eq!(store.ask("anna", json!("scrub")), json!("done"));
    assert!(!store.has_bytes("anna", "quentin"));
}

#[test]
fn of_a_large_file_only_the_log_is_emptied() {
    let store = Store::new();
    store.write_as("anna", "todo", "quentin", json!(["x".repeat(9_000_000)]));
    let forgotten = store.forget("quentin", &["anna"], false).unwrap();
    let bytes = fs::metadata(store.file("anna")).unwrap().len();
    assert_eq!(forgotten, Forgotten { changed: 1, held: Vec::new(), large: vec![LargeFile { account: "anna".into(), bytes }] });
    assert!(bytes > 9_000_000 && store.log("anna") == 0);
}

#[test]
fn a_file_that_cannot_be_opened_ends_the_deletion_of_a_person_and_no_other_pass() {
    let store = Store::new();
    store.write_as("anna", "todo", "quentin", "[1]");
    fs::create_dir_all(store.file("bob")).unwrap();
    assert!(matches!(store.forget("quentin", &[], true), Err(Error::Database(_))));
    store.show("anna", "words");
    assert_eq!(store.sweep(NOW).unwrap().showing, ["anna"]);
}

#[test]
fn what_another_process_writes_counts() {
    let store = Store::new();
    store.write("anna", "todo", "[1]");
    let before = store.ask("anna", json!("usage")).as_i64().unwrap();
    let other = Connection::open(store.file("anna")).unwrap();
    other.execute_batch("UPDATE tiles SET size = size + 1000").unwrap();
    assert_eq!(store.ask("anna", json!("usage")), json!(before + 1000));
    other.execute_batch("DELETE FROM tiles").unwrap();
    assert_eq!((store.ask("anna", json!("usage")), store.contents("anna", "todo")), (json!(0), None));
}

#[test]
fn an_archive_replaces_what_is_older_or_over_the_limit_nothing() {
    let store = Store::new();
    store.write("anna", "todo", "[1]");
    let archive = |json: &str, keep_since: Value| {
        json!({ "import": { "keepSince": keep_since, "data": {
            "widgets": [{ "widget": "todo", "json": json, "updatedAt": "2026-12-01T00:00:00.000Z", "bySelf": true, "goneSince": null }],
            "nowZone": { "entries": "[]", "updatedAt": "2026-12-01T00:00:00.000Z" },
        } } })
    };
    let used = store.ask("anna", json!("usage"));
    let refused = store.try_ask(store.asked("anna", archive(&"x".repeat(20_000_001), json!(null)), None)).unwrap_err();
    assert!(matches!(refused, Error::OverLimit { total: 20_000_001.., limit: 20_000_000 }), "{refused}");
    assert_eq!((store.contents("anna", "todo"), store.ask("anna", json!("usage"))), (Some("[1]".into()), used.clone()));

    assert_eq!(store.ask("anna", archive("[3]", json!("2026-12-01T00:00:00.000Z"))), json!({ "kept": ["todo"] }));
    assert_eq!((store.contents("anna", "todo"), store.ask("anna", json!("usage"))), (Some("[1]".into()), used));
    assert_eq!(store.ask("anna", archive("[3]", json!(null))), json!({ "kept": [] }));
    assert_eq!(store.contents("anna", "todo"), Some("[3]".into()));
    assert_eq!(store.ask("anna", json!("export"))["widgets"][0]["bySelf"], json!(true));
}

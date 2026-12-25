//! What the store promises about its files, its threads and the passes over every account. What its
//! questions answer is tested through the hub (`e2e/api/`), which asks them.

mod support;

use std::fs;
use std::sync::mpsc;

use rusqlite::Connection;
use serde_json::{Value, json};
use support::{DAY, Hub, NOW, tiles, wait, write};
use tilee_storage::{Asked, Error, Forgotten, LargeFile, Person, Swept, Time};

#[test]
fn an_account_that_nobody_wrote_to_has_no_file() {
    let hub = Hub::new();
    assert_eq!(hub.ask("anna", tiles("hasData")), json!(false));
    assert_eq!(hub.contents("anna", "todo"), None);
    assert_eq!(hub.ask("anna", json!("scrub")), json!("done"));
    assert!(!hub.folder.path().join("users").exists());
}

#[test]
fn a_deleted_account_reads_as_empty_and_gets_no_file_by_a_late_write() {
    let hub = Hub::new();
    hub.write("anna", "todo", "[1]");
    let ask_gone = |question: Value, contents: Option<&str>| {
        let asked = Asked { stands: false, ..hub.asked("anna", question, contents.map(Into::into)) };
        hub.try_ask(asked).unwrap()
    };
    assert_eq!(ask_gone(tiles(json!({ "get": { "tile": "todo" } })), None), (json!(null), None));

    ask_gone(json!("forget"), None);
    assert!(!hub.file("anna").exists() && hub.log("anna") == 0);
    assert_eq!(ask_gone(write("todo", "anna"), Some("[2]")).0["ok"], json!(true));
    assert_eq!(ask_gone(tiles("usage"), None).0, json!(0));
    assert!(!hub.file("anna").exists());
}

#[test]
fn an_id_that_names_no_folder_is_refused() {
    let hub = Hub::new();
    for id in ["", "../anna", "a/b", ".", "Anna", "-anna", "anna\0", &"a".repeat(41)] {
        assert!(matches!(hub.try_ask(hub.asked(id, tiles("usage"), None)), Err(Error::Account(_))), "{id:?}");
    }
    assert!(matches!(hub.try_ask(hub.asked("anna", tiles("everything"), None)), Err(Error::Question(_))));
    assert_eq!(hub.ask("482177305591043", tiles("usage")), json!(0));
}

#[test]
fn what_is_asked_of_one_account_takes_effect_in_that_order() {
    let hub = Hub::new();
    let (told, heard) = mpsc::channel();
    for n in 0..300 {
        hub.store.ask(hub.asked("anna", write("todo", "anna"), Some(format!("[{n}]"))), |written| assert!(written.is_ok()));
        let told = told.clone();
        hub.store.ask(hub.asked("anna", tiles(json!({ "get": { "tile": "todo" } })), None), move |read| told.send((n, read.unwrap().contents)).unwrap());
    }
    drop(told);
    let read: Vec<_> = heard.iter().collect();
    assert_eq!(read, (0..300).map(|n| (n, Some(format!("[{n}]")))).collect::<Vec<_>>());
}

#[test]
fn of_many_files_those_used_last_stay_open_and_the_others_leave_no_log() {
    let hub = Hub::with(json!({ "openFiles": 8 }));
    let accounts: Vec<_> = (0..60).map(|n| format!("user{n}")).collect();
    for account in &accounts {
        hub.write(account, "todo", format!("[\"{account}\"]"));
    }
    let open = accounts.iter().filter(|account| hub.log(account) > 0).count();
    assert!((1..=8).contains(&open), "{open} files are open");
    assert!(hub.log("user59") > 0);
    for account in &accounts {
        assert_eq!(hub.contents(account, "todo"), Some(format!("[\"{account}\"]")));
    }
    hub.close();
    assert_eq!(accounts.iter().filter(|account| hub.log(account) > 0).count(), 0);
}

#[test]
fn a_file_and_its_log_take_little_more_than_the_rows_and_keep_nothing_deleted() {
    let hub = Hub::with(json!({ "earlier": 100_000 }));
    for n in 100..300 {
        hub.write("anna", "todo", json!([n.to_string().repeat(6_000)]));
    }
    let (file, log) = (fs::metadata(hub.file("anna")).unwrap().len(), hub.log("anna"));
    assert!(file < 400_000 && log < 600_000, "{file} and {log} bytes");
    hub.close();
    assert!(hub.has_bytes("anna", "299299") && !hub.has_bytes("anna", "101101"));
}

#[test]
fn a_file_of_another_form_is_refused_and_stays_as_it_is() {
    let hub = Hub::new();
    for (account, form) in [("older", "CREATE TABLE widget_data (name TEXT)"), ("newer", "CREATE TABLE tiles (name TEXT); PRAGMA user_version = 1000")] {
        fs::create_dir_all(hub.file(account).parent().unwrap()).unwrap();
        Connection::open(hub.file(account)).unwrap().execute_batch(form).unwrap();
        let before = fs::read(hub.file(account)).unwrap();
        let refused = hub.try_ask(hub.asked(account, tiles("hasData"), None)).unwrap_err();
        assert!(matches!(refused, Error::OtherForm { .. }), "{refused}");
        assert!(refused.to_string().starts_with(&format!("users/{account}/data.sqlite has another form than this hub writes")), "{refused}");
        assert_eq!(fs::read(hub.file(account)).unwrap(), before);
        assert_eq!(fs::read_dir(hub.file(account).parent().unwrap()).unwrap().count(), 1);
    }
    // The passes leave them out, and what is no database at all.
    fs::create_dir_all(hub.file("broken").parent().unwrap()).unwrap();
    fs::write(hub.file("broken"), "no database, but long enough to be looked at as one: ".repeat(40)).unwrap();
    hub.show("anna", "words");
    assert_eq!(hub.sweep(NOW).unwrap(), Swept { gone: 0, showing: vec!["anna".into()] });
    assert_eq!(hub.forget("bob", &[], true).unwrap(), Forgotten::default());
}

#[test]
fn a_file_of_the_first_form_gets_what_it_lacks_and_keeps_what_it_has() {
    let hub = Hub::new();
    hub.write("anna", "todo", "[1]");
    hub.close();
    let before = Connection::open(hub.file("anna")).unwrap();
    let later = ["messages", "runs", "sessions", "records", "records_version"].map(|table| format!("DROP TABLE {table};")).concat();
    before.execute_batch(&format!("{later} PRAGMA user_version = 1")).unwrap();
    drop(before);

    let hub = Hub::of(hub.folder, json!({}));
    assert_eq!(hub.contents("anna", "todo"), Some("[1]".into()));
    hub.write("bob", "todo", "[1]");
    let form = |account: &str| -> Vec<String> {
        let file = Connection::open(hub.file(account)).unwrap();
        let mut parts = file.prepare("SELECT 'form ' || user_version FROM pragma_user_version UNION SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL").unwrap();
        parts.query_map([], |row| row.get(0)).unwrap().map(Result::unwrap).collect()
    };
    assert_eq!(form("anna"), form("bob"));
}

#[test]
fn a_panic_ends_what_it_happened_in_and_nothing_else() {
    let hub = Hub::new();
    hub.write("anna", "todo", "[1]");
    // Whoever hears an answer does so on the account's thread.
    hub.store.ask(hub.asked("anna", tiles("usage"), None), |_| panic!("made up by this test"));
    assert_eq!(hub.contents("anna", "todo"), Some("[1]".into()));
    hub.write("anna", "todo", "[2]");
    hub.close();
}

#[test]
fn after_its_end_everything_has_an_error_for_an_answer() {
    let hub = Hub::new();
    hub.write("anna", "todo", "[1]");
    let (told, heard) = mpsc::channel();
    for _ in 0..50 {
        let told = told.clone();
        hub.store.ask(hub.asked("anna", tiles("usage"), None), move |usage| told.send(usage.is_ok()).unwrap());
    }
    drop(told);
    hub.close();
    // What was asked before the end is answered.
    assert_eq!(heard.iter().filter(|answered| *answered).count(), 50);
    assert!(matches!(hub.try_ask(hub.asked("anna", tiles("usage"), None)), Err(Error::Closed)));
    assert!(matches!(hub.sweep(NOW), Err(Error::Closed)));
    assert!(matches!(hub.forget("bob", &["anna"], false), Err(Error::Closed)));
    hub.close();
}

#[test]
fn a_pass_deletes_what_was_kept_for_long_enough_and_tells_who_shows_something() {
    let hub = Hub::new();
    for account in ["anna", "bob"] {
        hub.write(account, "todo", "[1]");
        hub.write(account, "todo", "[2]");
        hub.propose(account, "todo");
    }
    hub.show("bob", "words");
    fs::create_dir_all(hub.folder.path().join("users/without-a-file")).unwrap();
    assert_eq!(hub.sweep(NOW).unwrap(), Swept { gone: 0, showing: vec!["bob".into()] });
    assert_eq!(hub.sweep(Time(NOW.0 + 8 * DAY)).unwrap().gone, 2);
    assert_eq!(hub.sweep(Time(NOW.0 + 31 * DAY)).unwrap().gone, 2);
    assert_eq!(hub.contents("anna", "todo"), Some("[2]".into()));
}

#[test]
fn what_a_change_deletes_is_in_no_file_once_the_change_is_kept() {
    let hub = Hub::new();
    hub.write("anna", "todo", r#"["marmalade"]"#);
    hub.write_as("anna", "todo", "bob", "[2]");
    let forget = |refuses: bool| {
        let forgotten = hub.store.change("anna", move |own| {
            let deleted = own.drop_earlier("todo")?;
            if refuses { Err(Error::Account("nobody".into())) } else { Ok(deleted) }
        });
        forgotten.wait().ok()
    };
    assert_eq!((forget(true), hub.has_bytes("anna", "marmalade")), (None, true));
    assert_eq!((forget(false), hub.has_bytes("anna", "marmalade")), (Some(1), false));
    assert_eq!(hub.contents("anna", "todo").as_deref(), Some("[2]"));
}

#[test]
fn a_deleted_person_is_named_in_no_other_file_any_more() {
    let hub = Hub::new();
    for account in ["anna", "bob", "carl"] {
        hub.write_as(account, "todo", "quentin", "[1]");
        hub.write_as(account, "todo", "quentin", "[2]");
    }
    hub.write("dora", "todo", "[1]");
    hub.propose("dora", "@quentin/todo");
    hub.write("quentin", "todo", "[1]");

    assert!(hub.forget("quentin", &["anna", "nobody"], false).unwrap().changed > 0);
    assert!(!hub.has_bytes("anna", "quentin") && hub.has_bytes("bob", "quentin"));
    let forgotten = hub.forget("quentin", &[], true).unwrap();
    assert_eq!((forgotten.held.len(), forgotten.large.len()), (0, 0));
    for account in ["bob", "carl", "dora"] {
        assert!(!hub.has_bytes(account, "quentin"), "{account}");
        assert!(hub.contents(account, "todo").is_some());
    }
    // Their own file goes with their account.
    assert!(hub.has_bytes("quentin", "quentin"));
    assert_eq!(hub.forget("quentin", &[], true).unwrap(), Forgotten::default());
}

#[test]
fn rows_name_a_person_by_their_id_and_their_tiles_by_their_handle() {
    let hub = Hub::new();
    hub.write_as("anna", "todo", "482177305591043", "[1]");
    hub.propose("anna", "@quentin/todo");
    hub.propose("anna", "@quentina/todo");
    let person = Person { id: "482177305591043".into(), handle: "quentin".into() };
    let forgotten = wait(|done| hub.store.forget_person(person, Vec::new(), true, NOW, done)).unwrap();
    assert_eq!(forgotten.changed, 2);
    assert!(!hub.has_bytes("anna", "482177305591043") && !hub.has_bytes("anna", "@quentin/") && hub.has_bytes("anna", "@quentina/"));
}

#[test]
fn a_file_that_another_process_reads_is_scrubbed_later() {
    let hub = Hub::new();
    hub.write_as("anna", "todo", "quentin", "[1]");
    let reader = Connection::open(hub.file("anna")).unwrap();
    reader.execute_batch("BEGIN; SELECT * FROM tiles").unwrap();
    assert_eq!(hub.forget("quentin", &[], true).unwrap(), Forgotten { changed: 1, held: vec!["anna".into()], large: Vec::new() });
    assert_eq!(hub.ask("anna", json!("scrub")), json!("busy"));
    reader.execute_batch("COMMIT").unwrap();
    assert_eq!(hub.ask("anna", json!("scrub")), json!("done"));
    assert!(!hub.has_bytes("anna", "quentin"));
}

#[test]
fn of_a_large_file_only_the_log_is_emptied() {
    let hub = Hub::new();
    hub.write_as("anna", "todo", "quentin", json!(["x".repeat(9_000_000)]));
    let forgotten = hub.forget("quentin", &["anna"], false).unwrap();
    let bytes = fs::metadata(hub.file("anna")).unwrap().len();
    assert_eq!(forgotten, Forgotten { changed: 1, held: Vec::new(), large: vec![LargeFile { account: "anna".into(), bytes }] });
    assert!(bytes > 9_000_000 && hub.log("anna") == 0);
}

#[test]
fn a_file_that_cannot_be_opened_ends_the_deletion_of_a_person_and_no_other_pass() {
    let hub = Hub::new();
    hub.write_as("anna", "todo", "quentin", "[1]");
    fs::create_dir_all(hub.file("bob")).unwrap();
    assert!(matches!(hub.forget("quentin", &[], true), Err(Error::Database(_))));
    hub.show("anna", "words");
    assert_eq!(hub.sweep(NOW).unwrap().showing, ["anna"]);
}

#[test]
fn what_another_process_writes_counts() {
    let hub = Hub::new();
    hub.write("anna", "todo", "[1]");
    let before = hub.ask("anna", tiles("usage")).as_i64().unwrap();
    let other = Connection::open(hub.file("anna")).unwrap();
    other.execute_batch("UPDATE tiles SET size = size + 1000").unwrap();
    assert_eq!(hub.ask("anna", tiles("usage")), json!(before + 1000));
    other.execute_batch("DELETE FROM tiles").unwrap();
    assert_eq!((hub.ask("anna", tiles("usage")), hub.contents("anna", "todo")), (json!(0), None));
}

#[test]
fn an_archive_replaces_what_is_older_or_over_the_limit_nothing() {
    let hub = Hub::new();
    hub.write("anna", "todo", "[1]");
    let archive = |json: &str, keep_since: Value| {
        tiles(json!({ "import": { "keepSince": keep_since, "data": {
            "widgets": [{ "widget": "todo", "json": json, "updatedAt": "2026-12-01T00:00:00.000Z", "bySelf": true, "goneSince": null }],
            "nowZone": { "entries": "[]", "updatedAt": "2026-12-01T00:00:00.000Z" },
        } } }))
    };
    let used = hub.ask("anna", tiles("usage"));
    let refused = hub.try_ask(hub.asked("anna", archive(&"x".repeat(20_000_001), json!(null)), None)).unwrap_err();
    assert!(matches!(refused, Error::OverLimit { total: 20_000_001.., limit: 20_000_000 }), "{refused}");
    assert_eq!((hub.contents("anna", "todo"), hub.ask("anna", tiles("usage"))), (Some("[1]".into()), used.clone()));

    assert_eq!(hub.ask("anna", archive("[3]", json!("2026-12-01T00:00:00.000Z"))), json!({ "kept": ["todo"] }));
    assert_eq!((hub.contents("anna", "todo"), hub.ask("anna", tiles("usage"))), (Some("[1]".into()), used));
    assert_eq!(hub.ask("anna", archive("[3]", json!(null))), json!({ "kept": [] }));
    assert_eq!(hub.contents("anna", "todo"), Some("[3]".into()));
    assert_eq!(hub.ask("anna", tiles("export"))["widgets"][0]["bySelf"], json!(true));
}

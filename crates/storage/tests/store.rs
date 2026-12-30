//! What the store promises about its files, its threads and the passes over every account. What its parts keep is
//! tested where they are written, and through the hub from outside (`e2e/api`).

mod support;

use std::fs;
use std::sync::mpsc;

use rusqlite::{Connection, params};
use support::{DAY, Hub, by};
use tilee_storage::tiles::{Archived, ArchivedEntries};
use tilee_storage::{Account, Error, Forgotten, LargeFile, Person, Scrubbed, Swept, Time};

impl Hub {
    /// Keeps a run as the chat does, which waits or goes until it `ended`.
    fn keeps_run(&self, account: &str, id: &'static str, ended: Option<i64>, run: &'static str) {
        self.changes(account, move |own| {
            let keep = "INSERT INTO runs (id, conversation, status, ended_at, run) VALUES (?, 'assistant', '', ?, ?) ON CONFLICT (id) DO UPDATE SET ended_at = excluded.ended_at";
            Ok(own.db().execute(keep, params![id, ended, run])?)
        });
    }

    /// The accounts with runs that wait or go, and how many.
    fn underway(&self) -> Vec<(String, i64)> {
        let count = |account: &Account<'_>| Ok(account.db().query_one("SELECT COUNT(*) FROM runs WHERE ended_at IS NULL", [], |row| row.get(0))?);
        self.store.where_runs_go(count).wait().unwrap()
    }
}

#[test]
fn an_account_that_nobody_wrote_to_has_no_file() {
    let hub = Hub::new();
    assert_eq!((hub.contents("anna", "todo"), hub.used("anna")), (None, 0));
    assert_eq!(hub.store.scrub("anna").wait().unwrap(), Scrubbed::Done);
    assert!(!hub.folder.path().join("users").exists());
}

#[test]
fn a_change_that_fails_leaves_nothing_and_what_was_left_for_after_it_does_not_happen() {
    #[derive(Debug, PartialEq)]
    enum Refused {
        TooMany,
        Store(String),
    }
    impl From<Error> for Refused {
        fn from(error: Error) -> Self {
            Self::Store(error.to_string())
        }
    }
    let hub = Hub::new();
    let (told, heard) = mpsc::channel();
    let write = |tile: &'static str, most: usize| {
        let told = told.clone();
        let written = hub.store.change("anna", move |own| {
            own.after(move || told.send(tile).unwrap());
            own.write_contents(&by(tile, "anna"), "[]")?;
            if own.tiles_with_data()?.len() > most { Err(Refused::TooMany) } else { Ok(()) }
        });
        written.wait()
    };
    assert_eq!((write("a", 1), write("b", 1), write("c", 2)), (Ok(()), Err(Refused::TooMany), Ok(())));
    assert_eq!(hub.looks("anna", |account| account.tiles_with_data()), ["a", "c"]);
    assert_eq!(heard.try_iter().collect::<Vec<_>>(), ["a", "c"]);
    assert_eq!(hub.store.change("../anna", |_| Ok::<_, Refused>(())).wait(), Err(Refused::Store("invalid account id: \"../anna\"".into())));
}

#[test]
fn a_deleted_account_reads_as_empty_and_gets_no_file_by_a_late_write() {
    let hub = Hub::new();
    hub.write("anna", "todo", "[1]");
    hub.store.delete("anna").wait().unwrap();
    assert!(!hub.file("anna").exists() && hub.log("anna") == 0);
    hub.write("anna", "todo", "[2]");
    assert_eq!((hub.contents("anna", "todo"), hub.used("anna")), (None, 0));
    assert!(!hub.file("anna").exists());
}

#[test]
fn an_id_that_names_no_folder_is_refused() {
    let hub = Hub::new();
    for id in ["", "../anna", "a/b", ".", "Anna", "-anna", "anna\0", &"a".repeat(41)] {
        assert!(matches!(hub.store.look(id, |account| account.size_of_contents()).wait(), Err(Error::Account(_))), "{id:?}");
    }
    assert_eq!(hub.used("482177305591043"), 0);
}

#[test]
fn what_is_asked_of_one_account_takes_effect_in_that_order() {
    let hub = Hub::new();
    let asked: Vec<_> = (0..300)
        .map(|n| {
            // It happens though nobody waits for it.
            drop(hub.store.change("anna", move |own| own.write_contents(&by("todo", "anna"), &format!("[{n}]"))));
            hub.store.look("anna", |account| account.contents("todo"))
        })
        .collect();
    for (n, read) in asked.into_iter().enumerate() {
        assert_eq!(read.wait().unwrap().unwrap().json, format!("[{n}]"));
    }
}

#[test]
fn of_many_files_those_used_last_stay_open_and_the_others_leave_no_log() {
    let hub = Hub::with(|options| options.budgets.open_files = 8);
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
    let hub = Hub::with(|options| options.budgets.earlier = 100_000);
    for n in 100..300 {
        hub.write("anna", "todo", format!("[\"{}\"]", n.to_string().repeat(6_000)));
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
        let refused = hub.store.look(account, |account| account.size_of_contents()).wait().unwrap_err();
        assert!(matches!(refused, Error::OtherForm { .. }), "{refused}");
        assert!(refused.to_string().starts_with(&format!("users/{account}/data.sqlite has another form than this hub writes")), "{refused}");
        assert_eq!(fs::read(hub.file(account)).unwrap(), before);
        assert_eq!(fs::read_dir(hub.file(account).parent().unwrap()).unwrap().count(), 1);
    }
    // The passes leave them out, and what is no database at all.
    fs::create_dir_all(hub.file("broken").parent().unwrap()).unwrap();
    fs::write(hub.file("broken"), "no database, but long enough to be looked at as one: ".repeat(40)).unwrap();
    hub.show("anna", "words");
    assert_eq!(hub.sweep(0).unwrap(), Swept { gone: 0, showing: vec!["anna".into()] });
    assert_eq!(hub.forget("bob", &[], true).unwrap(), Forgotten::default());
}

#[test]
fn a_file_that_several_processes_make_at_the_same_time_is_whole_for_each() {
    let hub = Hub::new();
    let others = [(); 3].map(|()| Hub::of(hub.folder.clone(), |_| {}));
    for account in 0..100 {
        let account = format!("account{account}");
        let writes = others.each_ref().map(|other| other.store.change(&account, |own| own.write_contents(&by("todo", "anna"), "[1]")));
        for write in writes {
            write.wait().unwrap();
        }
    }
}

#[test]
fn a_file_of_the_first_form_gets_what_it_lacks_and_keeps_what_it_has() {
    let hub = Hub::new();
    hub.write("anna", "todo", "[1]");
    hub.close();
    let before = Connection::open(hub.file("anna")).unwrap();
    let later = ["messages", "runs", "sessions", "records", "records_version", "talks", "talk_lines"].map(|table| format!("DROP TABLE {table};")).concat();
    before.execute_batch(&format!("{later} PRAGMA user_version = 1")).unwrap();
    drop(before);

    let hub = Hub::of(hub.folder, |_| {});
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
    let ended = hub.store.look("anna", |_| -> Result<(), Error> { panic!("made up by this test") }).wait();
    assert!(matches!(ended, Err(Error::Panicked)));
    assert_eq!(hub.contents("anna", "todo"), Some("[1]".into()));
    hub.write("anna", "todo", "[2]");
    hub.close();
}

#[test]
fn after_its_end_everything_has_an_error_for_an_answer() {
    let hub = Hub::new();
    hub.write("anna", "todo", "[1]");
    let asked: Vec<_> = (0..50).map(|_| hub.store.look("anna", |account| account.size_of_contents())).collect();
    hub.close();
    // What was asked before the end is answered.
    assert!(asked.into_iter().all(|asked| asked.wait().is_ok()));
    assert!(matches!(hub.store.look("anna", |account| account.size_of_contents()).wait(), Err(Error::Closed)));
    assert!(matches!(hub.store.where_runs_go(|_| Ok(())).wait(), Err(Error::Closed)));
    assert!(matches!(hub.sweep(0), Err(Error::Closed)));
    assert!(matches!(hub.forget("bob", &["anna"], false), Err(Error::Closed)));
    hub.close();
}

#[tokio::test]
async fn an_answer_is_awaited_too() {
    let hub = Hub::new();
    hub.store.change("anna", |own| own.write_contents(&by("todo", "anna"), "[1]")).await.unwrap();
    assert_eq!(hub.store.look("anna", |account| account.contents("todo")).await.unwrap().unwrap().json, "[1]");
    hub.store.close().await.unwrap();
    assert!(matches!(hub.store.look("anna", |account| account.size_of_contents()).await, Err(Error::Closed)));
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
    assert_eq!(hub.sweep(0).unwrap(), Swept { gone: 0, showing: vec!["bob".into()] });
    assert_eq!(hub.sweep(8 * DAY).unwrap().gone, 2);
    assert_eq!(hub.sweep(31 * DAY).unwrap().gone, 2);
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
    let forgotten = hub.store.forget_person(person, [], true).wait().unwrap();
    assert_eq!(forgotten.changed, 2);
    assert!(!hub.has_bytes("anna", "482177305591043") && !hub.has_bytes("anna", "@quentin/") && hub.has_bytes("anna", "@quentina/"));
}

#[test]
fn a_deleted_person_is_no_longer_named_as_a_sender() {
    let hub = Hub::new();
    hub.keeps_run("anna", "a", Some(1), r#"{ "id": "a", "sentBy": "quentin" }"#);
    let person = Person { id: "quentin".into(), handle: "quentin".into() };
    assert_eq!(hub.store.forget_person(person, [], true).wait().unwrap().changed, 1);
    assert!(!hub.has_bytes("anna", "quentin"));
}

#[test]
fn a_store_that_starts_finds_the_runs_in_every_file_and_then_remembers_who_has_some() {
    let hub = Hub::new();
    hub.keeps_run("berta", "b", None, "{}");
    hub.keeps_run("anna", "a", None, "{}");
    hub.keeps_run("anna", "a", Some(1), "{}");
    hub.close();

    let hub = Hub::of(hub.folder, |_| {});
    fs::create_dir_all(hub.file("carla").parent().unwrap()).unwrap();
    fs::write(hub.file("carla"), "no database, and it holds up no other").unwrap();
    assert_eq!(hub.underway(), [("berta".into(), 1)]);
    hub.keeps_run("anna", "again", None, "{}");
    assert_eq!(hub.underway(), [("anna".into(), 1), ("berta".into(), 1)]);
    hub.keeps_run("anna", "again", Some(2), "{}");
    hub.store.delete("berta").wait().unwrap();
    assert_eq!(hub.underway(), []);

    // Files that nothing happened to are not read again. What another process brings is known once the account is asked.
    let other = Hub::of(hub.folder.clone(), |_| {});
    other.keeps_run("dora", "d", None, "{}");
    assert_eq!(hub.underway(), []);
    hub.looks("dora", |account| account.contents("todo"));
    assert_eq!(hub.underway(), [("dora".into(), 1)]);
}

#[test]
fn a_file_that_another_process_reads_is_scrubbed_later() {
    let hub = Hub::new();
    hub.write_as("anna", "todo", "quentin", "[1]");
    let reader = Connection::open(hub.file("anna")).unwrap();
    reader.execute_batch("BEGIN; SELECT * FROM tiles").unwrap();
    assert_eq!(hub.forget("quentin", &[], true).unwrap(), Forgotten { changed: 1, held: vec!["anna".into()], large: Vec::new() });
    assert_eq!(hub.store.scrub("anna").wait().unwrap(), Scrubbed::Busy);
    reader.execute_batch("COMMIT").unwrap();
    assert_eq!(hub.store.scrub("anna").wait().unwrap(), Scrubbed::Done);
    assert!(!hub.has_bytes("anna", "quentin"));
}

#[test]
fn of_a_large_file_only_the_log_is_emptied() {
    let hub = Hub::new();
    hub.write_as("anna", "todo", "quentin", format!("[\"{}\"]", "x".repeat(9_000_000)));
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
    assert_eq!(hub.sweep(0).unwrap().showing, ["anna"]);
}

#[test]
fn what_another_process_writes_counts() {
    let hub = Hub::new();
    hub.write("anna", "todo", "[1]");
    let before = hub.used("anna");
    let other = Connection::open(hub.file("anna")).unwrap();
    other.execute_batch("UPDATE tiles SET size = size + 1000").unwrap();
    assert_eq!(hub.used("anna"), before + 1000);
    other.execute_batch("DELETE FROM tiles").unwrap();
    assert_eq!((hub.used("anna"), hub.contents("anna", "todo")), (0, None));
}

#[test]
fn an_archive_replaces_what_is_older_or_over_the_limit_nothing() {
    let hub = Hub::new();
    hub.write("anna", "todo", "[1]");
    let then: Time = "2026-12-01T00:00:00.000Z".parse().unwrap();
    let import = |json: String, keep_since: Option<Time>| {
        let archived = Archived { widget: "todo".into(), json, updated_at: then, by_self: true, gone_since: None };
        let entries = ArchivedEntries { entries: "[]".into(), updated_at: then };
        hub.store
            .change("anna", move |own| {
                own.import_entries(Some(&entries), keep_since)?;
                own.import_contents(&[archived], keep_since)
            })
            .wait()
    };
    let used = hub.used("anna");
    let refused = import("x".repeat(20_000_001), None).unwrap_err();
    assert!(matches!(refused, Error::OverLimit { total: 20_000_001.., limit: 20_000_000 }), "{refused}");
    assert_eq!((hub.contents("anna", "todo"), hub.used("anna")), (Some("[1]".into()), used));
    assert!(hub.looks("anna", |account| account.export_entries()).is_none());

    assert_eq!(import("[3]".into(), Some(then)).unwrap(), ["todo"]);
    assert_eq!((hub.contents("anna", "todo"), hub.looks("anna", |account| account.export_entries()).unwrap().updated_at), (Some("[1]".into()), then));
    assert!(import("[3]".into(), None).unwrap().is_empty());
    assert_eq!(hub.contents("anna", "todo"), Some("[3]".into()));
    assert!(hub.looks("anna", |account| account.export_contents())[0].by_self);
}

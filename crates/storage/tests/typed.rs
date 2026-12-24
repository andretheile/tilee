//! What the hub's Rust reads and changes with functions of its own, one step for each.

use std::fs;
use std::sync::mpsc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tempfile::TempDir;
use tilee_storage::tiles::NoteCopy;
use tilee_storage::{Clock, Directory, DueRecord, Error, Options, Record, Result, RetiredKey, Settings, Store, Time};

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
struct Wish {
    id: String,
    text: String,
    at: Option<Time>,
}

impl Record for Wish {
    const KIND: &'static str = "wish";

    fn id(&self) -> &str {
        &self.id
    }

    fn due(&self) -> Option<Time> {
        self.at
    }
}

fn wish(id: &str, text: &str, at: Option<Time>) -> Wish {
    Wish { id: id.into(), text: text.into(), at }
}

struct Hub {
    folder: TempDir,
    clock: Clock,
    store: Store,
}

fn hub() -> Hub {
    let folder = tempfile::tempdir().unwrap();
    let clock = Clock::new();
    let options: Options = serde_json::from_str(r#"{"dataLimit":1000,"earlierPerTile":1,"earlierDays":1,"proposedDays":1,"messagesPerConversation":1}"#).unwrap();
    Hub { store: Store::new(folder.path(), &options, clock.clone()), clock, folder }
}

impl Hub {
    fn put(&self, account: &str, record: Wish) {
        self.store.change(account, move |own| own.put(&record)).wait().unwrap();
    }

    fn all(&self, account: &str) -> Vec<Wish> {
        self.store.look(account, |own| own.all()).wait().unwrap()
    }

    fn has_file(&self, account: &str) -> bool {
        self.folder.path().join("users").join(account).join("data.sqlite").exists()
    }
}

#[test]
fn records_are_there_in_the_order_they_were_made_each_once() {
    let hub = hub();
    assert_eq!(hub.all("anna"), []);
    assert!(!hub.has_file("anna"), "a look makes no file");
    hub.put("anna", wish("b", "a bicycle", None));
    hub.put("anna", wish("a", "an apple", None));
    hub.put("anna", wish("b", "a boat", None));
    assert_eq!(hub.all("anna"), [wish("b", "a boat", None), wish("a", "an apple", None)]);
    assert_eq!(hub.all("berta"), []);
    let one = |id: &'static str| hub.store.look("anna", move |own| own.get::<Wish>(id)).wait().unwrap();
    assert_eq!((one("a"), one("c")), (Some(wish("a", "an apple", None)), None));
    let delete = |id: &'static str| hub.store.change("anna", move |own| own.delete::<Wish>(id)).wait().unwrap();
    assert_eq!((delete("a"), delete("a")), (true, false));
    assert_eq!(hub.all("anna"), [wish("b", "a boat", None)]);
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
    let hub = hub();
    let (told, heard) = mpsc::channel();
    let add = |id: &'static str, most: usize| {
        let told = told.clone();
        hub.store
            .change("anna", move |own| {
                own.after(move || told.send(id).unwrap());
                own.put(&wish(id, "", None))?;
                if own.all::<Wish>()?.len() > most { Err(Refused::TooMany) } else { Ok(()) }
            })
            .wait()
    };
    assert_eq!(add("a", 1), Ok(()));
    assert_eq!(add("b", 1), Err(Refused::TooMany));
    assert_eq!(add("c", 2), Ok(()));
    assert_eq!(hub.all("anna"), [wish("a", "", None), wish("c", "", None)]);
    assert_eq!(heard.try_iter().collect::<Vec<_>>(), ["a", "c"]);
    assert_eq!(hub.store.change("../anna", |_| Ok::<_, Refused>(())).wait(), Err(Refused::Store("invalid account id: \"../anna\"".into())));
}

#[test]
fn a_record_is_due_when_the_clock_says_so() {
    let hub = hub();
    let due = || hub.store.due_now::<Wish>().wait().unwrap();
    let now = hub.clock.now();
    let (hour, day) = (now + Duration::from_secs(3600), now + Duration::from_secs(86_400));
    hub.put("anna", wish("tomorrow", "", Some(day)));
    hub.put("berta", wish("soon", "", Some(hour)));
    hub.put("berta", wish("some day", "", None));
    assert_eq!(due(), []);
    assert_eq!(hub.store.due_by::<Wish>(day).wait().unwrap().iter().map(|due| due.id.as_str()).collect::<Vec<_>>(), ["soon", "tomorrow"]);
    assert_eq!(hub.store.due_by::<Wish>(hour).wait().unwrap().len(), 1);
    hub.clock.move_by(3_600_000);
    assert_eq!(due(), [DueRecord { account: "berta".into(), id: "soon".into(), at: hour }]);
    hub.clock.move_by(86_400_000);
    assert_eq!(due().iter().map(|due| due.id.as_str()).collect::<Vec<_>>(), ["soon", "tomorrow"]);
    hub.put("berta", wish("soon", "", None));
    assert_eq!(due().iter().map(|due| due.id.as_str()).collect::<Vec<_>>(), ["tomorrow"]);
}

#[test]
fn a_record_that_another_process_brought_is_due_once_the_account_is_asked_for_anything() {
    let hub = hub();
    let due = || hub.store.due_now::<Wish>().wait().unwrap().into_iter().map(|due| due.id).collect::<Vec<_>>();
    hub.put("anna", wish("a", "", Some(Time(0))));
    assert_eq!(due(), ["a"]);
    let options: Options = serde_json::from_str(r#"{"dataLimit":1000,"earlierPerTile":1,"earlierDays":1,"proposedDays":1,"messagesPerConversation":1}"#).unwrap();
    let other = Store::new(hub.folder.path(), &options, hub.clock.clone());
    let replaces = other.change("anna", |own| {
        own.delete::<Wish>("a")?;
        own.put(&wish("b", "", Some(Time(0))))
    });
    replaces.wait().unwrap();
    hub.store.look("anna", |_| Ok::<_, Error>(())).wait().unwrap();
    assert_eq!(due(), ["b"]);
}

#[test]
fn nothing_is_written_of_an_account_that_was_deleted() {
    let hub = hub();
    hub.put("anna", wish("a", "", Some(Time(0))));
    hub.store.delete("anna").wait().unwrap();
    assert!(!hub.has_file("anna"));
    hub.put("anna", wish("a", "", Some(Time(0))));
    assert!(!hub.has_file("anna"));
    assert_eq!((hub.all("anna"), hub.store.due_now::<Wish>().wait().unwrap()), (vec![], vec![]));
}

#[test]
fn the_directory_changes_all_or_nothing_and_what_a_change_allows_comes_before_the_next_one() {
    let hub = hub();
    let directory = Directory::open(hub.folder.path(), Settings { pages: true, retired: RetiredKey::of(b"a secret") }, hub.clock.clone()).unwrap();
    let made = |id: &'static str, fails: bool| {
        directory
            .change(move |everyone| {
                everyone.db().execute("INSERT INTO users (id, handle, name, password, created_at) VALUES (?1, ?1, ?1, '', '')", [id])?;
                everyone.change(|| if fails { Err(Error::Outdated) } else { Ok(()) })
            })
            .wait()
    };
    assert!(made("anna", true).is_err());
    made("berta", false).unwrap();
    let there: Vec<String> = directory
        .look(|everyone| -> Result<_> {
            let mut rows = everyone.db().prepare("SELECT id FROM users")?;
            Ok(rows.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?)
        })
        .wait()
        .unwrap();
    assert_eq!(there, ["berta"]);
}

#[tokio::test]
async fn an_answer_is_awaited_and_a_closed_store_has_none() {
    let hub = hub();
    hub.store.change("anna", |own| own.put(&wish("a", "", None))).await.unwrap();
    // It happens though nobody waits for it.
    drop(hub.store.change("anna", |own| own.put(&wish("b", "", None))));
    assert_eq!(hub.store.look("anna", |own| own.all::<Wish>()).await.unwrap().len(), 2);
    let (done, closed) = mpsc::channel();
    hub.store.close(move |answer| done.send(answer).unwrap());
    closed.recv().unwrap().unwrap();
    assert!(matches!(hub.store.look("anna", |own| own.all::<Wish>()).await, Err(Error::Closed)));
}

/// What was deleted is in the file's log until that is emptied, which cannot be done while the change goes on.
#[test]
fn a_copy_that_nobody_sees_any_more_is_gone_to_the_last_byte() {
    let hub = hub();
    let copy = NoteCopy { entry: "gift".into(), sha: "1".into(), set: None, page: "People".into(), words: "a red sledge".into() };
    hub.store.change("anna", move |own| own.set_shown(&[copy], &["gift 1".into()])).wait().unwrap();
    let has = || {
        let files = fs::read_dir(hub.folder.path().join("users/anna")).unwrap();
        files.flatten().any(|file| fs::read(file.path()).unwrap().windows(10).any(|bytes| bytes == b"red sledge"))
    };
    assert!(has());
    hub.store.change("anna", |own| own.set_shown(&[], &[])).wait().unwrap();
    assert!(!has());
}

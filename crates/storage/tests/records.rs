//! What the store promises about an account's records. What the hub keeps in them is asked from outside (`e2e/api`).

mod support;

use serde::{Deserialize, Serialize};
use support::{Hub, at};
use tilee_storage::{DueRecord, Error, Record, Time};

const SECOND: i64 = 1000;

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

/// Another kind, of which an account has one.
#[derive(Debug, Deserialize, PartialEq, Serialize)]
struct Upload(Time);

impl Record for Upload {
    const KIND: &'static str = "upload";

    fn id(&self) -> &str {
        ""
    }

    fn due(&self) -> Option<Time> {
        Some(self.0)
    }
}

fn wish(id: &str, text: &str) -> Wish {
    Wish { id: id.into(), text: text.into(), at: None }
}

/// One that is to be looked at so many seconds after now.
fn later(id: &str, second: i64) -> Wish {
    Wish { at: Some(at(second * SECOND)), ..wish(id, "") }
}

fn due(account: &str, id: &str, second: i64) -> DueRecord {
    DueRecord { account: account.into(), id: id.into(), at: at(second * SECOND) }
}

impl Hub {
    fn put<const N: usize>(&self, account: &str, wishes: [Wish; N]) {
        self.changes(account, move |own| wishes.iter().try_for_each(|wish| own.put(wish)));
    }

    fn delete(&self, account: &str, id: &'static str) -> bool {
        self.changes(account, move |own| own.delete::<Wish>(id))
    }

    fn all(&self, account: &str) -> Vec<Wish> {
        self.looks(account, |account| account.all())
    }

    fn due_by(&self, second: i64) -> Vec<DueRecord> {
        self.store.due_by::<Wish>(at(second * SECOND)).wait().unwrap()
    }
}

#[test]
fn they_are_there_in_the_order_they_were_made_each_once() {
    let hub = Hub::new();
    hub.put("anna", [wish("b", "a bicycle"), wish("a", "an apple"), wish("b", "a boat")]);
    hub.changes("anna", |own| own.put(&Upload(at(0))));
    assert_eq!(hub.all("anna"), [wish("b", "a boat"), wish("a", "an apple")]);
    assert_eq!(hub.all("berta"), []);
    let one = |id: &'static str| hub.looks("anna", move |account| account.get::<Wish>(id));
    assert_eq!((one("a"), one("")), (Some(wish("a", "an apple")), None));
    assert_eq!((hub.delete("anna", "b"), hub.delete("anna", "b")), (true, false));
    hub.put("anna", [wish("b", "a bell")]);
    assert_eq!(hub.all("anna"), [wish("a", "an apple"), wish("b", "a bell")]);
}

#[test]
fn what_is_due_is_found_among_all_accounts() {
    let hub = Hub::new();
    hub.put("anna", [later("later", 60), wish("never", "")]);
    hub.changes("anna", |own| own.put(&Upload(at(SECOND))));
    hub.put("berta", [later("now", -5), later("soon", 10)]);
    assert_eq!(hub.due_by(10), [due("berta", "now", -5), due("berta", "soon", 10)]);
    hub.put("berta", [later("now", 70)]);
    hub.delete("berta", "soon");
    assert_eq!(hub.due_by(100), [due("anna", "later", 60), due("berta", "now", 70)]);
    hub.put("berta", [wish("now", "")]);
    assert_eq!(hub.due_by(100), [due("anna", "later", 60)]);
}

#[test]
fn one_is_due_when_the_clock_says_so() {
    let hub = Hub::new();
    let uploads = || hub.store.due_now::<Upload>().wait().unwrap();
    hub.changes("anna", |own| own.put(&Upload(at(5 * SECOND))));
    assert_eq!(uploads(), []);
    hub.clock.move_by(5 * SECOND);
    assert_eq!(uploads(), [due("anna", "", 5)]);
}

#[test]
fn a_store_that_starts_finds_what_is_due_in_every_file() {
    let hub = Hub::new();
    hub.put("anna", [later("a", 1)]);
    hub.close();
    let hub = Hub::of(hub.folder, |_| {});
    assert_eq!(hub.due_by(1), [due("anna", "a", 1)]);

    // Another process adds some: known once the account is asked for anything, or the files are swept.
    let other = Hub::of(hub.folder.clone(), |_| {});
    other.put("anna", [later("b", 2)]);
    other.put("berta", [later("c", 3)]);
    assert_eq!(hub.due_by(9), [due("anna", "a", 1)]);
    assert_eq!(hub.used("anna"), 0);
    assert_eq!(hub.due_by(9), [due("anna", "a", 1), due("anna", "b", 2)]);
    hub.sweep(0).unwrap();
    assert_eq!(hub.due_by(9), [due("anna", "a", 1), due("anna", "b", 2), due("berta", "c", 3)]);
}

#[test]
fn an_account_that_is_deleted_keeps_none() {
    let hub = Hub::new();
    hub.put("anna", [later("a", 1)]);
    hub.store.delete("anna").wait().unwrap();
    assert_eq!((hub.all("anna"), hub.due_by(9)), (vec![], vec![]));
    hub.put("anna", [later("a", 1)]);
    assert!(!hub.file("anna").exists());
    assert_eq!((hub.all("anna"), hub.due_by(9)), (vec![], vec![]));
}

#[test]
fn one_that_is_of_another_form_is_named_by_its_kind() {
    let hub = Hub::new();
    hub.changes("anna", |own| own.put(&wish("a", "")));
    rusqlite::Connection::open(hub.file("anna")).unwrap().execute("UPDATE records SET record = '{\"id\":\"a secret\"}'", ()).unwrap();
    let error = hub.store.look("anna", |account| account.all::<Wish>()).wait().unwrap_err();
    assert!(matches!(error, Error::Record { kind: "wish", .. }) && !error.to_string().contains("a secret"), "{error}");
}

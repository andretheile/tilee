//! What the store promises about an account's records. What the hub keeps in them is asked from outside (`e2e/api`).

mod support;

use serde_json::{Value, json};
use support::{Hub, NOW, wait};
use tilee_storage::{DueRecord, Error, Time};

fn at(second: i64) -> Time {
    Time(NOW.0 + second * 1000)
}

/// One change: `due` in seconds from now, and no record for one that goes.
fn put(kind: &str, id: &str, due: Option<i64>, record: Value) -> Value {
    json!({ "kind": kind, "id": id, "due": due.map(at), "record": record })
}

fn gone(kind: &str, id: &str) -> Value {
    json!({ "kind": kind, "id": id })
}

fn change(from: i64, to: i64, changes: &[Value]) -> Value {
    json!({ "records": { "change": { "from": from, "to": to, "changes": changes } } })
}

fn read(version: i64) -> Value {
    json!({ "records": { "read": { "version": version } } })
}

fn due(account: &str, id: &str, second: i64) -> DueRecord {
    DueRecord { account: account.into(), id: id.into(), at: at(second) }
}

#[test]
fn records_come_in_the_order_they_were_made() {
    let hub = Hub::new();
    hub.ask("anna", change(0, 1, &[put("routine", "b", None, json!({ "title": "Second letter" })), put("wish", "", None, json!("short")), put("routine", "a", None, json!(1))]));
    hub.ask("anna", change(1, 2, &[put("routine", "b", None, json!(2)), gone("wish", ""), gone("wish", "never there"), put("wish", "", None, json!("long"))]));
    assert_eq!(hub.ask("anna", read(-1)), json!({ "version": 2, "records": [["routine", "b", 2], ["routine", "a", 1], ["wish", "", "long"]] }));
    assert_eq!(hub.ask("anna", read(2)), json!(null));
    assert_eq!(hub.ask("berta", read(-1)), json!({ "version": 0, "records": [] }));
}

#[test]
fn a_change_made_from_an_older_version_does_nothing() {
    let hub = Hub::new();
    hub.ask("anna", change(0, 1, &[put("routine", "a", Some(5), json!(1))]));
    let late = hub.try_ask(hub.asked("anna", change(0, 1, &[put("routine", "a", None, json!(2)), put("routine", "b", None, json!(2))]), None));
    assert!(matches!(late, Err(Error::Outdated)));
    assert_eq!(hub.ask("anna", read(0)), json!({ "version": 1, "records": [["routine", "a", 1]] }));
    assert_eq!(hub.due("routine", at(5)), [due("anna", "a", 5)]);
}

#[test]
fn what_is_due_is_found_among_all_accounts() {
    let hub = Hub::new();
    hub.ask("anna", change(0, 1, &[put("routine", "later", Some(60), json!(1)), put("routine", "never", None, json!(1)), put("upload", "u", Some(1), json!(1))]));
    hub.ask("berta", change(0, 1, &[put("routine", "now", Some(-5), json!(1)), put("routine", "soon", Some(10), json!(1))]));
    assert_eq!(hub.due("routine", at(10)), [due("berta", "now", -5), due("berta", "soon", 10)]);
    hub.ask("berta", change(1, 2, &[put("routine", "now", Some(70), json!(1)), gone("routine", "soon")]));
    assert_eq!(hub.due("routine", at(100)), [due("anna", "later", 60), due("berta", "now", 70)]);
    hub.ask("berta", json!("forget"));
    assert_eq!(hub.due("routine", at(100)), [due("anna", "later", 60)]);
    assert_eq!(hub.due("upload", at(0)), []);
}

#[test]
fn a_store_that_starts_finds_what_is_due_in_every_file() {
    let hub = Hub::new();
    hub.ask("anna", change(0, 1, &[put("routine", "a", Some(1), json!(1))]));
    hub.close();
    let hub = Hub::of(hub.folder, json!({}));
    assert_eq!(hub.due("routine", at(1)), [due("anna", "a", 1)]);

    // Another process adds one: known once the account's records are read, or the files are swept.
    let other = Hub::of(hub.folder.clone(), json!({}));
    other.ask("anna", change(1, 2, &[put("routine", "b", Some(2), json!(1))]));
    other.ask("berta", change(0, 1, &[put("routine", "c", Some(3), json!(1))]));
    assert_eq!(hub.due("routine", at(9)), [due("anna", "a", 1)]);
    assert_eq!(hub.ask("anna", read(1))["version"], json!(2));
    assert_eq!(hub.due("routine", at(9)), [due("anna", "a", 1), due("anna", "b", 2)]);
    hub.sweep(NOW).unwrap();
    assert_eq!(hub.due("routine", at(9)), [due("anna", "a", 1), due("anna", "b", 2), due("berta", "c", 3)]);
}

#[test]
fn an_account_that_is_deleted_keeps_no_record() {
    let hub = Hub::new();
    let mut asked = hub.asked("anna", change(7, 8, &[put("routine", "a", Some(1), json!(1))]), None);
    asked.stands = false;
    assert_eq!(hub.try_ask(asked).unwrap().0, json!(null));
    assert!(!hub.file("anna").exists());
    assert_eq!(hub.due("routine", at(9)), []);
    hub.close();
    assert!(matches!(wait(|done| hub.store.due("routine".into(), at(9), NOW, done)), Err(Error::Closed)));
}

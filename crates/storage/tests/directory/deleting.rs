use serde_json::{Value, json};
use tilee_storage::Time;

use super::{HOUR, NOW, Server, later};

impl Server {
    fn deleting(&self, now: Time, question: &Value) -> Value {
        self.ask(now, &json!({ "deleting": question }))
    }

    fn begins(&self, account: &str, with: &Value) -> Value {
        self.deleting(NOW, &json!({ "begin": { "account": account, "by": "person", "with": with } }))
    }

    fn deletion(&self, account: &str) -> Value {
        self.deleting(NOW, &json!({ "one": { "account": account } }))
    }
}

#[test]
fn a_person_goes_with_the_page_accounts_that_nobody_else_manages() {
    let server = Server::with_people();
    server.ask(NOW, &json!({ "pageAccounts": { "create": { "id": "6", "handle": "club", "name": "The club", "person": "1", "limits": { "managed": 9, "inADay": null, "accounts": null }, "listed": false } } }));
    server.ask(NOW, &json!({ "pageAccounts": { "add": { "account": "6", "person": "2", "most": 9 } } }));
    server
        .does("INSERT INTO publish_sources (id, user_id, name, token_hash, widgets, sites, place, created_at, created_by) VALUES ('s', '6', 'n', '', '[]', '[]', 0, '', '1')", &[]);
    let last_manager = json!({ "Err": { "reason": "last_manager", "pageAccounts": ["choir"] } });
    for named in [json!([]), json!(["club"]), json!(["choir", "club"])] {
        assert_eq!(server.begins("1", &json!({ "these": named })), last_manager);
    }
    assert_eq!((server.deletion("1"), server.problem("carla")), (Value::Null, Value::Null));

    let begun = server.begins("1", &json!({ "these": ["choir"] }));
    assert_eq!(begun, json!({ "Ok": { "accounts": ["1", "3"], "takenOff": [{ "account": "6", "sources": [{ "id": "s", "name": "n" }] }] } }));
    assert_eq!((server.state("1"), server.state("3"), server.state("6")), (json!("deleting"), json!("deleting"), json!("served")));
    assert_eq!(server.ask(NOW, &json!({ "pageAccounts": { "owner": { "account": "6" } } })), "2");
    assert_eq!((server.begins("1", &json!("all")), server.begins("4", &json!("all"))), (json!({ "Err": { "reason": "deleting" } }), json!({ "Err": { "reason": "not_found" } })));
    let all = server.deleting(NOW, &json!("all"));
    assert_eq!(all.as_array().unwrap().iter().map(|deletion| &deletion["handle"]).collect::<Vec<_>>(), ["anna", "choir"]);
}

#[test]
fn an_account_that_is_marked_is_out_at_once() {
    let server = Server::with_people();
    let sign_in = |question: Value| server.ask(NOW, &json!({ "signIn": question }));
    for (person, session) in [("1", "a"), ("2", "b")] {
        sign_in(json!({ "start": { "person": person, "session": session } }));
    }
    sign_in(json!({ "actAs": { "session": "a", "account": "3" } }));
    let ways_in = |question: Value| server.ask(NOW, &json!({ "waysIn": question }));
    ways_in(json!({ "startReset": { "person": "2", "code": "c" } }));
    ways_in(json!({ "setAddress": { "person": "2", "address": { "lookup": "b@example.org", "display": "B@example.org" } } }));
    server.does("UPDATE users SET language = 'de', workspace_mode = 'provisioned' WHERE id = '2'", &[]);
    server.does("INSERT INTO notice_seen (user_id, key) VALUES ('1', 'share:2/tile'), ('1', 'share:3/tile')", &[]);

    server.begins("2", &json!("all"));
    server.begins("3", &json!("all"));
    let berta = json!({
        "user": "2", "handle": "berta", "kind": "person", "workspace": "provisioned", "by": "person", "startedAt": NOW.to_string(), "step": "marked", "stepAt": NOW.to_string(),
        "mailTo": "B@example.org", "language": "de", "job": null, "days": null,
    });
    assert_eq!(server.deletion("2"), berta);
    assert_eq!((sign_in(json!({ "acts": { "session": "a" } })), sign_in(json!({ "acts": { "session": "b" } }))), (json!({ "person": "1", "account": "1" }), Value::Null));
    assert_eq!(ways_in(json!({ "reset": { "code": "c" } })), Value::Null);
    assert_eq!(server.finds::<i64>("SELECT COUNT(*) FROM notice_seen"), 0);
    assert_eq!(server.finds::<i64>("SELECT COUNT(*) FROM retired_handles"), 2);
}

#[test]
fn one_process_at_a_time_goes_on_with_a_deletion() {
    let server = Server::with_people();
    server.begins("2", &json!("all"));
    let lease = |now: Time, owner: &str| server.deleting(now, &json!({ "lease": { "account": "2", "owner": owner, "until": Time(now.0 + HOUR) } })) == json!(true);
    let step = |after: &str, done: &str, owner: &str| server.deleting(NOW, &json!({ "step": { "account": "2", "after": after, "done": done, "owner": owner } })) == json!(true);
    let end = |owner: &str| server.deleting(NOW, &json!({ "end": { "account": "2", "owner": owner } })) == json!(true);
    assert!(!step("marked", "logout", "a"));
    assert!(lease(NOW, "a") && lease(later(1), "a") && !lease(later(1), "b"));
    assert!(step("marked", "logout", "a") && !step("marked", "logout", "a") && !step("logout", "mailed", "b"));
    // One that stopped has its lease until it runs out.
    assert!(!lease(later(HOUR), "b") && lease(later(HOUR + 1), "b") && !lease(later(HOUR + 2), "a"));
    server.deleting(NOW, &json!({ "release": { "account": "2", "owner": "a" } }));
    assert!(!lease(later(HOUR + 2), "a"));
    server.deleting(NOW, &json!({ "release": { "account": "2", "owner": "b" } }));
    assert!(lease(NOW, "a"));

    server.deleting(NOW, &json!({ "setJob": { "account": "2", "job": "a job" } }));
    server.deleting(NOW, &json!({ "setDays": { "account": "2", "days": 7 } }));
    let deletion = server.deletion("2");
    assert_eq!((&deletion["job"], &deletion["days"], &deletion["step"]), (&json!("a job"), &json!(7), &json!("logout")));
    assert!(!end("a") && step("logout", "mailed", "a") && !end("b") && end("a") && !end("a"));
    assert_eq!((server.deletion("2"), server.problem("berta")), (Value::Null, json!("taken")));
}

#[test]
fn an_account_that_a_backup_brings_back_is_deleted_again() {
    let server = Server::with_people();
    let keep = |retired: &Value| server.deleting(NOW, &json!({ "keepRetired": { "retired": retired } }));
    server.begins("1", &json!("all"));
    let retired = keep(&json!([]));
    assert_eq!(retired.as_array().unwrap().len(), 2);

    // The same server, whose database is older than the deletion. The copy of the retired handles is not.
    let restored = Server::with_people();
    assert_eq!(restored.deleting(NOW, &json!("deleteAgain")), json!([]));
    restored.ask(NOW, &json!({ "waysIn": { "setAddress": { "person": "1", "address": { "lookup": "a@example.org", "display": "a@example.org" } } } }));
    let long_ago = json!({ "hash": "00", "retiredAt": "2025-12-24T07:00:00.000Z" });
    let mut copy = retired.clone();
    copy.as_array_mut().unwrap().push(long_ago);
    assert_eq!(restored.deleting(NOW, &json!({ "keepRetired": { "retired": copy } })), retired);
    assert_eq!(restored.deleting(NOW, &json!("deleteAgain")), json!([["1", "3"]]));
    let deletion = restored.deletion("1");
    assert_eq!((&deletion["by"], &deletion["mailTo"]), (&json!("admin"), &Value::Null));
    assert_eq!((restored.state("2"), restored.deleting(NOW, &json!("deleteAgain"))), (json!("served"), json!([])));
}

#[test]
fn whoever_has_a_retired_handle_later_is_not_deleted() {
    let server = Server::with_people();
    server.begins("2", &json!("all"));
    server.does("DELETE FROM account_deletions", &[]);
    server.does("UPDATE users SET created_at = '2027-01-01T00:00:00.000Z' WHERE id = '2'", &[]);
    assert_eq!(server.deleting(later(HOUR), &json!("deleteAgain")), json!([]));
}

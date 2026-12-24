use serde_json::{Value, json};
use tilee_storage::Time;

use super::{DAY, HOUR, NOW, Server, later};

impl Server {
    fn workspaces(&self, now: Time, question: &Value) -> Value {
        self.ask(now, &json!({ "workspaces": question }))
    }

    fn moves(&self, account: &str, to: &str) -> Value {
        self.workspaces(NOW, &json!({ "move": { "account": account, "to": to } }))
    }

    fn board(&self, account: &str) -> Value {
        self.workspaces(NOW, &json!({ "board": { "account": account } }))
    }
}

#[test]
fn a_workspace_takes_the_hubs_board_over_and_gives_it_back() {
    let server = Server::with_people();
    assert_eq!(server.board("1"), json!({ "handover": null, "back": null }));
    assert_eq!(server.moves("1", "hub"), json!({ "from": "hub", "to": "hub", "back": null }));
    assert_eq!(server.moves("1", "byo"), json!({ "from": "hub", "to": "byo", "back": null }));
    let handover = server.board("1")["handover"].take();
    assert_eq!(handover.as_str().unwrap().len(), 40);
    // Another workspace is given the same board.
    server.moves("1", "provisioned");
    assert_eq!(server.board("1")["handover"], handover);
    let handed_over = |handover: &Value| server.workspaces(NOW, &json!({ "handedOver": { "account": "1", "handover": handover } }));
    assert_eq!((handed_over(&json!("another")), handed_over(&handover), handed_over(&handover)), (json!(false), json!(true), json!(false)));

    assert_eq!(server.moves("1", "hub"), json!({ "from": "provisioned", "to": "hub", "back": "taken" }));
    assert_eq!(server.board("1"), json!({ "handover": null, "back": "taken" }));
    assert_eq!(server.workspaces(NOW, &json!("boardsBack")), json!([{ "user": "1", "back": "taken" }]));
    let brought_back = |how: &str| server.workspaces(NOW, &json!({ "broughtBack": { "account": "1", "how": how } }));
    brought_back("waited");
    assert_eq!(server.board("1")["back"], "taken");
    brought_back("taken");
    assert_eq!((server.board("1")["back"].take(), server.moves("4", "hub")), (Value::Null, Value::Null));
}

#[test]
fn a_board_that_no_workspace_took_is_the_hubs_as_it_was() {
    let server = Server::with_people();
    server.moves("1", "byo");
    assert_eq!(server.moves("1", "hub")["back"], "waited");
    // It goes out again before it was brought back, and still nobody takes it.
    server.moves("1", "byo");
    assert_eq!((server.board("1")["back"].take(), server.moves("1", "hub")["back"].take()), (Value::Null, json!("waited")));
}

#[test]
fn an_account_has_one_token_for_its_workspace() {
    let server = Server::with_people();
    let token = || server.workspaces(NOW, &json!({ "token": { "account": "1" } }));
    let set = |account: &str, token: &str, own: bool| server.workspaces(NOW, &json!({ "setToken": { "account": account, "token": token, "own": own } }));
    let end = |token: Option<&str>| server.workspaces(NOW, &json!({ "endToken": { "account": "1", "token": token } }));
    assert_eq!((token(), set("4", "t", false), set("1", "t", true)), (Value::Null, json!(false), json!(true)));
    server.ask(NOW, &json!({ "signIn": { "token": { "token": "t", "answering": false } } }));
    assert_eq!(token(), json!({ "createdAt": NOW.to_string(), "own": true, "firstUsedAt": NOW.to_string() }));
    set("1", "u", false);
    assert_eq!(token(), json!({ "createdAt": NOW.to_string(), "own": false, "firstUsedAt": null }));
    // One that made room for another is not to end that.
    assert_eq!((end(Some("t")), end(Some("u")), end(None)), (json!(false), json!(true), json!(false)));
    set("1", "v", false);
    assert_eq!((end(None), token()), (json!(true), Value::Null));
}

#[test]
fn a_person_asks_for_a_workspace_while_there_is_a_place() {
    let server = Server::with_people();
    let request = |person: &str, places: i64, job: &str| server.workspaces(NOW, &json!({ "request": { "person": person, "places": places, "job": job, "ends": later(DAY) } }));
    let requested = || server.workspaces(NOW, &json!({ "requested": { "person": "1" } }));
    for (person, places, reason) in [("1", 0, "no_places_left"), ("3", 9, "not_found"), ("4", 9, "not_found")] {
        assert_eq!(request(person, places, "job"), json!({ "Err": { "reason": reason } }));
    }
    assert_eq!((requested(), request("1", 1, "job")), (Value::Null, json!({ "Ok": null })));
    assert_eq!(requested(), json!({ "requestedAt": NOW.to_string(), "endsAt": later(DAY).to_string() }));
    assert_eq!(server.finds::<String>("SELECT handle || ' ' || state FROM workspace_jobs WHERE id = 'job'"), "anna queued");
    assert_eq!((request("1", 9, "again"), request("2", 1, "another")), (json!({ "Err": { "reason": "not_hub" } }), json!({ "Err": { "reason": "no_places_left" } })));

    assert_eq!((server.workspaces(NOW, &json!("nextRequestEnd")), server.workspaces(later(DAY), &json!("nextRequestEnd"))), (json!(later(DAY).to_string()), Value::Null));
    assert_eq!((server.workspaces(later(HOUR), &json!("requestsOver")), server.workspaces(later(DAY), &json!("requestsOver"))), (json!([]), json!(["1"])));
    // Without a workspace the board is the hub's again, as no workspace had taken it.
    let give_up = || server.workspaces(NOW, &json!({ "giveUpRequest": { "person": "1" } }));
    assert_eq!((give_up(), give_up()), (json!({ "from": "provisioned", "to": "hub", "back": "waited" }), Value::Null));

    server.does("DELETE FROM workspace_jobs WHERE id = ?", &["job"]);
    request("1", 1, "job");
    let finish = || server.workspaces(NOW, &json!({ "finishRequest": { "person": "1" } }));
    assert_eq!((finish(), finish(), give_up()), (json!(true), json!(false), Value::Null));
    assert_eq!(server.finds::<String>("SELECT workspace_mode FROM users WHERE id = '1'"), "provisioned");
}

#[test]
fn a_workspace_uses_its_place_until_it_is_removed() {
    let server = Server::with_people();
    let used = || server.workspaces(NOW, &json!({ "places": { "total": 9 } }))["used"].take();
    // A mode alone is no workspace yet.
    server.does("UPDATE users SET workspace_mode = 'provisioned' WHERE id = ?", &["1"]);
    assert_eq!(used(), 0);
    server.workspaces(NOW, &json!({ "queueCreate": { "handle": "anna", "job": "a" } }));
    assert_eq!(used(), 1);
    server.does("UPDATE workspace_jobs SET state = 'failed'", &[]);
    assert_eq!(used(), 0);
    server.gives_token("1", "t", false);
    // A workspace that the person runs takes none.
    server.gives_token("2", "u", true);
    assert_eq!(used(), 1);

    server.delete("1", "marked");
    server.does("DELETE FROM users WHERE id = ?", &["1"]);
    assert_eq!(used(), 0);
    for (job, uses) in [("a job", 1), ("removed", 0), ("none", 0), ("no_provisioner", 1)] {
        server.does("UPDATE account_deletions SET job = ?", &[job]);
        assert_eq!(used(), uses, "{job}");
    }
    let add = || server.workspaces(NOW, &json!({ "addRemoval": { "handle": "anna", "deletedAt": "2026-12-24T07:00:00.000Z", "until": "2026-12-31", "reason": "no_provisioner" } }));
    assert_eq!((add(), add(), used()), (json!(true), json!(false), json!(1)));
    server.does("DELETE FROM account_deletions", &[]);
    assert_eq!(used(), 1);
    let removal = json!([{ "handle": "anna", "deletedAt": "2026-12-24T07:00:00.000Z", "since": NOW.to_string(), "until": "2026-12-31", "reason": "no_provisioner" }]);
    assert_eq!(server.workspaces(NOW, &json!("removals")), removal);
    let end = || server.workspaces(NOW, &json!({ "endRemoval": { "handle": "anna" } }));
    assert_eq!((end(), end(), used()), (json!(true), json!(false), json!(0)));
}

use serde_json::{Value, json};
use tilee_storage::Time;

use super::{DAY, NOW, Server, later};

impl Server {
    fn problem_at(&self, now: Time, handle: &str, invite: Option<&str>, listed: bool) -> Value {
        self.ask(now, &json!({ "handles": { "problem": { "handle": handle, "invite": invite, "listed": listed } } }))["reason"].take()
    }

    pub fn problem(&self, handle: &str) -> Value {
        self.problem_at(NOW, handle, None, false)
    }
}

#[test]
fn an_account_cannot_have_a_name_that_is_the_servers_or_passes_for_it() {
    let server = Server::with_people();
    for handle in ["carla", "c-1", "123a"] {
        assert_eq!(server.problem(handle), Value::Null, "{handle}");
    }
    for handle in ["", "Carla", "-carla", "carla's"] {
        assert_eq!(server.problem(handle), "invalid", "{handle}");
    }
    // Two characters are few enough for the server's own addresses, and a number passes for an account's id.
    for handle in ["admin", "api", "support", "tilee", "ab", "812383687037029"] {
        assert_eq!(server.problem(handle), "reserved", "{handle}");
    }
}

#[test]
fn a_handle_is_taken_while_anything_goes_by_it() {
    let server = Server::with_people();
    assert_eq!((server.problem("anna"), server.problem("choir")), (json!("taken"), json!("taken")));
    server.delete("2", "marked");
    server.does("DELETE FROM users WHERE id = ?", &["2"]);
    assert_eq!(server.problem("berta"), "taken");
    server.does("DELETE FROM account_deletions WHERE user_id = ?", &["2"]);
    assert_eq!(server.problem("berta"), Value::Null);

    server.ask(NOW, &json!({ "workspaces": { "addRemoval": { "handle": "berta", "deletedAt": "", "until": "", "reason": "no_provisioner" } } }));
    assert_eq!(server.problem("berta"), "taken");

    assert_eq!(server.invites("i", Some("carla"))["Ok"]["handle"], "carla");
    assert_eq!((server.problem("carla"), server.problem_at(NOW, "carla", Some("code of i"), false)), (json!("taken"), Value::Null));
    assert_eq!(server.problem_at(later(7 * DAY), "carla", None, false), Value::Null);
}

#[test]
fn a_handle_is_retired_for_a_year() {
    let server = Server::with_people();
    server.ask(NOW, &json!({ "deleting": { "begin": { "account": "2", "by": "person", "with": "all" } } }));
    server.does("DELETE FROM users WHERE id = ?", &["2"]);
    server.does("DELETE FROM account_deletions WHERE user_id = ?", &["2"]);
    let is_retired = |now: Time, handle: &str| server.ask(now, &json!({ "handles": { "isRetired": { "handle": handle } } }));
    assert_eq!((is_retired(NOW, "berta"), is_retired(NOW, "carla")), (json!(true), json!(false)));
    let year = later(365 * DAY);
    assert_eq!((server.problem_at(Time(year.0 - 1), "berta", None, false), server.problem_at(year, "berta", None, false)), (json!("taken"), Value::Null));
    server.ask(year, &json!("forgetEnded"));
    assert_eq!(server.finds::<i64>("SELECT COUNT(*) FROM retired_handles"), 0);
}

#[test]
fn a_workspace_on_a_machine_keeps_its_handle_from_others() {
    let server = Server::with_people();
    let inventory = json!({ "workspaces": [{ "handle": "carla" }, { "handle": "dora" }] }).to_string();
    server.does("INSERT INTO provisioners (machine, token_hash, created_at, reported_at, inventory) VALUES ('cloud', 'h', '', '2026-12-24T00:00:00.000Z', ?)", &[&inventory]);
    server.does("INSERT INTO provisioners (machine, token_hash, created_at, inventory) VALUES ('old', 'i', '', ?)", &["no JSON"]);
    assert_eq!(server.problem("carla"), "taken");
    // Unless an administrator says that it is the new account's own.
    assert_eq!(server.problem_at(NOW, "carla", None, true), Value::Null);
    let invited =
        server.ask(NOW, &json!({ "joining": { "invite": { "id": "i", "code": "code of i", "handle": "carla", "note": null, "madeBy": null, "places": 9, "listed": true } } }));
    assert_eq!((invited["Ok"]["handle"].clone(), server.problem_at(NOW, "carla", Some("code of i"), false)), (json!("carla"), Value::Null));
    let listed = |handle: &str| server.ask(NOW, &json!({ "handles": { "listed": { "handle": handle } } }));
    assert_eq!((listed("dora"), listed("emma")), (json!({ "machine": "cloud", "reportedAt": "2026-12-24T00:00:00.000Z" }), Value::Null));
}

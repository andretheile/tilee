use serde_json::{Value, json};
use tilee_storage::Time;

use super::{DAY, HOUR, NOW, Server, later};

impl Server {
    fn page_accounts(&self, now: Time, question: &Value) -> Value {
        self.ask(now, &json!({ "pageAccounts": question }))
    }

    /// Asks for a page account of this name for a person, and has its id or why there is none.
    fn makes(&self, now: Time, person: &str, handle: &str, limits: &Value) -> Value {
        let id = format!("id of {handle}");
        let mut made = self.page_accounts(now, &json!({ "create": { "id": id, "handle": handle, "name": "A name", "person": person, "limits": limits, "listed": false } }));
        if made["Err"].is_null() { made["Ok"]["id"].take() } else { made["Err"].take() }
    }

    fn handles(&self, question: &Value) -> Vec<String> {
        self.page_accounts(NOW, question).as_array().unwrap().iter().map(|account| account["handle"].as_str().unwrap().to_owned()).collect()
    }

    /// A program of a person's publishes tiles to the page account.
    fn publishes(&self, account: &str, person: &str, source: &str) {
        let sql = "INSERT INTO publish_sources (id, user_id, name, token_hash, widgets, sites, place, created_at, created_by) VALUES (?1, ?2, ?1, ?1, '[]', '[]', 0, ?1, ?3)";
        self.does(sql, &[source, account, person]);
    }
}

fn reason(reason: &str) -> Value {
    json!({ "reason": reason })
}

#[test]
fn whoever_makes_a_page_account_owns_it() {
    let server = Server::with_people();
    let limits = json!({ "managed": 3, "inADay": null, "accounts": null });
    assert_eq!(server.makes(NOW, "2", "club", &limits), "id of club");
    let club = "id of club";
    assert_eq!(server.page_accounts(NOW, &json!({ "owner": { "account": club } })), "2");
    let manages = |person: &str, account: &str| server.page_accounts(NOW, &json!({ "manages": { "person": person, "account": account } })) == json!(true);
    assert!(manages("2", club) && !manages("1", club) && !manages("2", "1"));
    let add = |person: &str, most: i64| server.page_accounts(later(HOUR), &json!({ "add": { "account": club, "person": person, "most": most } }));
    assert_eq!((add("1", 1), add("3", 9)), (json!({ "Err": reason("too_many") }), json!({ "Err": reason("not_a_person") })));
    assert_eq!((add("1", 2), add("1", 2)), (json!({ "Ok": true }), json!({ "Ok": false })));
    assert_eq!(server.handles(&json!({ "managers": { "account": club } })), ["berta", "anna"]);
    assert_eq!(server.handles(&json!({ "managedBy": { "person": "1" } })), ["club", "choir"]);
    assert_eq!(server.handles(&json!({ "onlyManagedBy": { "person": "1" } })), ["choir"]);

    // Whoever is being deleted owns nothing any longer.
    server.delete("2", "marked");
    assert_eq!(server.page_accounts(NOW, &json!({ "owner": { "account": club } })), "1");
    assert_eq!(server.handles(&json!({ "onlyManagedBy": { "person": "1" } })), ["choir", "club"]);
}

#[test]
fn a_person_makes_so_many_page_accounts() {
    let server = Server::with_people();
    let limits = |managed: i64, in_a_day: Option<i64>, accounts: Option<i64>| json!({ "managed": managed, "inADay": in_a_day, "accounts": accounts });
    assert_eq!(server.makes(NOW, "1", "club", &limits(1, None, None)), reason("too_many"));
    assert_eq!(server.makes(NOW, "3", "club", &limits(9, None, None)), reason("not_a_person"));
    assert_eq!(server.makes(NOW, "1", "berta", &limits(9, None, None)), reason("taken"));
    assert_eq!(server.makes(NOW, "1", "club", &limits(9, None, Some(3))), reason("accounts_full"));

    // Two in a day, also when the first is deleted again.
    assert_eq!(server.makes(NOW, "1", "club", &limits(9, Some(2), Some(9))), "id of club");
    server.does("DELETE FROM users WHERE handle = ?", &["club"]);
    assert_eq!(server.makes(later(HOUR), "1", "team-a", &limits(9, Some(2), None)), "id of team-a");
    let too_many = json!({ "reason": "too_many_today", "retryAt": later(DAY).to_string() });
    assert_eq!(server.makes(later(2 * HOUR), "1", "team-b", &limits(9, Some(2), None)), too_many);
    // Nobody counts those that whoever runs the server makes.
    assert_eq!(server.makes(later(2 * HOUR), "1", "team-b", &limits(9, None, None)), "id of team-b");
    assert_eq!(server.makes(later(DAY), "1", "team-c", &limits(9, Some(2), None)), "id of team-c");
}

#[test]
fn a_manager_may_leave_and_only_the_owner_takes_another_off() {
    let server = Server::with_people();
    server.joins("5", "carla");
    for person in ["2", "5"] {
        server.page_accounts(later(HOUR), &json!({ "add": { "account": "3", "person": person, "most": 9 } }));
    }
    let sign_in = |question: Value| server.ask(NOW, &json!({ "signIn": question }));
    sign_in(json!({ "start": { "person": "2", "session": "b" } }));
    sign_in(json!({ "actAs": { "session": "b", "account": "3" } }));
    server.publishes("3", "2", "s");
    server.publishes("3", "2", "r");
    server.publishes("3", "1", "of anna");

    let remove = |person: &str, asker: &str| server.page_accounts(NOW, &json!({ "remove": { "account": "3", "person": person, "asker": asker } }));
    assert_eq!((remove("2", "5"), remove("1", "2")), (json!({ "Err": reason("not_owner") }), json!({ "Err": reason("not_owner") })));
    assert_eq!(remove("4", "1"), json!({ "Err": reason("not_found") }));
    assert_eq!(remove("2", "1"), json!({ "Ok": [{ "id": "r", "name": "r" }, { "id": "s", "name": "s" }] }));
    assert_eq!(server.finds::<String>("SELECT group_concat(id) FROM publish_sources"), "of anna");
    assert_eq!(sign_in(json!({ "acts": { "session": "b" } })), json!({ "person": "2", "account": "2" }));

    // The owner leaves, and the next one is it.
    assert_eq!(remove("1", "1")["Ok"][0]["id"], "of anna");
    assert_eq!(server.page_accounts(NOW, &json!({ "owner": { "account": "3" } })), "5");
    assert_eq!(remove("5", "5"), json!({ "Err": reason("last") }));
}

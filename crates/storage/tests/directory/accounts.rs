use serde_json::{Value, json};

use super::{NOW, Server, later};

impl Server {
    fn accounts(&self, question: &Value) -> Value {
        self.ask(NOW, &json!({ "accounts": question }))
    }

    pub fn state(&self, account: &str) -> Value {
        self.accounts(&json!({ "state": { "id": account } }))
    }

    pub fn choices(&self, account: &str) -> Value {
        self.accounts(&json!({ "choices": { "account": account } }))
    }
}

#[test]
fn an_account_is_known_by_its_id_and_by_its_handle() {
    let server = Server::with_people();
    let choir = json!({ "id": "3", "handle": "choir", "name": "The choir", "createdAt": "2026-12-01T00:00:00.000Z", "kind": "page", "workspaceMode": "hub" });
    assert_eq!(server.accounts(&json!({ "account": { "id": "3" } })), choir);
    assert_eq!(server.accounts(&json!({ "called": { "handle": "choir" } })), choir);
    assert_eq!(server.accounts(&json!({ "account": { "id": "choir" } })), Value::Null);
    server.accounts(&json!({ "rename": { "account": "3", "name": "The big choir" } }));
    assert_eq!(server.accounts(&json!({ "account": { "id": "3" } }))["name"], "The big choir");
}

#[test]
fn an_account_is_there_and_served_until_its_deletion_is_done() {
    let server = Server::with_people();
    assert_eq!((server.state("1"), server.state("4")), (json!("served"), json!("unknown")));
    server.suspend("1");
    // Nobody who is served manages the choir any more.
    assert_eq!((server.state("1"), server.state("3")), (json!("suspended"), json!("suspended")));
    server.delete("2", "marked");
    assert_eq!(server.state("2"), "deleting");
    server.does("DELETE FROM users WHERE id = ?", &["2"]);
    assert_eq!(server.state("2"), "deleted");
    // Who deletes the rest of it still knows whose it was.
    assert_eq!(server.accounts(&json!({ "handle": { "id": "2" } })), "berta");
    assert_eq!(server.accounts(&json!({ "called": { "handle": "berta" } })), Value::Null);
    server.does("DELETE FROM account_deletions WHERE user_id = ?", &["2"]);
    assert_eq!((server.state("2"), server.accounts(&json!({ "handle": { "id": "2" } }))), (json!("unknown"), Value::Null));
}

#[test]
fn an_account_that_is_being_deleted_does_not_count() {
    let server = Server::with_people();
    assert_eq!(server.accounts(&json!("count")), json!({ "accounts": 3, "persons": 2 }));
    server.suspend("1");
    server.delete("2", "marked");
    assert_eq!(server.accounts(&json!("count")), json!({ "accounts": 2, "persons": 1 }));
}

#[test]
fn an_account_has_what_it_chose() {
    let server = Server::with_people();
    assert_eq!(server.choices("1"), json!({ "language": null, "timezone": null, "terms": null, "hasPassword": false, "builder": true }));
    let language = |language: &str, first: bool| server.accounts(&json!({ "setLanguage": { "account": "1", "language": language, "first": first } }));
    language("de", true);
    language("fr", true);
    assert_eq!(server.choices("1")["language"], "de");
    language("fr", false);
    let timezone = |timezone: &str| server.accounts(&json!({ "setTimezone": { "account": "1", "timezone": timezone } }));
    assert_eq!((timezone("Europe/Berlin"), timezone("Europe/Berlin")), (json!(true), json!(false)));
    let accept = |person: &str| server.accounts(&json!({ "acceptTerms": { "person": person, "terms": "the hash of the terms" } }));
    assert_eq!((accept("1"), accept("3"), accept("4")), (json!(true), json!(false), json!(false)));
    assert_eq!(
        server.choices("1"),
        json!({ "language": "fr", "timezone": "Europe/Berlin", "terms": { "hash": "the hash of the terms", "at": NOW.to_string() }, "hasPassword": false, "builder": true }),
    );
    assert_eq!(server.choices("4"), Value::Null);
}

#[test]
fn an_administrator_takes_the_builder_from_a_person_and_gives_it_back() {
    let server = Server::with_people();
    let set = |person: &str, on: bool| server.accounts(&json!({ "setBuilder": { "person": person, "on": on } }));
    assert_eq!((set("1", true), set("1", false), set("1", false)), (json!({ "Ok": false }), json!({ "Ok": true }), json!({ "Ok": false })));
    assert_eq!((server.choices("1")["builder"].clone(), server.choices("2")["builder"].clone()), (json!(false), json!(true)));
    assert_eq!((set("1", true), server.choices("1")["builder"].clone()), (json!({ "Ok": true }), json!(true)));
    assert_eq!((set("3", false), set("4", false)), (json!({ "Err": { "reason": "not_a_person" } }), json!({ "Err": { "reason": "not_found" } })));

    assert_eq!(server.accounts(&json!("builderForNew")), true);
    server.accounts(&json!({ "setBuilderForNew": { "on": false } }));
    assert_eq!(server.accounts(&json!("builderForNew")), false);
    server.joins("5", "carla");
    assert_eq!((server.choices("5")["builder"].clone(), server.choices("1")["builder"].clone()), (json!(false), json!(true)));
}

#[test]
fn a_suspended_account_is_signed_out_and_nobody_acts_for_it() {
    let server = Server::with_people();
    let sign_in = |question: Value| server.ask(NOW, &json!({ "signIn": question }));
    sign_in(json!({ "start": { "person": "1", "session": "a" } }));
    sign_in(json!({ "actAs": { "session": "a", "account": "3" } }));
    sign_in(json!({ "start": { "person": "2", "session": "b" } }));
    let suspend = |account: &str, suspended: bool| server.accounts(&json!({ "suspend": { "account": account, "suspended": suspended } }));
    assert_eq!((suspend("3", true), suspend("3", true), suspend("2", true)), (json!(true), json!(false), json!(true)));
    assert_eq!((suspend("3", false), suspend("2", false), suspend("2", false)), (json!(true), json!(true), json!(false)));
    let acts = |session: &str| server.ask(later(1), &json!({ "signIn": { "acts": { "session": session } } }));
    assert_eq!((acts("a"), acts("b")), (json!({ "person": "1", "account": "1" }), Value::Null));
}

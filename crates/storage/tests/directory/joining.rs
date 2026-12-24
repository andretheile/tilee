use serde_json::{Value, json};
use tilee_storage::Time;

use super::{DAY, HOUR, NOW, Server, later};

/// A person who signs in with a password alone.
fn person(id: &str, handle: &str) -> Value {
    json!({ "id": id, "handle": handle, "name": handle.to_uppercase(), "password": "a hash", "language": null, "timezone": null, "terms": null, "address": null, "identity": null })
}

fn with(mut person: Value, more: Value) -> Value {
    let Value::Object(more) = more else { panic!("no object") };
    person.as_object_mut().unwrap().extend(more);
    person
}

impl Server {
    fn joining(&self, now: Time, question: &Value) -> Value {
        self.ask(now, &json!({ "joining": question }))
    }

    /// Makes the invitation `i`, whose code has the hash "code of i", on a server with nine places.
    pub fn invites(&self, id: &str, handle: Option<&str>) -> Value {
        let invitation = json!({ "id": id, "code": format!("code of {id}"), "handle": handle, "note": null, "madeBy": "1", "places": 9, "listed": false });
        self.joining(NOW, &json!({ "invite": invitation }))
    }

    fn accept(&self, id: &str, person: &Value, workspace: &Value) -> Value {
        self.joining(NOW, &json!({ "accept": { "code": format!("code of {id}"), "person": person, "workspace": workspace } }))
    }

    /// Somebody comes by themselves.
    pub fn joins(&self, id: &str, handle: &str) {
        let made = self.joining(NOW, &json!({ "register": { "person": person(id, handle), "accounts": 99, "persons": null } }));
        assert_eq!(made["Ok"]["handle"], handle, "{made}");
    }
}

fn refused(reason: &str) -> Value {
    json!({ "Err": { "reason": reason } })
}

#[test]
fn an_invitation_makes_one_account() {
    let server = Server::with_people();
    assert_eq!(
        server.invites("i", None),
        json!({ "Ok": { "id": "i", "note": null, "createdAt": "2026-12-24T08:00:00.000Z", "expiresAt": "2026-12-31T08:00:00.000Z", "state": "open", "endedAt": null, "madeBy": "anna", "handle": null, "account": null } }),
    );
    assert_eq!(server.joining(NOW, &json!({ "open": { "code": "code of i" } })), json!({ "id": "i", "handle": null }));
    let carla = with(
        person("5", "carla"),
        json!({
            "language": "de", "timezone": "Europe/Berlin", "terms": "the hash of the terms",
            "address": { "lookup": "carla@example.org", "display": "Carla@example.org" },
            "identity": { "id": "n", "provider": "example", "issuer": "https://issuer.example", "subject": "s" },
        }),
    );
    let made = server.accept("i", &carla, &Value::Null);
    assert_eq!(made, json!({ "Ok": { "id": "5", "handle": "carla", "name": "CARLA", "createdAt": NOW.to_string(), "kind": "person", "workspaceMode": "hub" } }));
    let chose = json!({ "language": "de", "timezone": "Europe/Berlin", "terms": { "hash": "the hash of the terms", "at": NOW.to_string() }, "hasPassword": true, "builder": true });
    assert_eq!(server.choices("5"), chose);
    let ways_in = |question: Value| server.ask(NOW, &json!({ "waysIn": question }));
    assert_eq!(ways_in(json!({ "address": { "account": "5" } })), json!({ "lookup": "carla@example.org", "display": "Carla@example.org", "verifiedAt": NOW.to_string() }));
    assert_eq!(ways_in(json!({ "identity": { "issuer": "https://issuer.example", "subject": "s" } }))["userId"], "5");

    let invitation = server.joining(NOW, &json!({ "invitation": { "id": "i" } }));
    assert_eq!((&invitation["state"], &invitation["account"]), (&json!("used"), &json!({ "handle": "carla", "name": "CARLA" })));
    assert_eq!(server.accept("i", &person("6", "dora"), &Value::Null), refused("invalid_invite"));
}

#[test]
fn nothing_is_left_of_an_account_that_is_refused() {
    let server = Server::with_people();
    server.invites("i", None);
    server.invites("j", Some("carla"));
    server.joining(
        NOW,
        &json!({ "register": { "accounts": 99, "persons": null, "person": with(person("5", "emma"), json!({
        "address": { "lookup": "emma@example.org", "display": "emma@example.org" },
        "identity": { "id": "n", "provider": "example", "issuer": "issuer", "subject": "emma" },
    })) } }),
    );
    server.delete("2", "marked");
    server.does("DELETE FROM users WHERE id = ?", &["2"]);
    for (invitation, who, reason) in [
        ("none", person("6", "dora"), "invalid_invite"),
        ("j", person("6", "dora"), "handle_mismatch"),
        ("i", person("6", "carla"), "taken"),
        ("i", person("6", "anna"), "taken"),
        ("i", person("6", "admin"), "reserved"),
        ("i", person("6", "Dora"), "invalid"),
        // Somebody else has the id, or had it and is not deleted to the end.
        ("i", person("1", "dora"), "id_taken"),
        ("i", person("2", "dora"), "id_taken"),
        ("i", with(person("6", "dora"), json!({ "address": { "lookup": "emma@example.org", "display": "Emma@example.org" } })), "address_taken"),
        ("i", with(person("6", "dora"), json!({ "identity": { "id": "m", "provider": "example", "issuer": "issuer", "subject": "emma" } })), "identity_taken"),
    ] {
        assert_eq!(server.accept(invitation, &who, &Value::Null), refused(reason), "{invitation} {who}");
    }
    assert_eq!(server.state("6"), "unknown");
    // The invitations can still be used.
    assert_eq!(server.accept("j", &person("6", "carla"), &Value::Null)["Ok"]["id"], "6");
    assert_eq!(server.accept("i", &person("7", "dora"), &Value::Null)["Ok"]["id"], "7");
}

#[test]
fn an_invitation_holds_a_place_and_its_workspace_uses_it() {
    let server = Server::with_people();
    let places = |total: i64| server.ask(NOW, &json!({ "workspaces": { "places": { "total": total } } }));
    let invite = |id: &str| {
        server.joining(NOW, &json!({ "invite": { "id": id, "code": format!("code of {id}"), "handle": null, "note": "a note", "madeBy": null, "places": 2, "listed": false } }))
    };
    assert_eq!((invite("i")["Ok"]["note"].clone(), invite("j")["Ok"]["madeBy"].clone()), (json!("a note"), Value::Null));
    assert_eq!((places(2), invite("k")), (json!({ "total": 2, "used": 0, "held": 2, "left": 0 }), refused("no_places_left")));

    let workspace = json!({ "places": 2, "onboarding": true, "job": "a job" });
    assert_eq!(server.accept("i", &person("5", "carla"), &workspace)["Ok"]["workspaceMode"], "provisioned");
    assert_eq!(places(2), json!({ "total": 2, "used": 1, "held": 1, "left": 0 }));
    let job = "SELECT id || ' ' || handle || ' ' || type || ' ' || state FROM workspace_jobs";
    assert_eq!((server.finds::<String>(job), server.finds::<String>("SELECT user_id FROM onboarding")), ("a job carla create queued".into(), "5".into()));

    // The server got smaller meanwhile. A board on the hub needs no place.
    assert_eq!(server.accept("j", &person("6", "dora"), &json!({ "places": 1, "onboarding": true, "job": null })), refused("no_places_left"));
    assert_eq!(server.accept("j", &person("6", "dora"), &Value::Null)["Ok"]["workspaceMode"], "hub");
    assert_eq!(places(2), json!({ "total": 2, "used": 1, "held": 0, "left": 1 }));
}

#[test]
fn an_invitation_ends_after_a_week_or_when_it_is_withdrawn() {
    let server = Server::with_people();
    server.invites("i", None);
    server.invites("j", None);
    let withdraw = |id: &str| server.joining(later(HOUR), &json!({ "withdraw": { "id": id } }));
    assert_eq!((withdraw("j")["Ok"]["state"].clone(), withdraw("j"), withdraw("k")), (json!("withdrawn"), refused("ended"), refused("not_found")));
    let opens = |now: Time, id: &str| !server.joining(now, &json!({ "open": { "code": format!("code of {id}") } })).is_null();
    let end = later(7 * DAY);
    assert_eq!((opens(later(HOUR), "j"), opens(Time(end.0 - 1), "i"), opens(end, "i")), (false, true, false));

    assert_eq!((server.joining(NOW, &json!("nextEnd")), server.joining(end, &json!("nextEnd"))), (json!(end.to_string()), Value::Null));
    let ran_out = |now: Time, since: Time| server.joining(now, &json!({ "anyRanOut": { "since": since } }));
    assert_eq!((ran_out(Time(end.0 - 1), NOW), ran_out(end, NOW), ran_out(later(8 * DAY), end)), (json!(false), json!(true), json!(false)));

    let states = |now: Time| -> Vec<(Value, Value)> {
        let all = server.joining(now, &json!("invitations"));
        all.as_array().unwrap().iter().map(|invitation| (invitation["id"].clone(), invitation["state"].clone())).collect()
    };
    assert_eq!(states(later(HOUR)), [(json!("i"), json!("open")), (json!("j"), json!("withdrawn"))]);
    assert_eq!(states(end), [(json!("i"), json!("expired")), (json!("j"), json!("withdrawn"))]);
    // What ended is kept for 90 days.
    assert_eq!(states(later(90 * DAY + HOUR)), [(json!("i"), json!("expired"))]);
    assert_eq!(states(Time(end.0 + 90 * DAY)), []);
}

#[test]
fn a_server_takes_so_many_accounts_and_so_many_persons() {
    let server = Server::with_people();
    let register = |id: &str, handle: &str, accounts: i64, persons: Option<i64>| {
        let made = server.joining(NOW, &json!({ "register": { "person": person(id, handle), "accounts": accounts, "persons": persons } }));
        made["Err"]["reason"].as_str().map(str::to_owned)
    };
    assert_eq!(register("5", "carla", 3, None).as_deref(), Some("accounts_full"));
    assert_eq!(register("5", "carla", 9, Some(2)).as_deref(), Some("accounts_full"));
    assert_eq!(register("5", "anna", 9, None).as_deref(), Some("taken"));
    assert_eq!(register("5", "carla", 4, Some(3)), None);
    // Whoever is being deleted has left.
    assert_eq!(register("6", "dora", 4, Some(3)).as_deref(), Some("accounts_full"));
    server.delete("2", "marked");
    assert_eq!(register("6", "dora", 4, Some(3)), None);
}

#[test]
fn sign_ups_without_an_invitation_wait_for_each_other() {
    let server = Server::with_people();
    let sign_up = |ms: i64, client: &str, address: &str| server.joining(later(ms), &json!({ "signUp": { "client": client, "address": address } }));
    let held_back = |ms: i64, client: &str, address: &str| {
        let limits = json!({ "perDay": 4, "perClient": 2, "againAfterMs": 10 * HOUR });
        let held = server.joining(later(ms), &json!({ "heldBack": { "client": client, "address": address, "limits": limits } }));
        held["limit"].as_str().map(|limit| (limit.to_owned(), held["retryAfterMs"].as_i64().unwrap()))
    };
    assert_eq!(held_back(0, "a", "x"), None);
    sign_up(0, "a", "x");
    assert_eq!(held_back(HOUR, "b", "x"), Some(("address".into(), 9 * HOUR)));
    assert_eq!((held_back(HOUR, "a", "y"), held_back(10 * HOUR, "a", "x")), (None, None));
    sign_up(HOUR, "a", "y");
    assert_eq!(held_back(2 * HOUR, "a", "z"), Some(("client".into(), 22 * HOUR)));
    sign_up(2 * HOUR, "b", "z");
    sign_up(3 * HOUR, "c", "u");
    assert_eq!(held_back(4 * HOUR, "d", "v"), Some(("day".into(), 20 * HOUR)));
    assert_eq!((held_back(DAY, "d", "v"), held_back(DAY, "a", "z")), (None, None));
    // Nobody can say from the file who signed up more than a day ago.
    assert_eq!(server.finds::<i64>("SELECT COUNT(*) FROM open_signups"), 3);
}

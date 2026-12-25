use serde_json::{Value, json};
use tilee_storage::Time;

use super::{DAY, NOW, Server, later};

impl Server {
    fn ways_in(&self, question: &Value) -> Value {
        self.ask(NOW, &json!({ "waysIn": question }))
    }

    /// Gives a person one of everything that lets somebody, or something, act for them.
    fn lets_in(&self, person: &str) {
        for sql in [
            "INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES ('session of ' || ?1, ?1, '2026-12-24T00:00:00.000Z', '2026-12-24T00:00:00.000Z')",
            "INSERT INTO devices (id, user_id, endpoint, p256dh, auth, label, created_at) VALUES (?1, ?1, ?1, '', '', '', '')",
            "INSERT INTO channel_links (user_id, channel, since) VALUES (?1, 'device', '')",
            "INSERT INTO device_waits (user_id, key, began_at, told) VALUES (?1, 'k', 0, 0)",
            "INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, rp_id, origin, name, device_type, created_at) VALUES (?1, ?1, ?1, x'', -7, '', '', '', '', '')",
            "INSERT INTO connectors (id, user_id, name, hash, created_at, first_used_at) VALUES (?1, ?1, '', ?1, '', '')",
            "INSERT INTO oauth_grants (id, user_id, client_id, client_name, redirect_host, scope, rotates, created_at) VALUES (?1, ?1, '', '', '', '', 0, 0)",
            "INSERT INTO oauth_codes (hash, user_id, client_id, client_name, redirect_uri, redirect_host, challenge, scope, rotates, expires_at) VALUES (?1, ?1, '', '', '', '', '', '', 0, 0)",
        ] {
            self.does(sql, &[person]);
        }
        self.gives_token(person, &format!("token of {person}"), true);
        self.ways_in(&json!({ "startReset": { "person": person, "code": format!("link for {person}") } }));
        self.ways_in(&json!({ "addIdentity": { "person": person, "identity": { "id": person, "provider": "example", "issuer": "issuer", "subject": person } } }));
    }

    /// How many of each are left.
    fn left(&self, person: &str) -> Vec<i64> {
        let kinds = [
            "sessions",
            "devices",
            "channel_links",
            "device_waits",
            "passkeys",
            "(SELECT * FROM connectors WHERE hash IS NOT NULL)",
            "oauth_grants",
            "oauth_codes",
            "workspace_tokens",
            "(SELECT * FROM password_resets WHERE used_at IS NULL)",
            "account_identities",
        ];
        kinds.iter().map(|kind| self.finds(&format!("SELECT COUNT(*) FROM {kind} WHERE user_id = '{person}'"))).collect()
    }

    fn resets(&self, now: Time, code: &str) -> Value {
        self.ask(now, &json!({ "waysIn": { "reset": { "code": code } } }))
    }
}

#[test]
fn a_new_password_ends_every_other_way_in() {
    let server = Server::with_people();
    for person in ["1", "2"] {
        server.does("UPDATE users SET workspace_mode = 'byo' WHERE id = ?", &[person]);
        server.lets_in(person);
        assert_eq!(server.left(person), [1; 11]);
    }
    let set = server.ways_in(&json!({ "setPassword": { "person": "1", "password": "a hash" } }));
    // The person's own workspace is out too, so the board is the hub's again.
    assert_eq!((&set["user"]["workspaceMode"], &set["passkeysRemoved"], &set["identitiesRemoved"]), (&json!("hub"), &json!(1), &json!(1)));
    assert_eq!(set["move"], json!({ "from": "byo", "to": "hub", "back": "taken" }));
    assert_eq!((server.left("1"), server.left("2")), (vec![0; 11], vec![1; 11]));
    assert_eq!(server.ways_in(&json!({ "password": { "person": "1" } })), "a hash");

    // By a link it is the same.
    assert_eq!(server.ways_in(&json!({ "finishReset": { "code": "link for 2", "password": "another" } }))["move"]["back"], "taken");
    assert_eq!(server.left("2"), [0; 11]);
}

#[test]
fn a_workspace_that_the_server_made_stays_when_its_person_gets_a_new_password() {
    let server = Server::with_people();
    server.does("UPDATE users SET workspace_mode = 'provisioned' WHERE id = ?", &["1"]);
    server.gives_token("1", "t", false);
    let set = server.ways_in(&json!({ "setPassword": { "person": "1", "password": "a hash" } }));
    assert_eq!((&set["user"]["workspaceMode"], &set["move"]), (&json!("provisioned"), &Value::Null));
    assert_eq!(server.finds::<String>("SELECT hash FROM workspace_tokens"), "t");
}

#[test]
fn only_a_person_has_a_password() {
    let server = Server::with_people();
    assert_eq!(server.ways_in(&json!({ "password": { "person": "1" } })), "");
    for account in ["3", "4"] {
        assert_eq!(server.ways_in(&json!({ "password": { "person": account } })), Value::Null);
        assert_eq!(server.ways_in(&json!({ "setPassword": { "person": account, "password": "a hash" } })), Value::Null);
        assert_eq!(server.ways_in(&json!({ "startReset": { "person": account, "code": "c" } })), false);
    }
}

#[test]
fn a_link_for_a_new_password_can_be_used_once_within_a_day() {
    let server = Server::with_people();
    let start = |code: &str| server.ways_in(&json!({ "startReset": { "person": "1", "code": code } }));
    assert_eq!((start("a"), start("b")), (json!(true), json!(true)));
    assert_eq!((server.resets(NOW, "a"), server.resets(NOW, "b")), (Value::Null, json!("1")));
    assert_eq!((server.resets(later(DAY - 1), "b"), server.resets(later(DAY), "b")), (json!("1"), Value::Null));
    let finish = |code: &str, password: &str| server.ways_in(&json!({ "finishReset": { "code": code, "password": password } }));
    assert_eq!((finish("a", "first"), finish("b", "second")["user"]["id"].clone(), finish("b", "third")), (Value::Null, json!("1"), Value::Null));
    assert_eq!(server.ways_in(&json!({ "password": { "person": "1" } })), "second");
    server.ask(NOW, &json!("forgetEnded"));
    assert_eq!(server.finds::<i64>("SELECT COUNT(*) FROM password_resets"), 0);
}

#[test]
fn an_address_is_one_persons() {
    let server = Server::with_people();
    let set = |person: &str, lookup: &str| server.ways_in(&json!({ "setAddress": { "person": person, "address": { "lookup": lookup, "display": lookup.to_uppercase() } } }));
    assert_eq!(server.ways_in(&json!("anyAddress")), false);
    assert_eq!(set("1", "a@example.org"), json!({ "Ok": null }));
    let first = json!({ "lookup": "a@example.org", "display": "A@EXAMPLE.ORG", "verifiedAt": NOW.to_string() });
    assert_eq!(server.ways_in(&json!({ "address": { "account": "1" } })), first);
    assert_eq!((set("2", "a@example.org"), set("3", "c@example.org")), (json!({ "Err": { "reason": "address_taken" } }), json!({ "Err": { "reason": "not_a_person" } })));
    assert_eq!(set("1", "b@example.org"), json!({ "Ok": first }));
    let at = |address: &str| server.ways_in(&json!({ "personAt": { "address": address } }));
    assert_eq!((at("a@example.org"), at("b@example.org"), server.ways_in(&json!("anyAddress"))), (Value::Null, json!("1"), json!(true)));
    let remove = || server.ways_in(&json!({ "removeAddress": { "account": "1" } }));
    assert_eq!((remove(), remove(), at("b@example.org")), (json!(true), json!(false), Value::Null));
}

#[test]
fn a_person_has_one_identity_of_each_provider() {
    let server = Server::with_people();
    let add = |person: &str, id: &str, provider: &str, subject: &str| {
        server.ways_in(&json!({ "addIdentity": { "person": person, "identity": { "id": id, "provider": provider, "issuer": "issuer", "subject": subject } } }))
    };
    let added = add("1", "a", "example", "anna");
    let identity = json!({ "id": "a", "userId": "1", "provider": "example", "issuer": "issuer", "subject": "anna", "createdAt": NOW.to_string(), "lastUsedAt": null });
    assert_eq!(added, json!({ "Ok": { "identity": identity, "added": true } }));
    assert_eq!(add("1", "b", "example", "anna"), json!({ "Ok": { "identity": identity, "added": false } }));
    assert_eq!(
        (add("2", "b", "example", "anna"), add("1", "b", "example", "else")),
        (json!({ "Err": { "reason": "identity_taken" } }), json!({ "Err": { "reason": "provider_taken" } }))
    );
    assert_eq!(add("1", "b", "other", "else")["Ok"]["added"], true);

    server.ways_in(&json!({ "usedIdentity": { "id": "a" } }));
    let known = server.ways_in(&json!({ "identity": { "issuer": "issuer", "subject": "anna" } }));
    assert_eq!((&known["userId"], &known["lastUsedAt"]), (&json!("1"), &json!(NOW.to_string())));
    let remove = |person: &str| server.ways_in(&json!({ "removeIdentity": { "person": person, "id": "a" } }));
    assert_eq!((remove("2"), remove("1"), remove("1")), (json!(false), json!(true), json!(false)));
    let left = server.ways_in(&json!({ "identities": { "person": "1" } }));
    assert_eq!(left.as_array().unwrap().iter().map(|identity| &identity["id"]).collect::<Vec<_>>(), ["b"]);

    server.ways_in(&json!({ "setPassword": { "person": "2", "password": "a hash" } }));
    assert_eq!(server.ways_in(&json!("withoutPassword")), json!([{ "person": "1", "identities": [["other", "issuer"]] }]));
}

#[test]
fn everyone_can_be_signed_out_at_once() {
    let server = Server::with_people();
    server.lets_in("1");
    server.lets_in("2");
    assert_eq!(server.ways_in(&json!("signOutEveryone")), json!({ "sessions": 2, "devices": 2, "resets": 2, "apps": 2, "connectors": 2 }));
    let left = server.left("1");
    assert_eq!(left, server.left("2"));
    // The passkeys, the identities and the workspaces' tokens are left, with which people sign in again.
    assert_eq!((left[0], left[1], left[4], left[8], left[10]), (0, 0, 1, 1, 1));
}

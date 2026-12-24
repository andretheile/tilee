//! A person's passkeys, and signing in with one.

use std::time::Duration;

use axum::http::{Request, header};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rusqlite::types::Value as Sql;
use serde_json::{Map, Value, json};

use crate::device::{Device, HAS_EXTENSIONS, HOST, MAY_BE_SYNCED, ORIGIN, PRESENT, SYNCED, Sent, VERIFIED, cbor};
use crate::world::{Answered, Browser, PASSWORD, World};

const MINUTE: Duration = Duration::from_secs(60);

/// What a hostile program does to what a browser would send.
type Change = Box<dyn FnOnce(&mut Sent)>;

impl Browser {
    /// What the page gets to have a device make a passkey.
    async fn asks_to_add(&self) -> Value {
        let asked = self.asks("POST", "/api/passkeys/registration", json!({ "password": PASSWORD })).await;
        assert_eq!(asked.status, 200, "{asked:?}");
        asked.body["options"].clone()
    }

    async fn adds(&self, name: &str, made: Value) -> Answered {
        self.asks("POST", "/api/passkeys", json!({ "name": name, "response": made })).await
    }

    /// Adds a passkey of a new device.
    async fn device(&self) -> Device {
        let mut device = Device::new();
        let made = device.make(&self.asks_to_add().await);
        assert_eq!(self.adds("Phone", made).await.status, 201);
        device
    }

    async fn own(&self) -> Vec<Value> {
        let own = self.asks("GET", "/api/passkeys", json!(null)).await.body;
        assert_eq!((&own["max"], &own["address"]), (&json!(10), &json!(HOST)));
        own["passkeys"].as_array().unwrap().clone()
    }

    /// What the page gets to have a device sign in, and a cookie with it.
    async fn asks_to_sign_in(&self) -> Value {
        let asked = self.asks("POST", "/api/signin/passkey/options", json!(null)).await;
        assert_eq!(asked.status, 200, "{asked:?}");
        asked.body["options"].clone()
    }

    async fn signs_in(&self, assertion: &Value) -> Answered {
        self.asks("POST", "/api/signin/passkey", json!({ "response": assertion })).await
    }

    fn has_a_challenge(&self) -> bool {
        self.cookies.lock().unwrap().contains_key("__Host-board_passkey")
    }
}

/// Whom it signs in, in a browser that asked.
async fn signed_in(browser: &Browser, assertion: &Value) -> Option<String> {
    let answered = browser.signs_in(assertion).await;
    if answered.status == 200 {
        return Some(answered.body["user"]["handle"].as_str().unwrap().to_owned());
    }
    assert_eq!((answered.status, answered.code()), (401, "bad_passkey"));
    None
}

#[tokio::test]
async fn passkeys_of_the_old_server_sign_in_with_what_it_had_asked() {
    let old: Value = serde_json::from_str(include_str!("old_server.json")).unwrap();
    let world = World::with(&[("PASSKEY_ALGORITHMS", "ES256,EdDSA,RS256,ML-DSA-44,ML-DSA-65,ML-DSA-87")]).await;
    world.db.execute("INSERT INTO passkey_users (user_id, user_handle) VALUES ('1', ?)", [old["user_handle"].as_str()]).unwrap();
    for case in old["cases"].as_array().unwrap() {
        insert(&world, case["stored"].as_object().unwrap());
        let browser = world.browser();
        browser.cookies.lock().unwrap().insert("__Host-board_passkey".into(), case["cookie"].as_str().unwrap().into());
        assert_eq!(signed_in(&browser, &case["assertion"]).await.as_deref(), Some("anna"), "{}", case["algorithm"]);
        assert_eq!(browser.who().await.as_deref(), Some("anna"));
    }
    let own = world.browser_of("anna").own().await;
    let own: Vec<_> = own.iter().map(|passkey| (passkey["algorithm"].clone(), passkey["synced"].clone(), passkey["fits"].clone())).collect();
    let expected = [("ES256", false), ("EdDSA", false), ("RS256", false), ("ML-DSA-44", true), ("ML-DSA-65", true), ("ML-DSA-87", true)];
    assert!(expected.iter().all(|(name, synced)| own.contains(&(json!(name), json!(synced), json!(true)))), "{own:?}");
}

/// Stores a passkey as the old server had it stored.
fn insert(world: &World, row: &Map<String, Value>) {
    let (columns, places) = (row.keys().cloned().collect::<Vec<_>>().join(", "), vec!["?"; row.len()].join(", "));
    let values = row.iter().map(|(column, value)| match value {
        Value::String(text) if column == "public_key" => Sql::Blob(URL_SAFE_NO_PAD.decode(text).unwrap()),
        Value::String(text) => Sql::Text(text.clone()),
        Value::Number(number) => Sql::Integer(number.as_i64().unwrap()),
        _ => Sql::Null,
    });
    world.db.execute(&format!("INSERT INTO passkeys ({columns}) VALUES ({places})"), rusqlite::params_from_iter(values)).unwrap();
}

#[tokio::test]
async fn a_browser_is_asked_as_the_old_server_asked_it() {
    let old: Value = serde_json::from_str(include_str!("old_server.json")).unwrap();
    let world = World::new().await;
    let mut creation = world.browser_of("anna").asks_to_add().await;
    let mut before = old["cases"][0]["creation"].clone();
    for options in [&mut creation, &mut before] {
        assert_eq!(options["challenge"].as_str().unwrap().len(), 43);
        assert_eq!(options["user"]["id"].as_str().unwrap().len(), 43);
        options["challenge"].take();
        options["user"].take();
        options["pubKeyCredParams"].as_array_mut().unwrap().truncate(2);
    }
    assert_eq!(creation, before);

    let mut asked = world.browser().asks("POST", "/api/signin/passkey/options", json!(null)).await;
    assert_eq!(asked.body["expiresAt"], "2026-12-24T08:05:00.000Z");
    let cookie = asked.headers[header::SET_COOKIE].to_str().unwrap();
    assert!(cookie.starts_with("__Host-board_passkey=hs256.1798099500.") && cookie.ends_with("; Max-Age=299; Path=/; HttpOnly; Secure; SameSite=Strict"), "{cookie}");
    let mut before = old["cases"][0]["request"].clone();
    for options in [&mut asked.body["options"], &mut before] {
        assert_eq!(options["challenge"].as_str().unwrap().len(), 43);
        assert!((295_000..=300_000).contains(&options["timeout"].as_i64().unwrap()));
        options["challenge"].take();
        options["timeout"].take();
    }
    assert_eq!(asked.body["options"], before);
}

#[tokio::test]
async fn a_person_adds_names_and_removes_their_passkeys() {
    let world = World::new().await;
    let (anna, berta) = (world.browser_of("anna"), world.browser_of("berta"));
    let mut phone = Device::new();
    let options = anna.asks_to_add().await;
    assert_eq!((&options["user"]["name"], &options["user"]["displayName"]), (&json!("anna"), &json!("Anna A.")));
    let made = phone.make_with(&options, |sent| {
        sent.flags |= MAY_BE_SYNCED | SYNCED;
        sent.transports = json!(["usb", "usb", "by pigeon", "smart-card"]);
    });
    let added = anna.adds("  My   phone ", made).await;
    let id = added.body["passkey"]["id"].as_str().unwrap().to_owned();
    assert!(added.status == 201 && id.starts_with("pk_") && id.len() == 19, "{added:?}");
    let created_at = &added.body["passkey"]["createdAt"];
    let listed = json!({
        "id": id, "name": "My phone", "createdAt": created_at, "lastUsedAt": null, "synced": true, "madeFor": HOST, "algorithm": "ES256", "fits": true, "problem": null,
    });
    assert_eq!((&added.body["passkey"], anna.own().await), (&listed, vec![listed.clone()]));
    assert_eq!(world.finds::<String>("SELECT device_type || transports || origin FROM passkeys"), format!("multiDevice[\"usb\",\"smart-card\"]{ORIGIN}"));

    // The next one is for another device, and for the same account.
    let next = anna.asks_to_add().await;
    assert_eq!(next["user"], options["user"]);
    let known = next["excludeCredentials"].as_array().unwrap();
    assert_eq!((known.len(), &known[0]["type"], &known[0]["transports"]), (1, &json!("public-key"), &json!(["usb", "smart-card"])));

    // Of nobody else can they be named or removed.
    let path = format!("/api/passkeys/{id}");
    for (method, body) in [("PATCH", json!({ "name": "Mine" })), ("DELETE", json!(null))] {
        let refused = berta.asks(method, &path, body).await;
        assert_eq!((refused.status, refused.code()), (404, "not_found"));
    }
    assert_eq!(berta.own().await, [Value::Null; 0]);
    assert_eq!(anna.asks("PATCH", &path, json!({ "name": "Old phone" })).await.body["passkey"]["name"], "Old phone");
    let refused = anna.asks("PATCH", &path, json!({ "name": "\u{202e}enohp" })).await;
    assert_eq!((refused.status, refused.code()), (400, "invalid_name"));
    assert_eq!(world.mails().await, ["Anna@example.org: A passkey was added to your Tilee board"]);
    assert_eq!(anna.asks("DELETE", &path, json!(null)).await.body, json!({ "ok": true }));
    assert_eq!(anna.asks("DELETE", &path, json!(null)).await.status, 404);
    assert_eq!(world.mails().await, ["Anna@example.org: A passkey was removed from your Tilee board"]);
    let browser = world.browser();
    let options = browser.asks_to_sign_in().await;
    assert_eq!(signed_in(&browser, &phone.sign_in(&options)).await, None);
}

#[tokio::test]
async fn a_new_one_takes_the_password_again() {
    let world = World::new().await;
    let anna = world.browser_of("anna");
    for (body, status, code) in [
        (json!({}), 400, "password_required"),
        (json!({ "password": "" }), 400, "password_required"),
        (json!({ "password": 7 }), 400, "password_required"),
        (json!({ "password": "wrong" }), 401, "bad_credentials"),
    ] {
        let refused = anna.asks("POST", "/api/passkeys/registration", body).await;
        assert_eq!((refused.status, refused.code()), (status, code));
    }
    let refused = world.browser_of("carl").asks("POST", "/api/passkeys/registration", json!({ "password": PASSWORD })).await;
    assert_eq!((refused.status, refused.code()), (401, "confirmation_required"));
    let refused = anna.adds("Phone", Device::new().make(&json!({ "challenge": "A".repeat(43) }))).await;
    assert_eq!((refused.status, refused.code()), (404, "no_challenge"));
}

#[tokio::test]
async fn while_a_session_acts_for_a_page_account_the_passkeys_are_the_persons() {
    let world = World::new().await;
    world.does("UPDATE sessions SET acting_as = '3' WHERE user_id = '1'");
    let anna = world.browser_of("anna");
    assert_eq!(anna.who().await.as_deref(), Some("choir"));
    anna.device().await;
    assert_eq!(world.finds::<String>("SELECT user_id FROM passkeys"), "1");
    assert_eq!(anna.own().await.len(), 1);
}

#[tokio::test]
async fn a_person_has_at_most_ten() {
    let world = World::new().await;
    let anna = world.browser_of("anna");
    for _ in 0..9 {
        anna.device().await;
    }
    // Asked for while there was room.
    let options = anna.asks_to_add().await;
    let removed = anna.own().await[0]["id"].as_str().unwrap().to_owned();
    assert_eq!(anna.adds("Tenth", Device::new().make(&options)).await.status, 201);
    let refused = anna.asks("POST", "/api/passkeys/registration", json!({ "password": PASSWORD })).await;
    assert_eq!((refused.status, refused.code()), (409, "too_many_passkeys"));
    assert_eq!(anna.asks("DELETE", &format!("/api/passkeys/{removed}"), json!(null)).await.status, 200);
    anna.asks_to_add().await;
    world.browser_of("berta").asks_to_add().await;
}

#[tokio::test]
async fn a_passkey_is_added_only_as_it_was_asked_for() {
    let world = World::new().await;
    let client = |name: &'static str, value: Value| move |sent: &mut Sent| _ = sent.client.insert(name.into(), value);
    let cases: Vec<(&str, Option<&str>, Change)> = vec![
        ("right", None, Box::new(|_| {})),
        ("signed by itself", None, Box::new(|sent| (sent.format, sent.signs_itself) = ("packed", true))),
        ("nothing said of whether the device finds it", None, Box::new(|sent| sent.is_discoverable = None)),
        ("other things that the browser saw", None, Box::new(client("other_keys_can_be_added_here", json!({ "x": [1] })))),
        (
            "with extensions",
            None,
            Box::new(|sent| (sent.flags, sent.rest) = (sent.flags | HAS_EXTENSIONS, cbor(|to| _ = to.map(1).unwrap().str("credProtect").unwrap().u8(2).unwrap()))),
        ),
        ("no check of the person", Some("not_verified"), Box::new(|sent| sent.flags &= !VERIFIED)),
        ("nobody there", Some("invalid"), Box::new(|sent| sent.flags &= !PRESENT)),
        ("synced though it may not be", Some("invalid"), Box::new(|sent| sent.flags |= SYNCED)),
        ("not found by the device", Some("not_discoverable"), Box::new(|sent| sent.is_discoverable = Some(false))),
        ("another algorithm", Some("algorithm"), Box::new(|sent| _ = sent.key.splice(4..5, [0x38, 0x22]))),
        ("another curve", Some("invalid"), Box::new(|sent| sent.key[6] = 2)),
        ("a point beside the curve", Some("invalid"), Box::new(|sent| *sent.key.last_mut().unwrap() ^= 1)),
        ("no key", Some("invalid"), Box::new(|sent| sent.key.clear())),
        ("more than a key", Some("invalid"), Box::new(|sent| sent.rest = vec![0])),
        ("another kind of attestation", Some("attestation"), Box::new(|sent| sent.format = "tpm")),
        (
            "certificates",
            Some("attestation"),
            Box::new(|sent| {
                sent.format = "packed";
                sent.statement = cbor(|to| _ = to.map(2).unwrap().str("x5c").unwrap().array(1).unwrap().bytes(b"a certificate").unwrap().str("sig").unwrap().bytes(b"").unwrap());
            }),
        ),
        ("a statement that says nothing", Some("invalid"), Box::new(|sent| sent.format = "packed")),
        ("a statement where there is none", Some("invalid"), Box::new(|sent| sent.signs_itself = true)),
        ("a statement of no form", Some("invalid"), Box::new(|sent| sent.statement = vec![0xbf])),
        ("another ceremony", Some("invalid"), Box::new(client("type", json!("webauthn.get")))),
        ("another challenge", Some("invalid"), Box::new(client("challenge", json!("A".repeat(43))))),
        ("another origin", Some("invalid"), Box::new(client("origin", json!("https://tilee.example.org")))),
        ("a sibling's origin", Some("invalid"), Box::new(client("origin", json!("https://widgets.tilee.example")))),
        ("another host", Some("invalid"), Box::new(|sent| sent.host = "example")),
        ("in another site's frame", Some("invalid"), Box::new(client("crossOrigin", json!(true)))),
        ("in a frame", Some("invalid"), Box::new(client("topOrigin", json!(ORIGIN)))),
    ];
    for (at, (what, refused, change)) in cases.into_iter().enumerate() {
        // From more than one address, as each may ask for a password so many times.
        let anna = world.browser_of("anna").from(1 + (at / 20) as u8);
        let options = anna.asks_to_add().await;
        let added = anna.adds("Phone", Device::new().make_with(&options, change)).await;
        match refused {
            None => assert_eq!(added.status, 201, "{what}"),
            Some(reason) => assert_eq!((added.status, added.code(), added.body["reason"].as_str()), (400, "passkey_refused", Some(reason)), "{what}"),
        }
    }
    assert_eq!(world.browser_of("anna").own().await.len(), 5);
    assert_eq!(world.mails().await.len(), 5);
}

#[tokio::test]
async fn a_passkey_is_added_once_for_the_session_that_asked_and_in_time() {
    let world = World::new().await;
    let (anna, berta) = (world.browser_of("anna"), world.browser_of("berta"));
    let mut device = Device::new();
    let first = anna.asks_to_add().await;
    let options = anna.asks_to_add().await;
    assert_eq!(berta.adds("Phone", device.make(&options)).await.code(), "no_challenge");
    // A name that is none is no answer yet.
    assert_eq!(anna.adds("", device.make(&options)).await.code(), "invalid_name");
    assert_eq!(anna.adds("Phone", device.make(&options)).await.status, 201);
    assert_eq!(anna.adds("Phone", device.make(&options)).await.code(), "no_challenge");

    // A credential that somebody has already is refused as anything that is not right.
    for browser in [&anna, &berta] {
        let options = browser.asks_to_add().await;
        assert_eq!(browser.adds("Phone", device.make(&options)).await.body["reason"], "invalid");
    }
    // One that is asked for later ends the one before.
    anna.asks_to_add().await;
    assert_eq!(anna.adds("Phone", Device::new().make(&first)).await.body["reason"], "invalid");

    let options = anna.asks_to_add().await;
    world.later(5 * MINUTE);
    assert_eq!(anna.adds("Phone", device.make(&options)).await.code(), "no_challenge");
    assert_eq!(world.finds::<u32>("SELECT COUNT(*) FROM passkeys"), 1);
}

#[tokio::test]
async fn a_passkey_signs_its_person_in() {
    let world = World::new().await;
    let (anna, berta) = (world.browser_of("anna").device().await, world.browser_of("berta").device().await);
    for (device, person) in [(&anna, "anna"), (&berta, "berta"), (&anna, "anna")] {
        let browser = world.browser();
        let options = browser.asks_to_sign_in().await;
        assert!(browser.has_a_challenge());
        assert_eq!(signed_in(&browser, &device.sign_in(&options)).await.as_deref(), Some(person));
        assert_eq!(browser.who().await.as_deref(), Some(person));
        assert!(!browser.has_a_challenge());
    }
    // A device may leave out whose passkey it is.
    let browser = world.browser();
    let options = browser.asks_to_sign_in().await;
    assert_eq!(signed_in(&browser, &anna.sign_in_with(&options, |sent| sent.user_handle = None)).await.as_deref(), Some("anna"));
    assert!(browser.own().await[0]["lastUsedAt"].is_string());
    assert_eq!(world.events(), ["signin.done anna passkey", "signin.done berta passkey", "signin.done anna passkey", "signin.done anna passkey"]);
}

#[tokio::test]
async fn only_a_page_of_the_server_signs_in() {
    let world = World::new().await;
    for path in ["/api/signin/passkey/options", "/api/signin/passkey"] {
        for origin in [None, Some("https://tiles.tilee.example")] {
            let request = Request::builder().method("POST").uri(path);
            let request = origin.into_iter().fold(request, |request, origin| request.header(header::ORIGIN, origin));
            let refused = world.browser().sends(request, json!({})).await;
            assert_eq!((refused.status, refused.code()), (403, "forbidden_origin"));
        }
    }
}

#[tokio::test]
async fn whatever_is_wrong_signs_nobody_in_and_is_said_of_nothing() {
    let world = World::new().await;
    let (anna, berta) = (world.browser_of("anna").device().await, world.browser_of("berta").device().await);
    let stranger = Device::new();
    let handle = berta.user_handle.clone();
    let client = |name: &'static str, value: Value| move |sent: &mut Sent| _ = sent.client.insert(name.into(), value);
    let cases: Vec<(&str, &Device, Change)> = vec![
        ("a passkey of nobody", &stranger, Box::new(|_| {})),
        ("another key's signature", &anna, Box::new(|sent| sent.signature = Some(vec![0x30, 6, 2, 1, 1, 2, 1, 1]))),
        ("no signature", &anna, Box::new(|sent| sent.signature = Some(vec![0]))),
        ("somebody else's user handle", &anna, Box::new(|sent| sent.user_handle = handle)),
        ("no check of the person", &anna, Box::new(|sent| sent.flags &= !VERIFIED)),
        ("nobody there", &anna, Box::new(|sent| sent.flags &= !PRESENT)),
        ("synced though it may not be", &anna, Box::new(|sent| sent.flags |= SYNCED)),
        ("more than there is to say", &anna, Box::new(|sent| sent.rest = vec![0])),
        ("another ceremony", &anna, Box::new(client("type", json!("webauthn.create")))),
        ("another challenge", &anna, Box::new(client("challenge", json!("A".repeat(43))))),
        ("another origin", &anna, Box::new(client("origin", json!("https://tilee.example.org")))),
        ("another host", &anna, Box::new(|sent| sent.host = "example")),
        ("in another site's frame", &anna, Box::new(client("crossOrigin", json!(true)))),
        ("in a frame", &anna, Box::new(client("topOrigin", json!(ORIGIN)))),
    ];
    let browser = world.browser();
    for (what, device, change) in cases {
        let options = browser.asks_to_sign_in().await;
        assert_eq!(signed_in(&browser, &device.sign_in_with(&options, change)).await, None, "{what}");
    }
    assert_eq!(world.finds::<u32>("SELECT COUNT(*) FROM sessions"), 3);
    assert_eq!(world.finds::<u32>("SELECT COUNT(*) FROM passkeys WHERE last_used_at IS NOT NULL"), 0);
    // Of the first four a signature was checked.
    assert_eq!(world.events(), ["signin.refused nobody passkey, 4 times"]);
    // None of it is in the way of the person.
    let options = browser.asks_to_sign_in().await;
    assert_eq!(signed_in(&browser, &anna.sign_in(&options)).await.as_deref(), Some("anna"));
}

#[tokio::test]
async fn a_counter_that_does_not_go_on_is_a_copy() {
    let world = World::new().await;
    let device = world.browser_of("anna").device().await;
    let id: String = world.finds("SELECT id FROM passkeys");
    let mut was_signed_in = Vec::new();
    for counter in [0, 0, 5, 5, 4, 0, 6] {
        let browser = world.browser();
        let options = browser.asks_to_sign_in().await;
        was_signed_in.push(signed_in(&browser, &device.sign_in_with(&options, |sent| sent.counter = counter)).await.is_some());
    }
    assert_eq!(was_signed_in, [true, true, true, false, false, false, true]);
    let line = |sent| format!("passkeys.counter-back account=@anna passkey={id} stored=5 sent={sent}");
    assert_eq!(world.log(), [line(5), line(4), line(0)]);
}

#[tokio::test]
async fn an_answer_signs_in_once_in_the_browser_that_asked_and_in_time() {
    let world = World::new().await;
    let device = world.browser_of("anna").device().await;
    let (browser, other) = (world.browser(), world.browser());
    let (options, others) = (browser.asks_to_sign_in().await, other.asks_to_sign_in().await);
    let answer = device.sign_in(&options);
    assert_eq!(signed_in(&other, &answer).await, None);
    assert_eq!(signed_in(&world.browser(), &answer).await, None);
    // Two at the same moment, with the same cookies.
    let cookies = browser.cookies.lock().unwrap().clone();
    let both = tokio::join!(signed_in(&browser, &answer), signed_in(&browser, &answer));
    assert!(both.0.is_some() != both.1.is_some(), "{both:?}");
    *browser.cookies.lock().unwrap() = cookies;
    assert_eq!(signed_in(&browser, &answer).await, None);

    // What was asked by the server before it started anew holds.
    let again = world.again(&[]).await;
    let after = again.browser();
    *after.cookies.lock().unwrap() = other.cookies.lock().unwrap().clone();
    assert_eq!(signed_in(&after, &device.sign_in(&others)).await.as_deref(), Some("anna"));
    let late = world.browser();
    let options = late.asks_to_sign_in().await;
    world.later(5 * MINUTE);
    assert_eq!(signed_in(&late, &device.sign_in(&options)).await, None);
}

#[tokio::test]
async fn a_suspended_account_is_not_signed_in_until_it_is_served_again() {
    let world = World::new().await;
    let device = world.browser_of("anna").device().await;
    let browser = world.browser();
    let answer = device.sign_in(&browser.asks_to_sign_in().await);
    world.does("UPDATE users SET suspended_at = '2026-12-24T08:00:00.000Z' WHERE id = '1'");
    assert_eq!(signed_in(&browser, &answer).await, None);
    world.does("UPDATE users SET suspended_at = NULL WHERE id = '1'");
    // Nothing of the first try was kept.
    assert_eq!(signed_in(&browser, &answer).await.as_deref(), Some("anna"));
}

#[tokio::test]
async fn a_client_tries_thirty_times_and_fails_five_times_with_one_passkey_in_a_quarter_of_an_hour() {
    let world = World::new().await;
    let device = world.browser_of("anna").device().await;
    let browser = world.browser();
    let options = browser.asks_to_sign_in().await;
    let (right, wrong) = (device.sign_in(&options), device.sign_in_with(&options, |sent| sent.signature = Some(vec![0])));
    for _ in 0..5 {
        assert_eq!(signed_in(&browser, &wrong).await, None);
    }
    let refused = browser.signs_in(&right).await;
    assert_eq!((refused.status, refused.code()), (429, "too_many_attempts"));
    assert!((14 * 60 + 1..=15 * 60).contains(&refused.wait()));
    // An answer to nothing that was asked is no failure, but a try.
    let without = world.browser().from(2);
    for _ in 0..30 {
        assert_eq!(signed_in(&without, &wrong).await, None);
    }
    assert_eq!(browser.clone().from(2).signs_in(&right).await.code(), "too_many_attempts");
    // Others are not held up, and success forgets the failures.
    let third = browser.clone().from(3);
    assert_eq!(signed_in(&third, &wrong).await, None);
    assert_eq!(signed_in(&third, &right).await.as_deref(), Some("anna"));
    world.later(15 * MINUTE);
    for from in [1, 2] {
        let browser = world.browser().from(from);
        let options = browser.asks_to_sign_in().await;
        assert_eq!(signed_in(&browser, &device.sign_in(&options)).await.as_deref(), Some("anna"));
    }
}

#[tokio::test]
async fn four_are_checked_at_once() {
    let world = World::new().await;
    let device = world.browser_of("anna").device().await;
    let mut asked = Vec::new();
    for _ in 0..5 {
        let browser = world.browser();
        let answer = device.sign_in(&browser.asks_to_sign_in().await);
        asked.push((browser, answer));
    }
    let one = |at: usize| asked[at].0.signs_in(&asked[at].1);
    let stopped = world.stops();
    let refused = async {
        let refused = one(4).await;
        drop(stopped);
        refused
    };
    let (a, b, c, d, e) = tokio::join!(one(0), one(1), one(2), one(3), refused);
    assert!([a, b, c, d].iter().all(|answered| answered.status == 200));
    assert_eq!((e.status, e.code(), e.wait()), (429, "busy", 1));
    assert_eq!(one(4).await.status, 200);
}

#[tokio::test]
async fn a_passkey_that_does_not_fit_any_more_is_listed_with_why() {
    let world = World::new().await;
    let device = world.browser_of("anna").device().await;
    let again = world.again(&[]).await;
    let log = |world: &World| world.log().into_iter().filter(|line| line.starts_with("passkeys.")).collect::<Vec<_>>();
    assert_eq!((again.mails().await, log(&again)), (vec![], vec![]));

    for is_first in [true, false] {
        let moved = world.again(&[("PUBLIC_ORIGIN", "https://board.example")]).await;
        let still = "passkeys.other-address address=tilee.example passkeys=1 accounts=1 signing-in-under=board.example".to_owned();
        let changed = is_first.then(|| "passkeys.address-changed from=tilee.example to=board.example".to_owned());
        assert_eq!(log(&moved), changed.into_iter().chain([still]).collect::<Vec<_>>());
        let mail = "operator@example.org: Tilee: passkeys made for tilee.example no longer work";
        assert_eq!(moved.mails().await, if is_first { vec![mail] } else { vec![] });
    }
    for (setting, value, problem, host) in [("PUBLIC_ORIGIN", "https://board.example", "address", "board.example"), ("PASSKEY_ALGORITHMS", "EdDSA", "algorithm", HOST)] {
        let world = world.again(&[(setting, value)]).await;
        let origin = format!("https://{host}");
        let asks = |method: &str, path: &str| Request::builder().method(method).uri(path).header(header::ORIGIN, &origin);
        let anna = world.browser_of("anna");
        let own = anna.sends(asks("GET", "/api/passkeys"), json!(null)).await.body;
        assert_eq!((&own["passkeys"][0]["fits"], &own["passkeys"][0]["problem"]), (&json!(false), &json!(problem)));
        let options = anna.sends(asks("POST", "/api/passkeys/registration"), json!({ "password": PASSWORD })).await.body;
        assert_eq!(options["options"]["excludeCredentials"].as_array().unwrap().len(), usize::from(problem != "address"));
        let browser = world.browser();
        let options = browser.sends(asks("POST", "/api/signin/passkey/options"), json!(null)).await.body;
        let answer = device.sign_in_with(&options["options"], |sent| {
            sent.host = host;
            sent.client.insert("origin".into(), json!(origin));
        });
        assert_eq!(browser.sends(asks("POST", "/api/signin/passkey"), json!({ "response": answer })).await.code(), "bad_passkey");
    }
}

#[tokio::test]
async fn a_server_without_passkeys_says_so() {
    let world = World::with(&[("PASSKEYS", "off"), ("PASSKEY_ALGORITHMS", "ES256")]).await;
    assert_eq!(world.log(), ["passkeys.off ignored=PASSKEY_ALGORITHMS"]);
    for (method, path) in [("GET", "/api/passkeys"), ("POST", "/api/passkeys/registration"), ("DELETE", "/api/passkeys/pk_1"), ("POST", "/api/signin/passkey")] {
        let refused = world.browser_of("anna").asks(method, path, json!(null)).await;
        assert_eq!((refused.status, refused.code()), (404, "passkeys_off"));
    }
    assert_eq!(world.browser().asks("GET", "/api/passkeys", json!(null)).await.code(), "not_signed_in");
}

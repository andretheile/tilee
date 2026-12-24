use std::net::Ipv4Addr;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rusqlite::types::Value as Sql;
use serde_json::{Map, Value, json};
use tilee_entry::passkeys::{Asked, Assertion, Denied, Info, NotDone, Passkeys, Problem, Refused, Settings};
use tilee_kit::clients::Client;

use crate::device::{Device, HAS_EXTENSIONS, HOST, MAY_BE_SYNCED, ORIGIN, PRESENT, SYNCED, Sent, VERIFIED, cbor};
use crate::world::World;

const MINUTE: Duration = Duration::from_secs(60);

/// What a hostile program does to what a browser would send.
type Change = Box<dyn FnOnce(&mut Sent)>;

fn passkeys_with(world: &World, algorithms: &str, origin: &str) -> Passkeys {
    Passkeys::new(world.server.clone(), Settings::read(true, Some(algorithms), origin).unwrap().unwrap())
}

fn server() -> (World, Passkeys) {
    let world = World::new();
    let passkeys = passkeys_with(&world, "", ORIGIN);
    (world, passkeys)
}

fn client(last: u8) -> Client {
    Client::from(Ipv4Addr::new(192, 0, 2, last))
}

/// A device with a passkey of the person of this session.
async fn device(passkeys: &Passkeys, session: &str) -> Device {
    let mut device = Device::new();
    let options = passkeys.ask_to_add(session).await.unwrap();
    passkeys.add(session, "Phone".into(), &device.make(&options)).await.unwrap();
    device
}

async fn own(passkeys: &Passkeys, session: &str) -> Vec<Value> {
    let own = serde_json::to_value(passkeys.own(session).await.unwrap()).unwrap();
    assert_eq!((&own["max"], &own["address"]), (&json!(10), &json!(HOST)));
    own["passkeys"].as_array().unwrap().clone()
}

/// Whom it signs in.
async fn sign_in(passkeys: &Passkeys, Asked { cookie, .. }: &Asked, assertion: &Assertion) -> Option<String> {
    match passkeys.sign_in(Some(cookie), assertion, client(1)).await {
        Ok(session) => Some(session.person),
        Err(Denied::BadPasskey) => None,
        Err(other) => panic!("{other}"),
    }
}

#[tokio::test]
async fn passkeys_of_the_old_server_sign_in_with_what_it_had_asked() {
    let old: Value = serde_json::from_str(include_str!("old_server.json")).unwrap();
    let (world, _) = server();
    let passkeys = passkeys_with(&world, "ES256,EdDSA,RS256,ML-DSA-44,ML-DSA-65,ML-DSA-87", ORIGIN);
    world.db.execute("INSERT INTO passkey_users (user_id, user_handle) VALUES ('1', ?)", [old["user_handle"].as_str()]).unwrap();
    for case in old["cases"].as_array().unwrap() {
        let row = case["stored"].as_object().unwrap();
        insert(&world, row);
        let assertion = serde_json::from_value(case["assertion"].clone()).unwrap();
        let session = passkeys.sign_in(case["cookie"].as_str(), &assertion, client(1)).await.unwrap();
        assert!(session.person == "1" && world.is_in(&session), "{}", case["algorithm"]);
    }
    let names: Vec<_> = own(&passkeys, "anna").await.iter().map(|passkey| (passkey["algorithm"].clone(), passkey["synced"].clone(), passkey["fits"].clone())).collect();
    let expected = [("ES256", false), ("EdDSA", false), ("RS256", false), ("ML-DSA-44", true), ("ML-DSA-65", true), ("ML-DSA-87", true)];
    assert!(expected.iter().all(|(name, synced)| names.contains(&(json!(name), json!(synced), json!(true)))), "{names:?}");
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
    let (_world, passkeys) = server();
    let mut creation = passkeys.ask_to_add("anna").await.unwrap();
    let mut before = old["cases"][0]["creation"].clone();
    for options in [&mut creation, &mut before] {
        assert_eq!(options["challenge"].as_str().unwrap().len(), 43);
        assert_eq!(options["user"]["id"].as_str().unwrap().len(), 43);
        options["challenge"].take();
        options["user"].take();
        options["pubKeyCredParams"].as_array_mut().unwrap().truncate(2);
    }
    assert_eq!(creation, before);

    let mut asked = passkeys.ask_to_sign_in(None);
    let mut before = old["cases"][0]["request"].clone();
    for options in [&mut asked.options, &mut before] {
        assert_eq!(options["challenge"].as_str().unwrap().len(), 43);
        assert!((295_000..=300_000).contains(&options["timeout"].as_i64().unwrap()));
        options["challenge"].take();
        options["timeout"].take();
    }
    assert_eq!(asked.options, before);
}

#[tokio::test]
async fn a_person_adds_names_and_removes_their_passkeys() {
    let (world, passkeys) = server();
    let mut phone = Device::new();
    let options = passkeys.ask_to_add("anna").await.unwrap();
    assert_eq!((&options["user"]["name"], &options["user"]["displayName"]), (&json!("anna"), &json!("Anna A.")));
    let made = phone.make_with(&options, |sent| {
        sent.flags |= MAY_BE_SYNCED | SYNCED;
        sent.transports = json!(["usb", "usb", "by pigeon", "smart-card"]);
    });
    let Info { id, created_at, .. } = passkeys.add("anna", "Phone".into(), &made).await.unwrap();
    assert!(id.starts_with("pk_") && id.len() == 19, "{id}");
    let listed = json!({
        "id": id, "name": "Phone", "createdAt": created_at, "lastUsedAt": null, "synced": true, "madeFor": HOST, "algorithm": "ES256", "fits": true, "problem": null,
    });
    assert_eq!(own(&passkeys, "anna").await, [listed]);
    assert_eq!(world.finds::<String>("SELECT device_type || transports || origin FROM passkeys"), format!("multiDevice[\"usb\",\"smart-card\"]{ORIGIN}"));

    // The next one is for another device, and for the same account.
    let next = passkeys.ask_to_add("anna").await.unwrap();
    assert_eq!(next["user"], options["user"]);
    let known = next["excludeCredentials"].as_array().unwrap();
    assert_eq!((known.len(), &known[0]["type"], &known[0]["transports"]), (1, &json!("public-key"), &json!(["usb", "smart-card"])));

    // Of nobody else can they be named or removed.
    assert!(matches!(passkeys.rename("berta", &id, "Mine".into()).await, Err(NotDone::NotThere)));
    assert!(matches!(passkeys.remove("berta", &id).await, Err(NotDone::NotThere)));
    assert_eq!(own(&passkeys, "berta").await, [Value::Null; 0]);
    assert_eq!(passkeys.rename("anna", &id, "Old phone".into()).await.unwrap().name, "Old phone");
    assert_eq!(world.mails(), ["1 PasskeyAdded"]);
    passkeys.remove("anna", &id).await.unwrap();
    assert!(matches!(passkeys.remove("anna", &id).await, Err(NotDone::NotThere)));
    assert_eq!(world.mails(), ["1 PasskeyRemoved"]);
    let asked = passkeys.ask_to_sign_in(None);
    assert_eq!(sign_in(&passkeys, &asked, &phone.sign_in(&asked.options)).await, None);
}

#[tokio::test]
async fn while_a_session_acts_for_a_page_account_the_passkeys_are_the_persons() {
    let (world, passkeys) = server();
    world.does("UPDATE sessions SET acting_as = '3' WHERE hash = 'anna'");
    device(&passkeys, "anna").await;
    assert_eq!(world.finds::<String>("SELECT user_id FROM passkeys"), "1");
    assert_eq!(own(&passkeys, "anna").await.len(), 1);
}

#[tokio::test]
async fn a_person_has_at_most_ten() {
    let (_world, passkeys) = server();
    for _ in 0..9 {
        device(&passkeys, "anna").await;
    }
    // Asked for while there was room.
    let options = passkeys.ask_to_add("anna").await.unwrap();
    let removed = own(&passkeys, "anna").await[0]["id"].as_str().unwrap().to_owned();
    passkeys.add("anna", String::new(), &Device::new().make(&options)).await.unwrap();
    assert!(matches!(passkeys.ask_to_add("anna").await, Err(NotDone::TooMany)));
    passkeys.remove("anna", &removed).await.unwrap();
    assert!(passkeys.ask_to_add("anna").await.is_ok());
    assert!(passkeys.ask_to_add("berta").await.is_ok());
}

#[tokio::test]
async fn a_passkey_is_added_only_as_it_was_asked_for() {
    let (world, passkeys) = server();
    let client = |name: &'static str, value: Value| move |sent: &mut Sent| _ = sent.client.insert(name.into(), value);
    let cases: Vec<(&str, Option<Refused>, Change)> = vec![
        ("right", None, Box::new(|_| {})),
        ("signed by itself", None, Box::new(|sent| (sent.format, sent.signs_itself) = ("packed", true))),
        ("nothing said of whether the device finds it", None, Box::new(|sent| sent.is_discoverable = None)),
        ("other things that the browser saw", None, Box::new(client("other_keys_can_be_added_here", json!({ "x": [1] })))),
        (
            "with extensions",
            None,
            Box::new(|sent| (sent.flags, sent.rest) = (sent.flags | HAS_EXTENSIONS, cbor(|to| _ = to.map(1).unwrap().str("credProtect").unwrap().u8(2).unwrap()))),
        ),
        ("no check of the person", Some(Refused::NotVerified), Box::new(|sent| sent.flags &= !VERIFIED)),
        ("nobody there", Some(Refused::Invalid), Box::new(|sent| sent.flags &= !PRESENT)),
        ("synced though it may not be", Some(Refused::Invalid), Box::new(|sent| sent.flags |= SYNCED)),
        ("not found by the device", Some(Refused::NotDiscoverable), Box::new(|sent| sent.is_discoverable = Some(false))),
        ("another algorithm", Some(Refused::Algorithm), Box::new(|sent| _ = sent.key.splice(4..5, [0x38, 0x22]))),
        ("another curve", Some(Refused::Invalid), Box::new(|sent| sent.key[6] = 2)),
        ("a point beside the curve", Some(Refused::Invalid), Box::new(|sent| *sent.key.last_mut().unwrap() ^= 1)),
        ("no key", Some(Refused::Invalid), Box::new(|sent| sent.key.clear())),
        ("more than a key", Some(Refused::Invalid), Box::new(|sent| sent.rest = vec![0])),
        ("another kind of attestation", Some(Refused::Attestation), Box::new(|sent| sent.format = "tpm")),
        (
            "certificates",
            Some(Refused::Attestation),
            Box::new(|sent| {
                sent.format = "packed";
                sent.statement = cbor(|to| _ = to.map(2).unwrap().str("x5c").unwrap().array(1).unwrap().bytes(b"a certificate").unwrap().str("sig").unwrap().bytes(b"").unwrap());
            }),
        ),
        ("a statement that says nothing", Some(Refused::Invalid), Box::new(|sent| sent.format = "packed")),
        ("a statement where there is none", Some(Refused::Invalid), Box::new(|sent| sent.signs_itself = true)),
        ("a statement of no form", Some(Refused::Invalid), Box::new(|sent| sent.statement = vec![0xbf])),
        ("another ceremony", Some(Refused::Invalid), Box::new(client("type", json!("webauthn.get")))),
        ("another challenge", Some(Refused::Invalid), Box::new(client("challenge", json!("A".repeat(43))))),
        ("another origin", Some(Refused::Invalid), Box::new(client("origin", json!("https://tilee.example.org")))),
        ("a sibling's origin", Some(Refused::Invalid), Box::new(client("origin", json!("https://widgets.tilee.example")))),
        ("another host", Some(Refused::Invalid), Box::new(|sent| sent.host = "example")),
        ("in another site's frame", Some(Refused::Invalid), Box::new(client("crossOrigin", json!(true)))),
        ("in a frame", Some(Refused::Invalid), Box::new(client("topOrigin", json!(ORIGIN)))),
    ];
    for (what, refused, change) in cases {
        let options = passkeys.ask_to_add("anna").await.unwrap();
        let added = passkeys.add("anna", what.into(), &Device::new().make_with(&options, change)).await;
        match (added, refused) {
            (Ok(_), None) => {}
            (Err(NotDone::Refused(is)), Some(refused)) if is == refused => {}
            (added, _) => panic!("{what}: {added:?}"),
        }
    }
    assert_eq!(own(&passkeys, "anna").await.len(), 5);
    assert_eq!(world.mails().len(), 5);
}

#[tokio::test]
async fn a_passkey_is_added_once_for_the_session_that_asked_and_in_time() {
    let (world, passkeys) = server();
    let is_not_asked_for = |added| matches!(added, Err(NotDone::NotAskedFor));
    let mut device = Device::new();
    let first = passkeys.ask_to_add("anna").await.unwrap();
    let options = passkeys.ask_to_add("anna").await.unwrap();
    assert!(is_not_asked_for(passkeys.add("berta", String::new(), &device.make(&options)).await));
    passkeys.add("anna", String::new(), &device.make(&options)).await.unwrap();
    assert!(is_not_asked_for(passkeys.add("anna", String::new(), &device.make(&options)).await));

    // A credential that somebody has already is refused as anything that is not right.
    for session in ["anna", "berta"] {
        let options = passkeys.ask_to_add(session).await.unwrap();
        assert!(matches!(passkeys.add(session, String::new(), &device.make(&options)).await, Err(NotDone::Refused(Refused::Invalid))));
    }
    // One that is asked for later ends the one before.
    passkeys.ask_to_add("anna").await.unwrap();
    assert!(matches!(passkeys.add("anna", String::new(), &Device::new().make(&first)).await, Err(NotDone::Refused(Refused::Invalid))));

    let options = passkeys.ask_to_add("anna").await.unwrap();
    world.later(5 * MINUTE);
    assert!(is_not_asked_for(passkeys.add("anna", String::new(), &device.make(&options)).await));
    assert_eq!(world.finds::<u32>("SELECT COUNT(*) FROM passkeys"), 1);
}

#[tokio::test]
async fn nothing_is_done_for_a_session_that_ended_meanwhile() {
    let (world, passkeys) = server();
    let options = passkeys.ask_to_add("anna").await.unwrap();
    // As with a new password.
    world.does("DELETE FROM sessions");
    let is_over = |error: NotDone| matches!(error, NotDone::SignedOut);
    assert!(is_over(passkeys.add("anna", String::new(), &Device::new().make(&options)).await.unwrap_err()));
    assert!(is_over(passkeys.ask_to_add("anna").await.unwrap_err()));
    assert!(is_over(passkeys.own("anna").await.unwrap_err()));
    assert!(is_over(passkeys.rename("anna", "pk_", String::new()).await.unwrap_err()));
    assert!(is_over(passkeys.remove("anna", "pk_").await.unwrap_err()));
    assert_eq!(world.finds::<u32>("SELECT COUNT(*) FROM passkeys"), 0);
    assert_eq!(world.mails(), [""; 0]);
}

#[tokio::test]
async fn a_passkey_signs_its_person_in() {
    let (world, passkeys) = server();
    let (anna, berta) = (device(&passkeys, "anna").await, device(&passkeys, "berta").await);
    for (device, person) in [(&anna, "1"), (&berta, "2"), (&anna, "1")] {
        let asked = passkeys.ask_to_sign_in(None);
        let session = passkeys.sign_in(Some(&asked.cookie), &device.sign_in(&asked.options), client(1)).await.unwrap();
        assert!(session.person == person && world.is_in(&session));
    }
    // A device may leave out whose passkey it is.
    let asked = passkeys.ask_to_sign_in(None);
    assert_eq!(sign_in(&passkeys, &asked, &anna.sign_in_with(&asked.options, |sent| sent.user_handle = None)).await, Some("1".into()));
    assert!(own(&passkeys, "anna").await[0]["lastUsedAt"].is_string());
    assert_eq!(world.events(), ["signin.done 1 passkey", "signin.done 2 passkey", "signin.done 1 passkey", "signin.done 1 passkey"]);
}

#[tokio::test]
async fn whatever_is_wrong_signs_nobody_in_and_is_said_of_nothing() {
    let (world, passkeys) = server();
    let (anna, berta) = (device(&passkeys, "anna").await, device(&passkeys, "berta").await);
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
    for (what, device, change) in cases {
        let asked = passkeys.ask_to_sign_in(None);
        assert_eq!(sign_in(&passkeys, &asked, &device.sign_in_with(&asked.options, change)).await, None, "{what}");
    }
    assert_eq!(world.finds::<u32>("SELECT COUNT(*) FROM sessions"), 2);
    assert_eq!(world.finds::<u32>("SELECT COUNT(*) FROM passkeys WHERE last_used_at IS NOT NULL"), 0);
    // Of the first four a signature was checked.
    assert_eq!(world.events(), ["signin.refused nobody passkey, 4 times"]);
    // None of it is in the way of the person.
    let asked = passkeys.ask_to_sign_in(None);
    assert_eq!(sign_in(&passkeys, &asked, &anna.sign_in(&asked.options)).await, Some("1".into()));
}

#[tokio::test]
async fn a_counter_that_does_not_go_on_is_a_copy() {
    let (world, passkeys) = server();
    let device = device(&passkeys, "anna").await;
    let id: String = world.finds("SELECT id FROM passkeys");
    let mut signed_in = Vec::new();
    for counter in [0, 0, 5, 5, 4, 0, 6] {
        let asked = passkeys.ask_to_sign_in(None);
        signed_in.push(sign_in(&passkeys, &asked, &device.sign_in_with(&asked.options, |sent| sent.counter = counter)).await.is_some());
    }
    assert_eq!(signed_in, [true, true, true, false, false, false, true]);
    let line = |sent| format!("passkeys.counter-back account=1 passkey={id} stored=5 sent={sent}");
    assert_eq!(world.log(), [line(5), line(4), line(0)]);
}

#[tokio::test]
async fn an_answer_signs_in_once_in_the_browser_that_asked_and_in_time() {
    let (world, passkeys) = server();
    let device = device(&passkeys, "anna").await;
    let (asked, other) = (passkeys.ask_to_sign_in(None), passkeys.ask_to_sign_in(None));
    let answer = device.sign_in(&asked.options);
    assert_eq!(sign_in(&passkeys, &other, &answer).await, None);
    assert!(matches!(passkeys.sign_in(None, &answer, client(1)).await, Err(Denied::BadPasskey)));
    // Two at the same moment.
    let both = tokio::join!(sign_in(&passkeys, &asked, &answer), sign_in(&passkeys, &asked, &answer));
    assert!(both.0.is_some() != both.1.is_some(), "{both:?}");
    assert_eq!(sign_in(&passkeys, &asked, &answer).await, None);

    // What was asked by the server before it started anew holds.
    let answer = device.sign_in(&other.options);
    assert_eq!(sign_in(&passkeys_with(&world, "", ORIGIN), &other, &answer).await, Some("1".into()));
    let asked = passkeys.ask_to_sign_in(None);
    world.later(5 * MINUTE);
    assert_eq!(sign_in(&passkeys, &asked, &device.sign_in(&asked.options)).await, None);
}

#[tokio::test]
async fn a_suspended_account_is_not_signed_in_until_it_is_served_again() {
    let (world, passkeys) = server();
    let device = device(&passkeys, "anna").await;
    let asked = passkeys.ask_to_sign_in(None);
    let answer = device.sign_in(&asked.options);
    world.does("UPDATE users SET suspended_at = '2026-12-24T08:00:00.000Z' WHERE id = '1'");
    assert_eq!(sign_in(&passkeys, &asked, &answer).await, None);
    world.does("UPDATE users SET suspended_at = NULL WHERE id = '1'");
    // Nothing of the first try was kept.
    assert_eq!(sign_in(&passkeys, &asked, &answer).await, Some("1".into()));
}

#[tokio::test]
async fn a_client_tries_thirty_times_and_fails_five_times_with_one_passkey_in_a_quarter_of_an_hour() {
    let (world, passkeys) = server();
    let device = device(&passkeys, "anna").await;
    let asked = passkeys.ask_to_sign_in(None);
    let (right, wrong) = (device.sign_in(&asked.options), device.sign_in_with(&asked.options, |sent| sent.signature = Some(vec![0])));
    let answer = |answer, cookie: Option<&'static str>, from: u8| {
        let (passkeys, asked) = (&passkeys, &asked);
        async move { passkeys.sign_in(Some(cookie.unwrap_or(&asked.cookie)), answer, client(from)).await }
    };
    for _ in 0..5 {
        assert!(matches!(answer(&wrong, None, 1).await, Err(Denied::BadPasskey)));
    }
    assert!(matches!(answer(&right, None, 1).await, Err(Denied::TooManyFailures(wait)) if wait.0 <= 15 * MINUTE && wait.0 > 14 * MINUTE));
    // An answer to nothing that was asked is no failure, but a try.
    for _ in 0..30 {
        assert!(matches!(answer(&wrong, Some("made up"), 2).await, Err(Denied::BadPasskey)));
    }
    assert!(matches!(answer(&right, None, 2).await, Err(Denied::TooManyTries(_))));
    // Others are not held up, and success forgets the failures.
    assert!(matches!(answer(&wrong, None, 3).await, Err(Denied::BadPasskey)));
    assert_eq!(answer(&right, None, 3).await.unwrap().person, "1");
    world.later(15 * MINUTE);
    let asked = passkeys.ask_to_sign_in(None);
    for from in [1, 2] {
        let asked = if from == 1 { &asked } else { &passkeys.ask_to_sign_in(None) };
        assert!(passkeys.sign_in(Some(&asked.cookie), &device.sign_in(&asked.options), client(from)).await.is_ok());
    }
}

#[tokio::test]
async fn four_are_checked_at_once() {
    let (_world, passkeys) = server();
    let device = device(&passkeys, "anna").await;
    let asked: Vec<_> = (0..5).map(|_| passkeys.ask_to_sign_in(None)).collect();
    let answers: Vec<_> = asked.iter().map(|asked| device.sign_in(&asked.options)).collect();
    let one = |at: usize| passkeys.sign_in(Some(&asked[at].cookie), &answers[at], client(1));
    let (a, b, c, d, e) = tokio::join!(one(0), one(1), one(2), one(3), one(4));
    assert!([a, b, c, d].iter().all(Result::is_ok));
    assert!(matches!(e, Err(Denied::Busy)));
    assert!(one(4).await.is_ok());
}

#[tokio::test]
async fn a_passkey_that_does_not_fit_any_more_is_listed_with_why() {
    let (world, passkeys) = server();
    let device = device(&passkeys, "anna").await;
    passkeys.note_address().await.unwrap();
    passkeys.note_address().await.unwrap();
    assert_eq!((world.mails(), world.log()), (vec!["1 PasskeyAdded".into()], vec![]));

    let moved = passkeys_with(&world, "", "https://board.example");
    for mails in [vec!["PasskeysOfOtherAddress { old: \"tilee.example\", new: \"board.example\", passkeys: 1, accounts: 1 }".to_owned()], vec![]] {
        moved.note_address().await.unwrap();
        let still = "passkeys.other-address address=tilee.example passkeys=1 accounts=1 signing-in-under=board.example".to_owned();
        let changed = (!mails.is_empty()).then(|| "passkeys.address-changed from=tilee.example to=board.example".to_owned());
        assert_eq!(world.log(), changed.into_iter().chain([still]).collect::<Vec<_>>());
        assert_eq!(world.mails(), mails);
    }
    let choosy = passkeys_with(&world, "EdDSA", ORIGIN);
    for (passkeys, problem) in [(&moved, Problem::Address), (&choosy, Problem::Algorithm)] {
        let own = serde_json::to_value(passkeys.own("anna").await.unwrap()).unwrap();
        assert_eq!((&own["passkeys"][0]["fits"], &own["passkeys"][0]["problem"]), (&json!(false), &json!(problem)));
        assert_eq!(passkeys.ask_to_add("anna").await.unwrap()["excludeCredentials"].as_array().unwrap().len(), usize::from(problem != Problem::Address));
        let asked = passkeys.ask_to_sign_in(None);
        let host = if problem == Problem::Address { "board.example" } else { HOST };
        let answer = device.sign_in_with(&asked.options, |sent| {
            sent.host = host;
            sent.client.insert("origin".into(), json!(format!("https://{host}")));
        });
        assert_eq!(sign_in(passkeys, &asked, &answer).await, None);
    }
}

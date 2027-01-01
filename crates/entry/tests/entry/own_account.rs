//! What a person chooses for themselves, and what everybody may know of the server.

use std::fs::write;

use serde_json::{Value, json};
use tilee_rules::hash::sha256;

use crate::world::{Answered, Browser, NO_MAIL, World};

const OPTIONS: &str = "/api/signin/options";

impl Browser {
    async fn sets(&self, body: Value) -> Answered {
        self.asks("PUT", "/api/me", body).await
    }

    async fn has_set(&self) -> [Value; 2] {
        let me = self.sees("/api/me").await;
        [me["timezone"].clone(), me["language"].clone()]
    }

    async fn accepts_terms(&self, terms: Value) -> Answered {
        self.asks("POST", "/api/me/terms", json!({ "terms": terms })).await
    }
}

#[tokio::test]
async fn somebody_chooses_their_time_zone_and_their_language() {
    let world = World::new().await;
    let anna = world.browser_of("anna");
    let chosen = anna.sets(json!({ "timezone": "europe/berlin" })).await;
    assert_eq!((chosen.status, &chosen.body["timezone"], &chosen.body["language"]), (200, &json!("Europe/Berlin"), &json!(null)));
    anna.sets(json!({ "language": "de", "timezone": "Asia/Calcutta" })).await;
    let both = [json!("Asia/Calcutta"), json!("de")];
    assert_eq!(anna.has_set().await, both);

    let wrong = [
        (json!({ "language": "xx", "timezone": "UTC" }), "invalid_language"),
        (json!({ "language": "DE" }), "invalid_language"),
        (json!({ "language": null }), "invalid_language"),
        (json!({ "language": "en", "timezone": "Not/AZone" }), "invalid_timezone"),
        (json!({ "timezone": "" }), "invalid_timezone"),
        (json!({ "timezone": 42 }), "invalid_body"),
        (json!({ "timezone": "UTC", "ifNone": true }), "invalid_body"),
        (json!({ "language": "en", "ifNone": "yes" }), "invalid_body"),
        (json!({}), "invalid_body"),
    ];
    for (body, code) in wrong {
        let refused = anna.sets(body.clone()).await;
        assert_eq!((refused.status, refused.code()), (400, code), "{body}");
    }
    assert_eq!(anna.has_set().await, both, "one that is wrong keeps the other from being taken");
    assert_eq!(world.browser().sets(json!({ "language": "de" })).await.code(), "not_signed_in");
}

#[tokio::test]
async fn somebody_is_called_what_they_choose() {
    let world = World::new().await;
    let anna = world.browser_of("anna");
    let named = anna.sets(json!({ "name": "  Anna   Berg " })).await;
    assert_eq!((named.status, &named.body["user"]["name"]), (200, &json!("Anna Berg")));
    for name in ["", "anna@example", "Anna (admin)", "\u{202e}anna", &"a".repeat(41)] {
        assert_eq!(anna.sets(json!({ "name": name, "timezone": "UTC" })).await.code(), "invalid_name", "{name:?}");
    }
    assert_eq!(anna.sets(json!({ "name": 42 })).await.code(), "invalid_body");
    assert_eq!((&anna.sees("/api/me").await["user"]["name"], anna.has_set().await), (&json!("Anna Berg"), [json!(null), json!(null)]));
    // It is the person's also while they act for a page account.
    anna.acts_for("choir").await;
    let acting = anna.sets(json!({ "name": "Anna B." })).await;
    assert_eq!((&acting.body["actor"]["name"], &acting.body["user"]["handle"]), (&json!("Anna B."), &json!("choir")));
}

#[tokio::test]
async fn a_guess_never_takes_the_place_of_a_language_that_somebody_has() {
    let world = World::new().await;
    let anna = world.browser_of("anna");
    let language = async |body| anna.sets(body).await.body["language"].clone();
    assert_eq!(language(json!({ "language": "en", "ifNone": true })).await, "en");
    assert_eq!(language(json!({ "language": "de", "ifNone": true })).await, "en");
    assert_eq!(language(json!({ "language": "de", "ifNone": false })).await, "de");
}

#[tokio::test]
async fn while_somebody_acts_for_a_page_account_the_zone_is_its_and_the_language_theirs() {
    let world = World::new().await;
    let anna = world.browser_of("anna");
    anna.acts_for("choir").await;
    anna.sets(json!({ "timezone": "Europe/Vienna", "language": "de" })).await;
    assert_eq!(anna.has_set().await, [json!("Europe/Vienna"), json!("de")]);
    anna.acts_for_themselves().await;
    assert_eq!(anna.has_set().await, [json!(null), json!("de")]);
}

#[tokio::test]
async fn somebody_accepts_the_terms_that_they_were_shown() {
    let world = World::new().await;
    assert_eq!(world.browser_of("anna").accepts_terms(json!("0".repeat(64))).await.code(), "no_terms");
    let file = world.kit.settings.data_dir.join("terms");
    write(&file, "Be kind.").unwrap();
    let world = world.again(&[("TERMS_FILE", file.to_str().unwrap())]).await;
    let (anna, heard, terms) = (world.browser_of("anna"), world.hears(), sha256(b"Be kind."));
    for (sent, status, code) in [(json!("0".repeat(64)), 409, "terms_changed"), (json!("yes"), 400, "terms_required"), (json!(null), 400, "terms_required")] {
        let refused = anna.accepts_terms(sent).await;
        assert_eq!((refused.status, refused.code()), (status, code));
    }
    assert_eq!((anna.sees("/api/me").await["terms"].clone(), heard.lock().unwrap().len()), (json!("new"), 0));

    // They are the person's, whomever they act for.
    anna.acts_for("choir").await;
    let accepted = anna.accepts_terms(json!(terms)).await;
    assert_eq!((accepted.status, &accepted.body["user"]["handle"], accepted.body.get("terms")), (200, &json!("choir"), None));
    assert_eq!(world.finds::<String>("SELECT group_concat(id || ' ' || terms_accepted_at) FROM users WHERE terms_hash <> ''"), "1 2026-12-24T08:00:00.123Z");
    assert_eq!(*heard.lock().unwrap(), ["operators invitations", "1 notices"]);
    assert_eq!(anna.accepts_terms(json!(terms)).await.status, 200);
    assert_eq!(heard.lock().unwrap().len(), 2, "nothing is new the second time");
}

#[tokio::test]
async fn what_waits_for_somebody_about_their_own_account() {
    let world = World::new().await;
    let file = world.kit.settings.data_dir.join("terms");
    write(&file, "Be kind.").unwrap();
    let world = world.again(&[("TERMS_FILE", file.to_str().unwrap())]).await;
    // Anna has an e-mail address, and Berta runs the server and has none.
    let (anna, berta, terms) = (world.browser_of("anna"), world.browser_of("berta"), sha256(b"Be kind."));
    let list = async |browser: &Browser| {
        let listed = browser.sees("/api/notices").await["notices"].clone();
        let of = |notice: &Value| (notice["key"].as_str().unwrap().replace(&terms, "#"), notice["group"].clone(), notice.get("state").or(notice.get("count")).cloned());
        listed.as_array().unwrap().iter().map(of).collect::<Vec<_>>()
    };
    let entry = |key: &str, group: &str, more: Option<Value>| (key.to_owned(), json!(group), more);
    assert_eq!(list(&anna).await, [entry("terms:#", "waiting", Some(json!("new")))]);
    let persons = world.finds::<i64>("SELECT COUNT(*) FROM users WHERE kind = 'person'");
    assert_eq!(list(&berta).await, [entry("address", "waiting", None), entry("terms:#", "waiting", Some(json!("new"))), entry("admin-terms:#", "admin", Some(json!(persons)))]);
    assert_eq!(anna.accepts_terms(json!(terms)).await.status, 200);
    assert_eq!((list(&anna).await, &list(&berta).await[2].2), (vec![], &Some(json!(persons - 1))));

    // A page account has neither, whoever acts for it.
    world.does("UPDATE users SET terms_hash = 'other' WHERE id = '1'");
    assert_eq!(list(&anna).await, [entry("terms:#", "waiting", Some(json!("changed")))]);
    anna.acts_for("choir").await;
    assert_eq!(list(&anna).await, []);

    // No address is asked for where no mail goes out.
    let silent = world.again(&NO_MAIL).await;
    assert_eq!(list(&silent.browser_of("berta")).await, []);
}

#[tokio::test]
async fn everybody_may_know_what_a_server_has() {
    let world = World::with(&[("PAGES", "off"), ("PASSKEYS", "off")]).await;
    let without = World::with(&[&NO_MAIL[..], &[("PASSKEYS", "off"), ("PAGES", "off")]].concat()).await;
    without.does("DELETE FROM account_addresses");
    let plain = json!({
        "addresses": false, "codes": false, "privacy": false, "imprint": false, "appName": "Tilee", "registration": "invite", "workspaceMode": "provisioned",
        "accountsLeft": null, "events": true, "devices": true
    });
    assert_eq!(without.browser().sees(OPTIONS).await, plain);

    let file = world.kit.settings.data_dir.join("text");
    write(&file, "Words.").unwrap();
    let text = file.to_str().unwrap();
    let all =
        [("REGISTRATION", "open"), ("WORKSPACE_MODE", "byo"), ("PRIVACY_FILE", text), ("IMPRINT_FILE", text), ("TERMS_FILE", text), ("SERVERS", "on"), ("APP_NAME", "Kacheln")];
    let world = world.again(&all).await;
    world.kit.offers("telegram");
    let full = json!({
        "addresses": true, "codes": true, "privacy": true, "imprint": true, "appName": "Kacheln", "registration": "open", "workspaceMode": "byo", "accountsLeft": 996,
        "events": true, "devices": true, "pages": true, "passkeys": true, "terms": true, "otherServers": true, "telegram": true
    });
    assert_eq!(world.browser().sees(OPTIONS).await, full);
}

#[tokio::test]
async fn an_open_server_says_how_many_more_people_it_takes_unless_it_keeps_that() {
    let world = World::new().await;
    let file = world.kit.settings.data_dir.join("privacy");
    write(&file, "Words.").unwrap();
    let open = [("REGISTRATION", "open"), ("WORKSPACE_MODE", "byo"), ("PRIVACY_FILE", file.to_str().unwrap())];
    // There are three persons and a page account.
    for (settings, left) in [
        (&[("MAX_ACCOUNTS", "10")][..], json!(6)),
        (&[("MAX_ACCOUNTS", "10"), ("MAX_PEOPLE", "5")], json!(2)),
        (&[("MAX_ACCOUNTS", "4"), ("MAX_PEOPLE", "4")], json!(0)),
        (&[("MAX_ACCOUNTS", "10"), ("MAX_PEOPLE", "2")], json!(0)),
        (&[("ACCOUNTS_LEFT_SHOWN", "off")], json!(null)),
        (&[("REGISTRATION", "closed")], json!(null)),
    ] {
        let world = world.again(&[&open[..], settings].concat()).await;
        assert_eq!(world.browser().sees(OPTIONS).await["accountsLeft"], left, "{settings:?}");
    }
}

#[tokio::test]
async fn the_start_says_what_is_set_for_nothing_and_what_may_be_missing() {
    let world = World::new().await.again(&[]).await;
    let said = |world: &World| ["admins.", "imprint.", "terms."].iter().flat_map(|about| world.said_at_start(about)).map(str::to_owned).collect::<Vec<_>>();
    assert_eq!(said(&world), [""; 0]);
    let file = world.kit.settings.data_dir.join("privacy");
    write(&file, "Words.").unwrap();
    world.does("UPDATE users SET handle = 'impressum' WHERE id = '4'");
    let settings = [("ADMINS", "berta, choir, dora"), ("REGISTRATION", "open"), ("WORKSPACE_MODE", "byo"), ("PRIVACY_FILE", file.to_str().unwrap())];
    let lines = said(&world.again(&settings).await);
    let events: Vec<_> = lines.iter().map(|line| line.split(" so=").next().unwrap()).collect();
    assert_eq!(
        events,
        ["admins.no-account ADMINS=dora", "admins.page-account ADMINS=choir", "imprint.handle account=impressum", "imprint.none set=IMPRINT_FILE", "terms.none set=TERMS_FILE"]
    );
}

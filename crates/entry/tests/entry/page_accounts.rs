//! Accounts that stand for a thing, and the persons who manage them.

use std::time::Duration;

use serde_json::{Value, json};
use tilee_kit::live::Topic;
use tilee_kit::secrets::hash;
use tilee_kit::{By, Caller};

use crate::world::{Answered, Browser, World};

const ALL: &str = "/api/page-accounts";
const ACT: &str = "/api/session/act-as";
const HOUR: Duration = Duration::from_secs(60 * 60);

impl Browser {
    async fn makes(&self, handle: &str, name: &str) -> Answered {
        self.asks("POST", ALL, json!({ "handle": handle, "name": name })).await
    }

    async fn manager(&self, method: &str, account: &str, person: &str) -> Answered {
        self.asks(method, &format!("{ALL}/{account}/managers/{person}"), json!(null)).await
    }

    async fn asks_to_act_for(&self, handle: &str) -> Answered {
        self.asks("POST", ACT, json!({ "handle": handle })).await
    }

    pub async fn acts_for(&self, handle: &str) {
        let acts = self.asks_to_act_for(handle).await;
        assert_eq!((acts.status, &acts.body["user"]["handle"]), (200, &json!(handle)));
    }

    pub async fn acts_for_themselves(&self) -> Value {
        let acts = self.asks("DELETE", ACT, json!(null)).await;
        assert_eq!(acts.status, 200);
        acts.body
    }

    /// The handles of the page accounts that they manage.
    async fn manages(&self) -> Vec<String> {
        let all = self.sees(ALL).await;
        all["accounts"].as_array().unwrap().iter().map(|account| account["handle"].as_str().unwrap().to_owned()).collect()
    }
}

#[tokio::test]
async fn a_person_makes_one_and_is_its_owner() {
    let world = World::new().await;
    let anna = world.browser_of("anna");
    let made = anna.makes(" Garden ", "  The   garden ").await;
    let told = |handle: &str, name: &str| json!({ "handle": handle, "name": name });
    let garden = json!({ "handle": "garden", "name": "The garden", "managers": [told("anna", "Anna A.")], "owner": "anna" });
    assert_eq!((made.status, &made.body), (201, &garden));
    let choir = json!({ "handle": "choir", "name": "The choir", "managers": [told("anna", "Anna A.")], "owner": "anna" });
    // By their names.
    assert_eq!(anna.sees(ALL).await, json!({ "accounts": [choir, garden], "max": 5 }));
    assert_eq!(world.browser_of("berta").sees(ALL).await, json!({ "accounts": [], "max": 5 }));
    let kept = "SELECT group_concat(kind || ' ' || (id GLOB '[1-9]*') || ' ' || length(id) || password) FROM users WHERE handle = 'garden'";
    assert_eq!(world.finds::<String>(kept), "page 1 15");
    assert_eq!(world.events(), ["account.made garden page"]);

    let renamed = anna.asks("PATCH", "/api/page-accounts/garden", json!({ "name": "Our garden" })).await;
    assert_eq!((renamed.status, &renamed.body["name"]), (200, &json!("Our garden")));
    assert_eq!(anna.asks("PATCH", "/api/page-accounts/garden", json!({ "name": "\u{202e}x" })).await.code(), "invalid_body");
    assert_eq!(world.finds::<String>("SELECT name FROM users WHERE handle = 'garden'"), "Our garden");
}

#[tokio::test]
async fn only_so_many_are_made() {
    let world = World::new().await;
    let anna = world.browser_of("anna");
    for (handle, status, code) in [("-a", 400, "invalid_handle"), ("Ö", 400, "invalid_handle"), ("settings", 400, "reserved_handle"), ("berta", 409, "handle_taken")] {
        let refused = anna.makes(handle, "Something").await;
        assert_eq!((refused.status, refused.code()), (status, code), "{handle}");
    }
    // One of them is the choir.
    for number in 1..=4 {
        assert_eq!(anna.makes(&format!("thing{number}"), "Thing").await.status, 201);
    }
    assert_eq!(anna.makes("thing5", "Thing").await.code(), "too_many_page_accounts");

    // Deleting them does not let anybody use up handles.
    world.later(HOUR);
    world.does("DELETE FROM users WHERE handle GLOB 'thing[1-4]'");
    assert_eq!(anna.makes("thing5", "Thing").await.status, 201);
    let refused = anna.makes("thing6", "Thing").await;
    assert_eq!((refused.status, refused.code(), &refused.body["retryAt"]), (429, "page_accounts_today", &json!("2026-12-25T08:00:00.123Z")));
    world.later(23 * HOUR);
    assert_eq!(anna.makes("thing6", "Thing").await.status, 201);

    let world = world.again(&[("MAX_ACCOUNTS", "6"), ("MAX_PAGE_ACCOUNTS", "0")]).await;
    assert_eq!(world.browser_of("berta").makes("full", "Full").await.code(), "too_many_page_accounts");
    let world = world.again(&[("MAX_ACCOUNTS", "6")]).await;
    assert_eq!(world.browser_of("berta").makes("full", "Full").await.code(), "accounts_full");
}

#[tokio::test]
async fn a_manager_adds_another_person() {
    let world = World::new().await;
    let (anna, berta) = (world.browser_of("anna"), world.browser_of("berta"));
    for (named, status, code) in [
        ("nobody", 404, "unknown_user"),
        // A page account manages nothing.
        ("choir", 404, "unknown_user"),
        ("berta@example.org", 404, "other_server"),
        ("%C3%96", 404, "unknown_user"),
    ] {
        let refused = anna.manager("PUT", "choir", named).await;
        assert_eq!((refused.status, refused.code()), (status, code), "{named}");
    }
    let added = anna.manager("PUT", "choir", "Berta@tilee.example").await;
    assert_eq!((added.status, &added.body["managers"][1]["handle"], &added.body["owner"]), (200, &json!("berta"), &json!("anna")));
    // Twice is as once.
    assert_eq!(anna.manager("PUT", "choir", "berta").await.body, added.body);
    assert_eq!(berta.manages().await, ["choir"]);

    let world = world.again(&[("MAX_PAGE_ACCOUNTS", "1")]).await;
    assert_eq!(world.browser_of("anna").manager("PUT", "choir", "carl").await.status, 200);
    world.does(
        "INSERT INTO users (id, handle, name, password, created_at, kind) VALUES ('5', 'club', 'Club', '', '2026-12-01T00:00:00.000Z', 'page');
                INSERT INTO page_managers VALUES ('5', '4', '2026-12-01T00:00:00.000Z');",
    );
    assert_eq!(world.browser_of("carl").manager("PUT", "club", "berta").await.code(), "too_many_page_accounts");
}

#[tokio::test]
async fn what_a_manager_made_for_it_ends_with_them() {
    let world = World::new().await;
    let (anna, berta) = (world.browser_of("anna"), world.browser_of("berta"));
    world.later(HOUR);
    anna.manager("PUT", "choir", "berta").await;
    world.does(
        "INSERT INTO publish_sources (id, user_id, name, token_hash, widgets, sites, place, created_by, created_at) VALUES
                  ('s1', '3', 'Calendar', 'h1', '[]', '[]', 1, '2', '2026-12-01T00:00:00.000Z'), ('s2', '3', 'News', 'h2', '[]', '[]', 2, '1', '2026-12-01T00:00:00.000Z');
                INSERT INTO push_addresses (owner_id, widget, token, hash, created_at) VALUES
                  ('3', 'songs', 'x', 'p1', '2026-12-01T00:00:00.000Z'), ('3', 'dates', 'x', 'p2', '2026-12-01T00:00:00.000Z');",
    );
    let refused = berta.manager("DELETE", "choir", "anna").await;
    assert_eq!((refused.status, refused.code()), (403, "not_owner"));
    assert_eq!(anna.manager("DELETE", "choir", "carl").await.code(), "unknown_user");

    berta.acts_for("choir").await;
    let as_choir =
        Caller::new("3", By::Session { person: "2".into(), session: hash("berta").into() }, |everyone| Ok(everyone.acts(&hash("berta"))?.is_some_and(|acts| acts.account == "3")));
    let _open = world.kit.live.open().of(&as_choir).hearing(Topic::Account("3".into()));
    let heard = world.hears();
    let removed = anna.manager("DELETE", "choir", "BERTA").await;
    assert_eq!((removed.status, &removed.body["removed"]), (200, &json!({ "sources": ["Calendar"], "pushAddresses": ["dates", "songs"] })));
    assert_eq!(removed.body["managers"], json!([{ "handle": "anna", "name": "Anna A." }]));
    assert_eq!(*heard.lock().unwrap(), ["3 sources"]);
    assert_eq!(world.kit.live.hearing(&Topic::Account("3".into())), 0, "nothing more of the choir comes to Berta");
    assert_eq!(berta.who().await.as_deref(), Some("berta"));
    let last = anna.manager("DELETE", "choir", "anna").await;
    assert_eq!((last.status, last.code()), (409, "last_manager"));

    // Whoever is not the owner can still go.
    anna.manager("PUT", "choir", "berta").await;
    assert_eq!(berta.manager("DELETE", "choir", "berta").await.status, 200);
    assert_eq!(berta.manages().await, [""; 0]);
}

#[tokio::test]
async fn a_browser_acts_for_it_and_no_other_browser_of_the_person_does() {
    let world = World::new().await;
    let anna = world.browser_of("anna");
    world.db.execute("INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES (?1, '1', ?2, ?2)", [&hash("phone"), "2026-12-24T07:30:00.000Z"]).unwrap();
    let phone = world.browser_of("phone");
    let alone = anna.sees("/api/me").await;
    let acts = anna.asks_to_act_for(" Choir").await;
    assert_eq!((&acts.body["kind"], &acts.body["actor"]), (&json!("page"), &json!({ "handle": "anna", "name": "Anna A." })));
    let shown = anna.sees("/api/me").await;
    // The answer says whom the browser acts for now, and nothing of what the server is like.
    let fields = |body: &Value| body.as_object().unwrap().keys().cloned().collect::<Vec<_>>();
    assert_eq!(fields(&acts.body), ["user", "timezone", "language", "kind", "actor"]);
    assert!(acts.body.as_object().unwrap().iter().all(|(field, value)| &shown[field] == value));
    assert_eq!(phone.who().await.as_deref(), Some("anna"));
    // What it lists and makes is the person's.
    assert_eq!(anna.makes("garden", "Garden").await.body["owner"], "anna");
    assert_eq!(anna.manages().await, ["garden", "choir"]);
    anna.acts_for("garden").await;
    let themselves = anna.acts_for_themselves().await;
    assert_eq!((fields(&themselves), &themselves["user"]), (vec!["user".to_owned(), "timezone".to_owned(), "language".to_owned()], &alone["user"]));
    assert_eq!(anna.sees("/api/me").await, alone);
}

#[tokio::test]
async fn whoever_does_not_manage_an_account_is_not_told_whether_there_is_one() {
    let world = World::new().await;
    let berta = world.browser_of("berta");
    let refused = berta.asks_to_act_for("nobody").await;
    assert_eq!((refused.status, refused.code()), (404, "unknown_page_account"));
    for handle in ["choir", "anna", "berta", "../choir", ""] {
        assert_eq!(berta.asks_to_act_for(handle).await.body, refused.body, "{handle}");
    }
    for (method, path, body) in [
        ("PATCH", "choir", json!({ "name": "Mine" })),
        // Also when what they sent is wrong.
        ("PATCH", "choir", json!({ "name": 1 })),
        ("PATCH", "berta", json!({ "name": "Mine" })),
        ("PUT", "choir/managers/berta", json!(null)),
        ("DELETE", "choir/managers/anna", json!(null)),
    ] {
        assert_eq!(berta.asks(method, &format!("{ALL}/{path}"), body).await.body, refused.body, "{method} {path}");
    }

    // One that is being deleted is gone for its managers as well.
    let anna = world.browser_of("anna");
    world.is_being_deleted("3");
    assert_eq!(anna.manages().await, [""; 0]);
    assert_eq!(anna.asks_to_act_for("choir").await.body, refused.body);
    assert_eq!(anna.asks("PATCH", "/api/page-accounts/choir", json!({ "name": "Mine" })).await.body, refused.body);
}

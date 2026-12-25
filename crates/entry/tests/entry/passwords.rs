//! Signing in with a password, giving it again, and signing out.

use std::time::Duration;

use axum::http::{Request, header};
use serde_json::{Value, json};

use crate::world::{Answered, Browser, PASSWORD, World};

const WRONG: &str = "wrong horse battery";
const MINUTE: Duration = Duration::from_secs(60);

impl Browser {
    pub async fn signs_in_as(&self, login: &str, password: &str) -> Answered {
        self.asks("POST", "/api/session", json!({ "login": login, "password": password })).await
    }

    /// Whom this signs in, or the code of the refusal.
    async fn becomes(&self, login: &str, password: &str) -> String {
        let answered = self.signs_in_as(login, password).await;
        let is_in = answered.status == 200;
        if is_in { answered.body["user"]["handle"].as_str().unwrap() } else { answered.code() }.to_owned()
    }

    async fn confirms(&self, password: &str) -> Answered {
        self.asks("POST", "/api/passkeys/registration", json!({ "password": password })).await
    }
}

#[tokio::test]
async fn a_handle_or_an_address_signs_in_with_the_password() {
    let world = World::new().await;
    for login in ["anna", " Anna ", "@anna", "anna@example.org", " ANNA@EXAMPLE.ORG ", "anna@tilee.example", "@Anna@Tilee.example", "anna@tilee.example:443"] {
        let browser = world.browser();
        assert_eq!(browser.becomes(login, PASSWORD).await, "anna", "{login}");
        assert_eq!(browser.who().await.as_deref(), Some("anna"));
    }
    // Whose e-mail address it is comes before whose address on this server it is.
    world.has_address("2", "anna@tilee.example");
    assert_eq!(world.browser().becomes("anna@tilee.example", PASSWORD).await, "berta");
    assert_eq!(world.browser().becomes("anna", PASSWORD).await, "anna");
}

#[tokio::test]
async fn whoever_is_refused_does_not_learn_why() {
    let world = World::new().await;
    world.does(
        "INSERT INTO account_deletions (user_id, handle, kind, workspace, by_whom, started_at, step, step_at)
         SELECT id, handle, kind, workspace_mode, 'person', created_at, 'started', created_at FROM users WHERE handle = 'berta'",
    );
    let refused = world.browser().signs_in_as("anna", WRONG).await;
    assert_eq!((refused.status, refused.code()), (401, "bad_credentials"));
    for login in ["nobody", "@@anna", "anna@tilee.example:4400", "anna@other.example", "anna@example.com", "choir", "carl", "berta", ""] {
        let browser = world.browser();
        let answered = browser.signs_in_as(login, PASSWORD).await;
        assert_eq!((answered.status, &answered.body), (401, &refused.body), "{login}");
        assert!(!answered.headers.contains_key(header::SET_COOKIE) && browser.who().await.is_none());
    }
}

#[tokio::test]
async fn a_body_is_a_login_and_a_password_of_a_page_of_the_server() {
    let world = World::new().await;
    let browser = world.browser();
    for body in [
        json!({ "password": PASSWORD }),
        json!({ "handle": "anna", "password": PASSWORD }),
        json!({ "login": "anna" }),
        json!({ "login": "a".repeat(301), "password": PASSWORD }),
        json!({ "login": "anna", "password": "a".repeat(1025) }),
    ] {
        let refused = browser.asks("POST", "/api/session", body).await;
        assert_eq!((refused.status, refused.code()), (400, "invalid_body"));
    }
    let elsewhere = Request::builder().method("POST").uri("/api/session").header(header::ORIGIN, "https://tiles.tilee.example");
    let refused = browser.sends(elsewhere, json!({ "login": "anna", "password": PASSWORD })).await;
    assert_eq!((refused.status, refused.code()), (403, "forbidden_origin"));
}

#[tokio::test]
async fn the_cookie_is_the_sessions_and_the_server_keeps_no_secret() {
    let world = World::new().await;
    let browser = world.browser();
    let answered = browser.signs_in_as("anna", PASSWORD).await;
    let cookie = answered.headers[header::SET_COOKIE].to_str().unwrap().to_owned();
    let secret = browser.cookies.lock().unwrap()["__Host-board_session"].clone();
    assert_eq!(cookie, format!("__Host-board_session={secret}; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax"));
    assert_eq!((secret.len(), world.finds::<u32>(&format!("SELECT COUNT(*) FROM sessions WHERE hash = '{secret}'"))), (43, 0));

    // A name that a sibling's page could set as well is not read.
    let sibling = world.browser();
    sibling.cookies.lock().unwrap().insert("board_session".into(), secret);
    assert_eq!(sibling.who().await, None);
    assert_eq!(world.events(), ["signin.done anna password"]);
}

#[tokio::test]
async fn whoever_signs_out_is_out_in_that_browser() {
    let world = World::new().await;
    let (here, elsewhere) = (world.browser_of("anna"), world.browser());
    assert_eq!(elsewhere.becomes("anna", PASSWORD).await, "anna");
    let cookies = here.cookies.lock().unwrap().clone();
    let out = here.asks("DELETE", "/api/session", json!(null)).await;
    assert_eq!((out.status, &out.body), (200, &json!({ "ok": true })));
    assert!(out.headers[header::SET_COOKIE].to_str().unwrap().starts_with("__Host-board_session=; Max-Age=0; Path=/;"));
    *here.cookies.lock().unwrap() = cookies;
    assert_eq!((here.who().await, elsewhere.who().await.as_deref()), (None, Some("anna")));
    for browser in [here, world.browser()] {
        assert_eq!(browser.asks("DELETE", "/api/session", json!(null)).await.status, 200);
    }
}

#[tokio::test]
async fn a_suspended_account_is_told_so_to_whoever_knows_its_password() {
    let world = World::new().await;
    world.does("UPDATE users SET suspended_at = '2026-12-24T08:00:00.000Z' WHERE id = '1'");
    assert_eq!(world.browser().becomes("anna", WRONG).await, "bad_credentials");
    let refused = world.browser().signs_in_as("anna", PASSWORD).await;
    assert_eq!((refused.status, refused.code()), (403, "account_suspended"));
    assert_eq!(world.finds::<u32>("SELECT COUNT(*) FROM sessions"), 3);
}

#[tokio::test]
async fn five_failures_with_a_login_are_all_for_a_quarter_of_an_hour() {
    let world = World::new().await;
    let browser = world.browser();
    // Each of these is one login, however it is typed, and whether there is an account or not.
    for (at, spellings) in
        [["anna", " @ANNA "], ["anna@example.org", "Anna@Example.org"], ["anna@tilee.example", "@Anna@tilee.example:443"], ["nobody", "Nobody"]].iter().enumerate()
    {
        let browser = browser.clone().from(1 + at as u8);
        for spelling in spellings.iter().cycle().take(5) {
            assert_eq!(browser.becomes(spelling, WRONG).await, "bad_credentials", "{spelling}");
        }
        for spelling in spellings {
            let refused = browser.signs_in_as(spelling, PASSWORD).await;
            assert_eq!((refused.status, refused.code()), (429, "too_many_attempts"), "{spelling}");
            assert!((1..=900).contains(&refused.wait()));
        }
        assert_eq!(browser.becomes("berta", PASSWORD).await, "berta");
    }
    // The other logins of the same account and other places are not held up, and success forgets the failures.
    assert_eq!(browser.becomes("anna@example.org", PASSWORD).await, "anna");
    let third = browser.clone().from(9);
    for _ in 0..3 {
        for _ in 0..4 {
            assert_eq!(third.becomes("anna", WRONG).await, "bad_credentials");
        }
        assert_eq!(third.becomes("anna", PASSWORD).await, "anna");
    }
    world.later(15 * MINUTE);
    assert_eq!(browser.becomes("anna", PASSWORD).await, "anna");
}

#[tokio::test]
async fn a_known_handle_is_not_locked_from_many_places() {
    let world = World::new().await;
    for from in 1..=30 {
        assert_eq!(world.browser().from(from).becomes("anna", WRONG).await, "bad_credentials");
    }
    assert_eq!(world.browser().from(99).becomes("anna", PASSWORD).await, "anna");
}

#[tokio::test]
async fn a_client_tries_thirty_times_in_a_quarter_of_an_hour() {
    let world = World::new().await;
    let browser = world.browser();
    for at in 0..30 {
        assert_eq!(browser.becomes(&format!("somebody{at}"), WRONG).await, "bad_credentials");
    }
    let refused = browser.signs_in_as("anna", PASSWORD).await;
    assert_eq!((refused.status, refused.code()), (429, "too_many_attempts"));
    assert_eq!(world.browser().from(2).becomes("anna", PASSWORD).await, "anna");
    world.later(15 * MINUTE);
    assert_eq!(browser.becomes("anna", PASSWORD).await, "anna");
}

#[tokio::test]
async fn a_password_that_is_asked_for_again_counts_with_signing_in() {
    let world = World::new().await;
    let anna = world.browser_of("anna");
    for _ in 0..2 {
        assert_eq!(anna.confirms(WRONG).await.code(), "bad_credentials");
        assert_eq!(anna.becomes("anna", WRONG).await, "bad_credentials");
    }
    assert_eq!(anna.confirms(WRONG).await.code(), "bad_credentials");
    assert_eq!(anna.becomes("anna", PASSWORD).await, "too_many_attempts");
    assert_eq!(anna.confirms(PASSWORD).await.code(), "too_many_attempts");
    assert_eq!(anna.from(2).confirms(PASSWORD).await.status, 200);
    assert_eq!(world.events(), ["signin.refused anna password, 5 times"]);
}

#[tokio::test]
async fn two_are_hashed_at_once() {
    let world = World::new().await;
    let browsers = [world.browser(), world.browser(), world.browser()];
    let [one, two, three] = &browsers;
    let stopped = world.stops();
    let refused = async {
        // However often: that there is no room is no try of theirs.
        for _ in 0..40 {
            assert_eq!(three.signs_in_as("anna", PASSWORD).await.code(), "busy");
        }
        let refused = three.signs_in_as("nobody", PASSWORD).await;
        drop(stopped);
        refused
    };
    let (one, two, third) = tokio::join!(one.signs_in_as("anna", PASSWORD), two.signs_in_as("berta", PASSWORD), refused);
    assert_eq!((one.status, two.status), (200, 200));
    assert_eq!((third.status, third.code(), third.wait()), (429, "busy", 1));
    assert_eq!(three.becomes("anna", PASSWORD).await, "anna");
}

#[tokio::test]
async fn whoever_is_signed_in_is_told_who_they_are() {
    let world = World::new().await;
    world.does(
        "UPDATE users SET timezone = 'Europe/Berlin', language = 'de' WHERE id = '1'; 
         INSERT INTO onboarding (user_id, state, created_at) SELECT id, iif(id = '1', 'agent', 'done'), created_at FROM users WHERE id IN ('1', '2')",
    );
    let anna = json!({
        "user": { "handle": "anna", "name": "Anna A." }, "timezone": "Europe/Berlin", "language": "de", "admin": false, "onboarding": "agent",
        "address": "Anna@example.org", "server": "tilee.example", "workspaceMode": "hub",
    });
    let browser = world.browser();
    assert_eq!(browser.signs_in_as("anna", PASSWORD).await.body, anna);
    assert_eq!(browser.asks("GET", "/api/me", json!(null)).await.body, anna);
    let berta = json!({
        "user": { "handle": "berta", "name": "Berta" }, "timezone": null, "language": null, "admin": true, "onboarding": "done",
        "address": null, "server": "tilee.example", "workspaceMode": "hub",
    });
    assert_eq!(world.browser().signs_in_as("berta", PASSWORD).await.body, berta);

    // For a page account the person stays who they are.
    world.does("UPDATE sessions SET acting_as = '3' WHERE user_id = '1'; UPDATE users SET builder_off_at = '2026-12-24T08:00:00.000Z' WHERE id = '1'");
    let choir = json!({
        "user": { "handle": "choir", "name": "The choir" }, "kind": "page", "actor": { "handle": "anna", "name": "Anna A." }, "timezone": null, "language": "de",
        "admin": false, "onboarding": "done", "address": "Anna@example.org", "server": "tilee.example", "noBuilder": true, "workspaceMode": "hub",
    });
    assert_eq!(browser.asks("GET", "/api/me", json!(null)).await.body, choir);

    let carl = world.browser_of("carl").asks("GET", "/api/me", json!(null)).await.body;
    assert_eq!((&carl["noPassword"], &carl["workspaceMode"]), (&json!(true), &json!("byo")));
    let nobody = world.browser().asks("GET", "/api/me", json!(null)).await;
    assert_eq!((nobody.status, nobody.code()), (401, "not_signed_in"));
}

#[tokio::test]
async fn the_operators_texts_are_shown_as_they_are_written() {
    let world = World::new().await;
    for (path, code) in [("/api/privacy", "no_privacy"), ("/api/imprint", "no_imprint"), ("/api/terms", "no_terms")] {
        let none = world.browser().asks("GET", path, json!(null)).await;
        assert_eq!((none.status, none.code()), (404, code));
    }
    assert_eq!(world.browser_of("anna").asks("GET", "/api/me", json!(null)).await.body.get("terms"), None);

    let text = "# Terms\r\n\r\nGröße zählt nicht. <script>alert(1)</script>\n";
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("terms.md");
    std::fs::write(&file, text).unwrap();
    let file = file.to_str().unwrap();
    let with = world.again(&[("TERMS_FILE", file), ("IMPRINT_FILE", file), ("SERVERS", "on")]).await;
    assert_eq!(with.browser().asks("GET", "/api/imprint", json!(null)).await.body, json!({ "text": text }));
    let terms = with.browser().asks("GET", "/api/terms", json!(null)).await.body;
    let hash = tilee_rules::hash::sha256(text.as_bytes());
    assert_eq!(terms, json!({ "text": text, "hash": hash }));

    let told = async || with.browser_of("anna").asks("GET", "/api/me", json!(null)).await.body;
    let me = told().await;
    assert_eq!((&me["terms"], &me["otherServers"]), (&json!("new"), &json!(true)));
    with.does("UPDATE users SET terms_hash = 'of others', terms_accepted_at = '2026-12-01T00:00:00.000Z' WHERE id = '1'");
    assert_eq!(told().await["terms"], "changed");
    with.does(&format!("UPDATE users SET terms_hash = '{hash}' WHERE id = '1'"));
    assert_eq!(told().await.get("terms"), None::<&Value>);
}

#[tokio::test]
async fn a_program_signs_in_without_an_origin_but_no_browser_that_is_signed_in() {
    let world = World::new().await;
    let browser = world.browser();
    let signs_in = || browser.sends(Request::builder().method("POST").uri("/api/session"), json!({ "login": "anna", "password": PASSWORD }));
    assert_eq!(signs_in().await.status, 200);
    let refused = signs_in().await;
    assert_eq!((refused.status, refused.code()), (403, "forbidden_origin"));
}

#[tokio::test]
async fn a_hub_without_accounts_has_one_person_and_no_way_in() {
    let world = World::new().await.again(&[("MODE", "local"), ("PUBLIC_ORIGIN", "http://localhost:4400")]).await;
    let me = world.browser().sends(Request::builder().uri("/api/me"), json!(null)).await;
    assert_eq!((me.status, me.body), (200, json!({ "user": { "handle": "local", "name": "local" }, "timezone": null, "language": null })));
    for path in ["/api/session", "/api/passkeys", "/api/terms"] {
        assert_eq!(world.browser().sends(Request::builder().uri(path), json!(null)).await.status, 404, "{path}");
    }
}

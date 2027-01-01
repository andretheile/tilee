//! A new password: for somebody who forgot theirs, with a code by mail or with a link from the administrator, and for
//! somebody who is signed in, with the one they have.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;
use tilee_kit::secrets::hash;
use tilee_workspaces::MovedToHub;

use crate::world::{Answered, Browser, PASSWORD, World};

const NEW: &str = "a brand new password";
/// The secret of an administrator's link.
const LINK: &str = "link";

impl Browser {
    async fn chooses(&self, password: &str) -> Answered {
        self.asks("POST", "/api/password-reset", json!({ "password": password })).await
    }

    async fn chooses_with_link(&self, password: &str) -> Answered {
        self.asks("POST", &format!("/api/password-resets/{LINK}"), json!({ "password": password })).await
    }

    /// What its session's cookie holds.
    fn secret(&self) -> String {
        self.cookies.lock().unwrap()["__Host-board_session"].clone()
    }

    async fn changes(&self, password: &str, new: &str) -> Answered {
        self.asks("POST", "/api/me/password", json!({ "password": password, "new": new, "device": "here" })).await
    }
}

impl World {
    /// Somebody who forgot Anna's password and typed the code that her address was sent.
    async fn proven(&self) -> Browser {
        let browser = self.browser();
        browser.wants_code("anna@example.org").await;
        assert_eq!(browser.types(&self.code_for("anna@example.org").await).await.body["handle"], "anna");
        browser
    }

    /// The administrator makes a link for this account, which can be used until `ends`.
    fn links(&self, account: &str, ends: &str) {
        self.does(&format!(
            "DELETE FROM password_resets;
             INSERT INTO password_resets (hash, user_id, created_at, expires_at) VALUES ('{}', '{account}', '2026-12-24T07:00:00.000Z', '{ends}')",
            hash(LINK)
        ));
    }

    fn has_passkey(&self, account: &str) {
        self.does(&format!(
            "INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, rp_id, origin, name, device_type, created_at)
             VALUES ('pk', '{account}', 'credential', x'00', -7, 'tilee.example', 'https://tilee.example', 'Phone', 'singleDevice', '2026-12-01T00:00:00.000Z')"
        ));
    }

    /// Whose board came back to the hub, from now on.
    fn hears_of_boards(&self) -> impl Fn() -> Vec<String> {
        let heard = Arc::new(Mutex::new(Vec::new()));
        let hears = Arc::clone(&heard);
        self.kit.on(move |MovedToHub { account, .. }: &MovedToHub| hears.lock().unwrap().push(account.to_string()));
        move || std::mem::take(&mut heard.lock().unwrap())
    }
}

/// Whether a password signs in.
async fn signs_in(world: &World, password: &str) -> bool {
    world.browser().from(9).signs_in_as("anna", password).await.status == 200
}

#[tokio::test]
async fn a_code_gives_a_new_password_and_ends_every_other_way_in() {
    let world = World::new().await;
    world.does(
        "UPDATE users SET language = 'de', workspace_mode = 'byo' WHERE id = '1';
         INSERT INTO workspace_tokens (user_id, hash, created_at, own) VALUES ('1', 'token', '2026-12-01T00:00:00.000Z', 1)",
    );
    world.has_passkey("1");
    let (elsewhere, news) = (world.browser_of("anna"), world.hears_of_boards());
    let browser = world.proven().await;
    let done = browser.chooses(NEW).await;
    assert_eq!((done.status, &done.body["user"]["handle"], &done.body["address"]), (200, &json!("anna"), &json!("Anna@example.org")));
    assert_eq!((browser.who().await.as_deref(), elsewhere.who().await), (Some("anna"), None));
    assert_eq!(browser.cookies.lock().unwrap().keys().collect::<Vec<_>>(), ["__Host-board_session"]);
    assert!(signs_in(&world, NEW).await && !signs_in(&world, PASSWORD).await);
    assert_eq!(world.finds::<u32>("SELECT COUNT(*) FROM passkeys"), 0);
    assert_eq!(news(), ["1"]);
    assert_eq!(world.events(), ["signin.done anna code", "signin.done anna password", "signin.refused anna password, 1 times"]);
    let letters = world.letters().await;
    // In the language of the account, and not in that of the page.
    assert_eq!((&*letters[0].to, &*letters[0].subject, letters.len()), ("anna@example.org", "Dein Passwort für Tilee wurde geändert", 1));
    assert!(letters[0].text.contains("Seine Passkeys wurden dabei entfernt"));
    // What was proven was for this one password.
    assert_eq!(browser.chooses("another new password").await.code(), "no_challenge");
}

#[tokio::test]
async fn it_takes_the_right_code_first_and_a_password_that_is_long_enough() {
    let world = World::new().await;
    assert_eq!(world.browser().chooses(NEW).await.code(), "no_challenge");
    let browser = world.browser();
    browser.wants_code("anna@example.org").await;
    assert_eq!(browser.chooses(NEW).await.code(), "no_challenge");
    browser.types(&world.code_for("anna@example.org").await).await;
    for (password, status) in [("123456789", 400), (&*"x".repeat(1025), 400), (&*"x".repeat(1024), 200)] {
        let answered = browser.chooses(password).await;
        assert_eq!((answered.status, answered.code()), (status, if status == 400 { "invalid_password" } else { "" }));
    }
}

#[tokio::test]
async fn what_was_proven_ends_with_what_it_was_proven_for() {
    for change in [
        "UPDATE account_addresses SET address = 'anna@example.com'",
        "UPDATE account_addresses SET user_id = '2'",
        "UPDATE users SET suspended_at = '2026-12-24T08:00:00.000Z' WHERE id = '1'",
    ] {
        let world = World::new().await;
        let browser = world.proven().await;
        world.does(change);
        let refused = browser.chooses(NEW).await;
        assert_eq!((refused.status, refused.code()), (404, "no_challenge"), "{change}");
        assert_eq!((world.finds::<u32>("SELECT COUNT(*) FROM sessions WHERE user_id = '1'"), world.mails().await.len()), (1, 0));
    }
    let world = World::new().await;
    let browser = world.proven().await;
    world.later(Duration::from_secs(10 * 60));
    assert_eq!(browser.chooses(NEW).await.code(), "no_challenge");
}

#[tokio::test]
async fn of_two_at_once_one_password_is_set() {
    let world = World::new().await;
    let browser = world.proven().await;
    let (one, other) = tokio::join!(browser.chooses(NEW), browser.chooses("another new password"));
    let mut statuses = [one.status, other.status];
    statuses.sort_unstable();
    assert_eq!(statuses, [200, 404]);
    assert_eq!(signs_in(&world, NEW).await, one.status == 200);
    assert_eq!(world.mails().await.len(), 1);
}

#[tokio::test]
async fn a_link_gives_a_new_password_once() {
    let world = World::new().await;
    let news = world.hears_of_boards();
    let link = format!("/api/password-resets/{LINK}");
    let shown = async || world.browser().asks("GET", &link, json!(null)).await.body;
    let (nobodys, annas) = (json!({ "valid": false, "handle": null }), json!({ "valid": true, "handle": "anna" }));
    assert_eq!(shown().await, nobodys);
    world.links("1", "2026-12-24T08:00:00.000Z");
    assert_eq!((shown().await, world.browser().chooses_with_link(NEW).await.code()), (nobodys.clone(), "invalid_reset"));

    world.links("1", "2026-12-24T08:01:00.000Z");
    assert_eq!(shown().await, annas);
    let (browser, elsewhere) = (world.browser(), world.browser_of("anna"));
    assert_eq!(browser.chooses_with_link("123456789").await.code(), "invalid_password");
    let done = browser.chooses_with_link(NEW).await;
    assert_eq!((done.status, &done.body["user"]["handle"]), (200, &json!("anna")));
    assert_eq!((browser.who().await.as_deref(), elsewhere.who().await), (Some("anna"), None));
    assert!(signs_in(&world, NEW).await && !signs_in(&world, PASSWORD).await);
    // Of a password from the administrator the person hears when more than that ended.
    assert_eq!((news(), world.mails().await), (vec![], vec![]));
    let again = world.browser().chooses_with_link("another new password").await;
    assert_eq!((again.status, again.code(), shown().await), (404, "invalid_reset", nobodys));

    world.has_passkey("1");
    world.links("1", "2026-12-24T08:01:00.000Z");
    assert_eq!(world.browser().chooses_with_link(PASSWORD).await.status, 200);
    assert_eq!(world.mails().await, ["Anna@example.org: Your Tilee password was set anew"]);
}

#[tokio::test]
async fn a_link_does_not_get_into_a_suspended_account() {
    let world = World::new().await;
    world.links("1", "2026-12-24T08:01:00.000Z");
    world.does("UPDATE users SET suspended_at = '2026-12-24T08:00:00.000Z' WHERE id = '1'");
    let refused = world.browser().chooses_with_link(NEW).await;
    assert_eq!((refused.status, refused.code()), (403, "account_suspended"));
    // It is still good once the account is served again.
    world.does("UPDATE users SET suspended_at = NULL WHERE id = '1'");
    assert_eq!(world.browser().chooses_with_link(NEW).await.status, 200);
}

#[tokio::test]
async fn somebody_changes_their_password_and_is_signed_out_everywhere_else() {
    let world = World::new().await;
    for (id, person) in [("here", "1"), ("elsewhere", "1"), ("bertas", "2")] {
        world.does(&format!("INSERT INTO devices (id, user_id, endpoint, p256dh, auth, label, created_at) VALUES ('{id}', '{person}', '{id}', '', '', '', '')"));
    }
    world.has_passkey("1");
    world.links("1", "2030-01-01T00:00:00.000Z");
    let (anna, elsewhere, berta) = (world.browser_of("anna"), world.browser(), world.browser_of("berta"));
    assert_eq!(elsewhere.signs_in_as("anna", PASSWORD).await.status, 200);
    for (password, new, status, code) in [
        ("", NEW, 400, "password_required"),
        ("not hers at all", NEW, 401, "bad_credentials"),
        (PASSWORD, "short", 400, "invalid_password"),
        (PASSWORD, "", 400, "invalid_password"),
    ] {
        let refused = anna.changes(password, new).await;
        assert_eq!((refused.status, refused.code()), (status, code), "{password:?} {new:?}");
    }
    assert_eq!(world.browser().changes(PASSWORD, NEW).await.code(), "not_signed_in");
    assert!(elsewhere.who().await.is_some() && signs_in(&world, PASSWORD).await);

    // Somebody has a copy of her cookie. Hers would also be kept as long again with this answer, as it was not used for hours.
    let copied = world.browser();
    *copied.cookies.lock().unwrap() = anna.cookies.lock().unwrap().clone();
    assert_eq!(copied.who().await.as_deref(), Some("anna"));
    world.does(&format!("UPDATE sessions SET last_used_at = '2026-12-24T04:00:00.000Z', acting_as = NULL WHERE hash = '{}'", hash(&anna.secret())));
    assert_eq!(anna.changes(PASSWORD, NEW).await.status, 200);
    assert_eq!(copied.who().await, None, "only her own browser has the new one");
    assert_eq!((anna.who().await.as_deref(), elsewhere.who().await, berta.who().await.as_deref()), (Some("anna"), None, Some("berta")));
    assert!(signs_in(&world, NEW).await && !signs_in(&world, PASSWORD).await);
    assert_eq!(anna.chooses_with_link("another new password").await.code(), "invalid_reset");
    // The other ways in are theirs to remove, and another device is told nothing before its person is signed in there again.
    let devices = || world.finds::<String>("SELECT group_concat(id) FROM (SELECT id FROM devices ORDER BY id)");
    assert_eq!((world.finds::<u32>("SELECT COUNT(*) FROM passkeys"), devices()), (1, "bertas,here".to_owned()));
    let letters = world.letters().await;
    assert_eq!((&*letters[0].to, &*letters[0].subject, letters.len()), ("Anna@example.org", "Your Tilee password was changed", 1));
    assert!(letters[0].text.contains("in its settings") && letters[0].text.contains("Forgot your password?"));
    // Somebody else's device is none that stays.
    let other = json!({ "password": NEW, "new": PASSWORD, "device": "bertas" });
    assert_eq!((anna.asks("POST", "/api/me/password", other).await.status, devices()), (200, "bertas".to_owned()));
}

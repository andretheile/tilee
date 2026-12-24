//! A person's own e-mail address: a new one is theirs with the code that it was sent.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tilee_kit::live::Topic;

use crate::world::{Answered, Browser, NOW, PASSWORD, World};

const MINUTE: Duration = Duration::from_secs(60);

impl Browser {
    async fn wants_address(&self, address: &str) -> Answered {
        self.asks("POST", "/api/me/address", json!({ "address": address, "password": PASSWORD })).await
    }

    async fn proves(&self, code: &str) -> Answered {
        self.asks("POST", "/api/me/address/verify", json!({ "code": code })).await
    }

    async fn address(&self) -> Value {
        self.asks("GET", "/api/me", json!(null)).await.body["address"].clone()
    }
}

#[tokio::test]
async fn an_address_is_the_persons_with_the_password_and_its_code() {
    let world = World::new().await;
    let notices = Arc::new(Mutex::new(Vec::new()));
    let hears = Arc::clone(&notices);
    world.kit.live.watch(move |topic: &Topic, event| hears.lock().unwrap().push(format!("{topic:?} {event:?}")));
    let berta = world.browser_of("berta");
    let asked = berta.wants_address(" Berta@Example.org").await;
    let started = json!({ "address": "Berta@example.org", "expiresAt": NOW + MINUTE * 10, "resendAt": NOW + MINUTE / 2, "sendsLeft": 2 });
    assert_eq!((asked.status, asked.body), (202, started));
    let code = world.code_for("Berta@example.org").await;
    world.later(MINUTE / 2);
    assert_eq!(berta.asks("POST", "/api/me/address/resend", json!(null)).await.body, json!({ "resendAt": NOW + MINUTE, "sendsLeft": 1 }));
    assert_eq!(world.code_for("Berta@example.org").await, code);
    assert_eq!((berta.address().await, notices.lock().unwrap().len()), (json!(null), 0));

    // Another session has no code, and neither has a browser that is not signed in.
    let other = world.browser();
    assert_eq!(other.signs_in_as("berta", PASSWORD).await.status, 200);
    assert_eq!(other.proves(&code).await.code(), "no_challenge");
    assert_eq!(other.asks("POST", "/api/me/address/resend", json!(null)).await.code(), "no_challenge");
    assert_eq!(world.browser().proves(&code).await.status, 401);
    assert_eq!(berta.proves("nope").await.body["triesLeft"], 4);

    let proven = berta.proves(&code).await;
    assert_eq!((proven.status, proven.body), (200, json!({ "address": "Berta@example.org" })));
    assert_eq!(berta.address().await, "Berta@example.org");
    assert_eq!(world.browser().signs_in_as("berta@example.org", PASSWORD).await.status, 200);
    // The page that asks for an address does so no more, and the first one takes nobody else's place.
    let heard = std::mem::take(&mut *notices.lock().unwrap());
    assert!(heard.len() == 1 && heard[0].contains("Account(\"2\")") && heard[0].contains("notices"), "{heard:?}");
    assert_eq!(world.mails().await, Vec::<String>::new());
    assert_eq!(berta.proves(&code).await.code(), "no_challenge");
}

#[tokio::test]
async fn the_earlier_address_hears_that_there_is_another() {
    let world = World::new().await;
    let anna = world.browser_of("anna");
    // How it is written may change without anybody being told.
    assert_eq!(anna.wants_address("anna@example.org").await.code(), "same_address");
    anna.wants_address("anita@example.com").await;
    assert_eq!(anna.proves(&world.code_for("anita@example.com").await).await.status, 200);
    let letters = world.letters().await;
    assert_eq!((&*letters[0].to, &*letters[0].subject, letters.len()), ("Anna@example.org", "Your Tilee sign-in address was changed", 1));
    assert!(letters[0].text.contains("@anna was changed to a•••@example.com.") && !letters[0].text.contains("anita"));
    assert_eq!((world.browser().signs_in_as("anna@example.org", PASSWORD).await.status, world.browser().signs_in_as("anita@example.com", PASSWORD).await.status), (401, 200));
}

#[tokio::test]
async fn only_the_code_tells_that_an_address_is_another_accounts() {
    let world = World::new().await;
    let berta = world.browser_of("berta");
    let (taken, free) = (berta.wants_address("anna@example.org").await, world.browser_of("carl"));
    assert_eq!((taken.status, &taken.body["address"]), (202, &json!("anna@example.org")));
    assert_eq!(free.wants_address("free@example.org").await.code(), "confirmation_required");
    let code = world.code_for("anna@example.org").await;
    let refused = berta.proves(&code).await;
    assert_eq!((refused.status, refused.code()), (409, "address_taken"));
    assert_eq!((berta.proves(&code).await.code(), berta.address().await), ("no_challenge", json!(null)));
}

#[tokio::test]
async fn what_is_wrong_with_it_is_said_before_a_mail_goes_out() {
    let world = World::new().await;
    let berta = world.browser_of("berta");
    let asks = |body: Value| berta.asks("POST", "/api/me/address", body);
    assert_eq!(world.browser().wants_address("new@example.org").await.code(), "not_signed_in");
    assert_eq!(berta.wants_address("not an address").await.code(), "invalid_address");
    assert_eq!(asks(json!({ "address": "new@example.org", "password": PASSWORD, "language": "fr" })).await.code(), "invalid_language");
    assert_eq!(asks(json!({ "address": "new@example.org" })).await.code(), "password_required");
    assert_eq!(asks(json!({ "address": "new@example.org", "password": "not the password" })).await.code(), "bad_credentials");
    assert_eq!(world.mails().await, Vec::<String>::new());

    // The limits are those of every code, and ten a day for the person, whoever has the addresses.
    for at in 0..10 {
        assert_eq!(world.browser_of("berta").from(1 + at).wants_address(&format!("berta{at}@example.org")).await.status, 202);
    }
    let refused = berta.from(20).wants_address("berta10@example.org").await;
    assert_eq!((refused.status, refused.code(), &refused.body["limit"]), (429, "too_many_codes", &json!("account")));
}

#[tokio::test]
async fn the_code_is_in_the_language_of_the_page_or_else_of_the_account() {
    let world = World::new().await;
    world.does("UPDATE users SET language = 'de' WHERE handle = 'berta'");
    let berta = world.browser_of("berta");
    berta.wants_address("berta@example.org").await;
    assert!(world.letters().await[0].subject.ends_with(" ist dein Code für Tilee"));
    berta.asks("POST", "/api/me/address", json!({ "address": "berta@example.org", "password": PASSWORD, "language": "en" })).await;
    assert!(world.letters().await[0].subject.ends_with(" is your Tilee code"));
}

#[tokio::test]
async fn while_a_session_acts_for_a_page_account_the_address_is_the_persons() {
    let world = World::new().await;
    world.does("UPDATE sessions SET acting_as = '3' WHERE user_id = '1'");
    let anna = world.browser_of("anna");
    assert_eq!(anna.who().await.as_deref(), Some("choir"));
    anna.wants_address("anita@example.org").await;
    assert_eq!(anna.proves(&world.code_for("anita@example.org").await).await.status, 200);
    assert_eq!(world.finds::<String>("SELECT group_concat(user_id || ' ' || display) FROM account_addresses"), "1 anita@example.org");
}

#[tokio::test]
async fn a_session_that_ended_meanwhile_proves_nothing() {
    let world = World::new().await;
    let berta = world.browser_of("berta");
    berta.wants_address("berta@example.org").await;
    let code = world.code_for("berta@example.org").await;
    world.does("DELETE FROM sessions WHERE user_id = '2'");
    assert_eq!(berta.proves(&code).await.status, 401);
    assert_eq!(world.finds::<u32>("SELECT COUNT(*) FROM account_addresses WHERE user_id = '2'"), 0);
}

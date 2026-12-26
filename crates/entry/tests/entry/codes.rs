//! The code that proves whose an e-mail address is: who gets one, what it is good for, and what nobody learns from it.

use std::time::Duration;

use axum::http::{Request, header};
use serde_json::{Value, json};
use tilee_kit::clients::PastProxies;

use crate::device::ORIGIN;
use crate::world::{Answered, Browser, NOW, World};

const MINUTE: Duration = Duration::from_secs(60);
const SECOND: Duration = Duration::from_secs(1);
const HALF_A_MINUTE: Duration = Duration::from_secs(30);
const COOKIE: &str = "__Host-board_code";
const CURRENT: &str = "/api/codes/current";
/// No code is this, as each has eight digits.
const WRONG: &str = "1234567";

impl Browser {
    /// Asks for a code to set a new password.
    pub async fn wants_code(&self, address: &str) -> Answered {
        self.asks("POST", "/api/codes", json!({ "purpose": "reset", "address": address })).await
    }

    pub async fn types(&self, code: &str) -> Answered {
        self.asks("POST", "/api/codes/current/verify", json!({ "code": code })).await
    }

    async fn wants_it_again(&self) -> Answered {
        self.asks("POST", "/api/codes/current/resend", json!(null)).await
    }

    async fn current(&self) -> Answered {
        self.asks("GET", CURRENT, json!(null)).await
    }

    fn cookie(&self) -> Option<String> {
        self.cookies.lock().unwrap().get(COOKIE).cloned()
    }
}

/// When it is so long after the beginning of the test.
fn after(how_long: Duration) -> Value {
    json!(NOW + how_long)
}

#[tokio::test]
async fn a_code_proves_an_address_once_and_for_ten_minutes() {
    let world = World::new().await;
    let browser = world.browser();
    let asked = browser.wants_code("  ANNA@Example.org  ").await;
    let started = json!({ "purpose": "reset", "address": "ANNA@example.org", "expiresAt": after(MINUTE * 10), "resendAt": after(HALF_A_MINUTE), "sendsLeft": 2 });
    assert_eq!((asked.status, asked.body), (202, started));
    let cookie = asked.headers[header::SET_COOKIE].to_str().unwrap().replace(&browser.cookie().unwrap(), "secret");
    assert_eq!(cookie, format!("{COOKIE}=secret; Max-Age=3600; Path=/; HttpOnly; Secure; SameSite=Strict"));
    let sent = json!({
        "purpose": "reset", "address": "ANNA@example.org", "state": "sent", "expiresAt": after(MINUTE * 10), "resendAt": after(HALF_A_MINUTE), "sendsLeft": 2, "handle": null
    });
    assert_eq!(browser.current().await.body, sent);

    let code = world.code_for("ANNA@example.org").await;
    world.later(HALF_A_MINUTE);
    let again = browser.wants_it_again().await;
    assert_eq!((again.status, again.body), (202, json!({ "resendAt": after(MINUTE), "sendsLeft": 1 })));
    assert_eq!(world.code_for("ANNA@example.org").await, code);

    let proven = browser.types(&format!(" {} {}-{} ", &code[..4], &code[4..6], &code[6..])).await;
    assert_eq!((proven.status, &proven.body), (200, &json!({ "purpose": "reset", "address": "ANNA@example.org", "handle": "anna" })));
    assert!(proven.headers[header::SET_COOKIE].to_str().unwrap().contains("; Max-Age=600; "));
    for refused in [browser.types(&code).await, browser.wants_it_again().await] {
        assert_eq!((refused.status, refused.code()), (409, "already_verified"));
    }
    world.later(MINUTE * 10 - SECOND);
    let shown = browser.current().await.body;
    assert_eq!((&shown["state"], &shown["handle"], &shown["resendAt"]), (&json!("verified"), &json!("anna"), &json!(null)));
    world.later(SECOND);
    let ended = browser.current().await;
    assert_eq!((ended.status, ended.code(), browser.cookie()), (404, "no_challenge", None));
}

#[tokio::test]
async fn the_mail_is_in_the_language_of_the_page() {
    let world = World::new().await;
    let asks = |language: Value| {
        let body = json!({ "purpose": "reset", "address": "anna@example.org", "language": language });
        let browser = world.browser();
        async move { browser.asks("POST", "/api/codes", body).await }
    };
    assert_eq!(asks(json!("de")).await.status, 202);
    assert!(world.letters().await[0].subject.ends_with(" ist dein Code für Tilee"));
    for unknown in [json!("fr"), json!(1)] {
        assert_eq!(asks(unknown).await.code(), "invalid_language");
    }
}

#[tokio::test]
async fn what_is_not_well_formed_is_refused() {
    let world = World::new().await;
    let long = [format!("{}@example.org", "a".repeat(65)), format!("x@{}.org", "a".repeat(250))];
    let addresses = ["", "no-at-sign", "a@b@example.org", "with space@example.org", "x@localhost", "x@1.2.3.4", &*long[0], &*long[1]].map(Value::from);
    let addresses = addresses.into_iter().chain([json!(42), json!(null)]);
    let bodies = addresses.map(|address| (json!({ "purpose": "reset", "address": address }), "invalid_address"));
    let purposes = ["login", "address"].map(|purpose| (json!({ "purpose": purpose, "address": "x@example.org" }), "invalid_purpose"));
    for (body, code) in bodies.chain(purposes) {
        let refused = world.browser().asks("POST", "/api/codes", body.clone()).await;
        assert_eq!((refused.status, refused.code()), (400, code), "{body}");
    }
    let browser = world.browser();
    browser.wants_code("nobody@example.org").await;
    for code in [json!(12345678), json!(null), json!("1".repeat(65))] {
        let refused = browser.asks("POST", "/api/codes/current/verify", json!({ "code": code })).await;
        assert_eq!((refused.status, refused.code()), (400, "invalid_body"), "{code}");
    }
    // None of these was a try.
    assert_eq!(browser.types("abc").await.body["triesLeft"], 4);
}

/// Whatever somebody sees who asks for a code for this address and has no way to read its mail, and what the server says
/// of it in its log.
async fn seen(world: &World, address: &str) -> Vec<String> {
    let browser = world.browser();
    let mut seen = Vec::new();
    let sees = |answered: Answered| {
        let headers = format!("{:?}", answered.headers).replace(&browser.cookie().unwrap(), "secret");
        format!("{} {} {headers}", answered.status, answered.body).replace(address, "address")
    };
    seen.push(sees(browser.wants_code(address).await));
    seen.push(sees(browser.current().await));
    seen.push(sees(browser.types(WRONG).await));
    seen.push(sees(browser.wants_it_again().await));
    world.later(HALF_A_MINUTE);
    seen.push(sees(browser.wants_it_again().await));
    for _ in 0..5 {
        seen.push(sees(browser.types(WRONG).await));
    }
    seen.push(sees(browser.current().await));
    // What waits longer than the code is good for is not sent any more.
    world.kit.work.settled().await;
    world.later(MINUTE * 60 - HALF_A_MINUTE);
    seen.extend(world.log().into_iter().map(|line| match line.split_once("ref=") {
        Some((event, rest)) => format!("{event}{}", &rest[8..]),
        None => line,
    }));
    seen
}

#[tokio::test]
async fn nobody_learns_whether_an_address_has_an_account() {
    let world = World::new().await;
    // All of them are as long, as the length of an answer has a header.
    world.has_address("2", "bert@example.org");
    world.does("UPDATE users SET suspended_at = '2026-12-02T00:00:00.000Z' WHERE handle = 'berta'");
    // The clock goes on by an hour with each, and the answers have times.
    let without_times = |seen: Vec<String>| {
        let line = |line: String| line.split('"').filter(|part| !part.starts_with("2026-12-24T")).collect::<Vec<_>>().join("\"");
        seen.into_iter().map(line).collect::<Vec<_>>()
    };
    let known = without_times(seen(&world, "anna@example.org").await);
    let subjects: Vec<_> = world.mails().await.into_iter().map(|mail| mail.replace(|c: char| c.is_ascii_digit(), "0")).collect();
    assert_eq!(subjects, ["anna@example.org: 0000 0000 is your Tilee code"; 2]);
    assert_eq!(
        known[known.len() - 8..],
        [
            "codes.started purpose=reset ",
            "codes.wrong purpose=reset  left=4",
            "codes.resent purpose=reset ",
            "codes.wrong purpose=reset  left=3",
            "codes.wrong purpose=reset  left=2",
            "codes.wrong purpose=reset  left=1",
            "codes.wrong purpose=reset  left=0",
            "codes.expired purpose=reset  by=tries"
        ]
    );
    for address in ["olga@example.org", "bert@example.org"] {
        assert_eq!(without_times(seen(&world, address).await), known, "{address}");
        assert_eq!(world.mails().await, Vec::<String>::new(), "{address}");
    }
}

#[tokio::test]
async fn the_fifth_wrong_try_ends_a_code_and_so_do_ten_minutes() {
    let world = World::new().await;
    let browser = world.browser();
    browser.wants_code("anna@example.org").await;
    let code = world.code_for("anna@example.org").await;
    for left in [4, 3, 2, 1, 0] {
        let wrong = browser.types(WRONG).await;
        assert_eq!((wrong.status, wrong.code(), &wrong.body["triesLeft"]), (400, "wrong_code", &json!(left)));
    }
    let late = world.browser().from(2);
    late.wants_code("anna@example.org").await;
    let other = world.code_for("anna@example.org").await;
    world.later(MINUTE * 10);
    for (browser, code, reason) in [(&browser, &code, "tries"), (&late, &other, "time")] {
        let ended = browser.types(code).await;
        assert_eq!((ended.status, ended.code(), &ended.body["reason"]), (410, "code_expired", &json!(reason)));
        let ended = browser.wants_it_again().await;
        assert_eq!((ended.status, ended.code()), (410, "code_expired"));
        // The page still finds what it had asked for, until an hour is over.
        assert_eq!(browser.current().await.body["state"], "sent");
    }
    world.later(MINUTE * 50);
    assert_eq!(late.current().await.code(), "no_challenge");
}

#[tokio::test]
async fn a_code_counts_in_the_browser_that_asked_last() {
    let world = World::new().await;
    let (asked, other) = (world.browser(), world.browser().from(2));
    asked.wants_code("anna@example.org").await;
    let code = world.code_for("anna@example.org").await;
    assert_eq!(other.types(&code).await.code(), "no_challenge");
    other.wants_code("nobody@example.org").await;
    assert_eq!(other.types(&code).await.code(), "wrong_code");

    let earlier = world.browser();
    *earlier.cookies.lock().unwrap() = asked.cookies.lock().unwrap().clone();
    asked.wants_code("anna@example.org").await;
    assert_eq!(asked.types(&code).await.code(), "wrong_code");
    assert_eq!((earlier.types(&code).await.code(), earlier.cookie()), ("no_challenge", None));

    let code = world.code_for("anna@example.org").await;
    // What was asked for ends with the server, and when the page gives it up.
    let again = world.again(&[]).await.browser();
    *again.cookies.lock().unwrap() = asked.cookies.lock().unwrap().clone();
    assert_eq!(again.types(&code).await.code(), "no_challenge");
    for browser in [&asked, &world.browser()] {
        let given_up = browser.asks("DELETE", CURRENT, json!(null)).await;
        assert_eq!((given_up.status, given_up.body, browser.cookie()), (200, json!({ "ok": true }), None));
        assert!(given_up.headers[header::SET_COOKIE].to_str().unwrap().starts_with(&format!("{COOKIE}=; Max-Age=0; ")));
    }
    assert_eq!(asked.types(&code).await.code(), "no_challenge");
}

#[tokio::test]
async fn a_code_is_sent_three_times() {
    let world = World::new().await;
    let browser = world.browser();
    browser.wants_code("anna@example.org").await;
    for (passes, wait) in [(Duration::ZERO, 30), (Duration::from_millis(28_500), 2), (SECOND, 1)] {
        world.later(passes);
        let soon = browser.wants_it_again().await;
        assert_eq!((soon.status, soon.code(), soon.wait()), (429, "too_soon", wait));
    }
    world.later(SECOND);
    assert_eq!(browser.wants_it_again().await.body["sendsLeft"], 1);
    world.later(HALF_A_MINUTE);
    assert_eq!(browser.wants_it_again().await.body, json!({ "resendAt": null, "sendsLeft": 0 }));
    world.later(HALF_A_MINUTE);
    let fourth = browser.wants_it_again().await;
    assert_eq!((fourth.status, fourth.code(), &fourth.body["limit"]), (429, "too_many_codes", &json!("sends")));
    assert_eq!(world.mails().await.len(), 3);
}

#[tokio::test]
async fn an_address_is_sent_five_an_hour_and_ten_a_day() {
    let world = World::new().await;
    // Each mail has a client of its own. The last mails of an hour are asked for once more by whoever has a code.
    let mut client = 0;
    let mut wants = |address: String| {
        client += 1;
        let browser = world.browser().from(client);
        async move { (browser.wants_code(&address).await, browser) }
    };
    for local in ["anna", "nobody"] {
        for of_hour in 0..2 {
            for at in 0..4 {
                assert_eq!(wants(format!("{local}+{at}@example.org")).await.0.status, 202);
            }
            let (_, browser) = wants(format!("{local}@example.org")).await;
            world.later(HALF_A_MINUTE);
            for refused in [browser.wants_it_again().await, wants(format!("{local}@EXAMPLE.org")).await.0] {
                assert_eq!((refused.status, refused.code(), &refused.body["limit"]), (429, "too_many_codes", &json!("address")), "{local} {of_hour}");
            }
            world.later(MINUTE * 60);
        }
        assert_eq!(wants(format!("{local}@example.org")).await.0.code(), "too_many_codes");
        world.later(MINUTE * 60 * 23);
        assert_eq!(wants(format!("{local}@example.org")).await.0.status, 202);
        world.later(MINUTE * 60 * 24);
    }
}

#[tokio::test]
async fn a_client_asks_ten_times_an_hour_and_types_thirty_codes_in_a_quarter() {
    let world = World::new().await;
    let browser = world.browser();
    for at in 0..6 {
        assert_eq!(browser.wants_code(&format!("nobody{at}@example.org")).await.status, 202);
        for _ in 0..5 {
            assert_eq!(browser.types(WRONG).await.code(), "wrong_code");
        }
        // One of no use any more is not counted, so that nobody is kept from theirs with it.
        assert_eq!(browser.types(WRONG).await.code(), "code_expired");
    }
    assert_eq!(browser.wants_code("nobody6@example.org").await.status, 202);
    let refused = browser.types(WRONG).await;
    assert_eq!((refused.status, refused.code(), refused.wait()), (429, "too_many_attempts", 15 * 60));
    world.later(MINUTE * 15);
    browser.wants_code("nobody7@example.org").await;
    assert_eq!(browser.types(WRONG).await.code(), "wrong_code");

    for at in 8..10 {
        assert_eq!(browser.wants_code(&format!("nobody{at}@example.org")).await.status, 202);
    }
    let refused = browser.wants_code("nobody10@example.org").await;
    assert_eq!((refused.status, refused.code(), refused.wait()), (429, "too_many_attempts", 45 * 60));
    assert_eq!(world.browser().from(2).wants_code("nobody10@example.org").await.status, 202);
}

#[tokio::test]
async fn that_the_hour_is_full_has_nothing_to_do_with_the_address() {
    // A quarter of them are for new passwords.
    let world = World::with(&[("MAIL_PER_HOUR", "8")]).await;
    for address in ["nobody@example.org", "anna@example.org"] {
        assert_eq!(world.browser().wants_code(address).await.status, 202);
    }
    for address in ["nobody@example.org", "anna@example.org"] {
        let browser = world.browser();
        let refused = browser.wants_code(address).await;
        assert_eq!((refused.status, refused.code(), browser.cookie()), (429, "too_many_mails", None));
        assert_eq!((&refused.body["minutes"], refused.wait()), (&json!(60), 60 * 60));
    }
}

#[tokio::test]
async fn without_mail_there_are_no_codes() {
    let world = World::with(&[("MAIL_FROM", ""), ("SMTP_HOST", ""), ("SMTP_PORT", ""), ("SMTP_USER", ""), ("SMTP_PASSWORD_FILE", ""), ("ADMIN_MAIL", "")]).await;
    let (browser, anna) = (world.browser(), world.browser_of("anna"));
    for refused in [browser.wants_code("anna@example.org").await, anna.asks("POST", "/api/me/address", json!({ "address": "new@example.org" })).await] {
        assert_eq!((refused.status, refused.code()), (409, "codes_off"));
    }
    for answered in [browser.current().await, browser.types(WRONG).await, browser.wants_it_again().await] {
        assert_eq!((answered.status, answered.code()), (404, "no_challenge"));
    }
}

#[tokio::test]
async fn it_takes_a_page_of_the_server_beyond_its_proxies() {
    let world = World::new().await;
    let browser = world.browser_of("anna");
    let changing = [("POST", "/api/codes"), ("DELETE", CURRENT), ("POST", "/api/codes/current/verify"), ("POST", "/api/password-reset"), ("POST", "/api/me/address")];
    for (method, path) in changing {
        let request = || Request::builder().method(method).uri(path);
        let refused = browser.sends(request(), json!({})).await;
        assert_eq!((refused.status, refused.code()), (403, "forbidden_origin"), "{path}");
        let refused = world.browser().sends(request(), json!({})).await;
        assert!([401, 403].contains(&refused.status), "{path}");
    }
    // A workspace reaches the server directly.
    for (method, path) in changing.into_iter().chain([("GET", CURRENT)]) {
        let request = Request::builder().method(method).uri(path).header(header::ORIGIN, ORIGIN).extension(PastProxies);
        let refused = browser.sends(request, json!(null)).await;
        assert_eq!((refused.status, refused.code()), (403, "not_from_workspace"), "{path}");
    }
}

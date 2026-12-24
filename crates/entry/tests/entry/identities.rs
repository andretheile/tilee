//! Signing in through an identity provider, adding one to an account, and showing with it that one is still oneself.

use std::ops::Deref;
use std::time::Duration;

use axum::http::{Request, header};
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_kit::clients::PastProxies;
use tilee_stand_ins::{ProviderStandIn, Reply};

use crate::device::ORIGIN;
use crate::world::{Answered, Browser, PASSWORD, World};

const OWN: &str = "/api/me/identities";
const MINUTE: Duration = Duration::from_secs(60);

/// A server that offers two providers: `example`, whose word on an e-mail address it takes, and `other`, whose word it
/// does not take.
pub struct Offering {
    pub world: World,
    pub example: ProviderStandIn,
    pub other: ProviderStandIn,
    /// The one with their file.
    folder: TempDir,
}

impl Deref for Offering {
    type Target = World;

    fn deref(&self) -> &World {
        &self.world
    }
}

impl Offering {
    pub async fn new() -> Self {
        Self::with(&[]).await
    }

    pub async fn with(settings: &[(&str, &str)]) -> Self {
        let (example, other, folder) = (ProviderStandIn::start().await, ProviderStandIn::start().await, tempfile::tempdir().unwrap());
        let mut untrusted = other.configured("other", "Other ID");
        untrusted["mailProven"] = json!(false);
        std::fs::write(folder.path().join("both"), json!({ "providers": [example.configured("example", "Example ID"), untrusted] }).to_string()).unwrap();
        std::fs::write(folder.path().join("one"), json!({ "providers": [untrusted] }).to_string()).unwrap();
        let world = World::with(&[settings, &[("OIDC_FILE", folder.path().join("both").to_str().unwrap())]].concat()).await;
        for provider in [&example, &other] {
            let clock = world.kit.clock.clone();
            provider.goes_by(move || clock.now().0 / 1000);
        }
        Self { world, example, other, folder }
    }

    /// The server as it starts again: with both, with the other one alone, or with none.
    async fn again_with(&self, which: &str) -> World {
        let file = self.folder.path().join(which);
        self.world.again(&[("OIDC_FILE", if which == "none" { "" } else { file.to_str().unwrap() })]).await
    }

    /// An account that somebody has at `example` signs this one in here.
    pub fn knows(&self, account: &str, subject: &str) {
        let insert = "INSERT INTO account_identities (id, user_id, provider, issuer, subject, created_at) VALUES ('oi_' || ?1, ?1, 'example', ?2, ?3, '2026-12-01T00:00:00.000Z')";
        self.world.db.execute(insert, [account, &self.example.issuer, subject]).unwrap();
    }

    /// Signs in at `example` in this browser. That is where it is then.
    pub async fn arrives(&self, browser: &Browser, subject: &str) -> String {
        let page = browser.starts("example").await.goes_to();
        browser.comes_back(&self.example.sign_in(&page, subject)).await
    }

    /// Whoever signs in at `example` as this one has this account.
    async fn becomes(&self, subject: &str) -> Option<String> {
        let browser = self.world.browser();
        self.arrives(&browser, subject).await;
        browser.who().await
    }

    /// Shows at `example` that it is this one, for something at this place.
    async fn confirms_as(&self, browser: &Browser, subject: &str, place: &str) -> String {
        let page = browser.starts_to_confirm("example", place).await.goes_to();
        browser.comes_back(&self.example.sign_in(&page, subject)).await
    }
}

impl Browser {
    pub async fn starts(&self, provider: &str) -> Answered {
        self.asks("POST", &format!("/api/signin/oidc/{provider}"), json!({ "purpose": "signin" })).await
    }

    async fn starts_to_add(&self, provider: &str, password: Value) -> Answered {
        self.asks("POST", &format!("{OWN}/{provider}"), json!({ "password": password })).await
    }

    async fn starts_to_confirm(&self, provider: &str, place: &str) -> Answered {
        self.asks("POST", &format!("/api/me/confirm/{provider}"), json!({ "return": place })).await
    }

    /// Where the server sends somebody who comes back from a provider.
    pub async fn comes_back(&self, to: &str) -> String {
        // A page of somebody else sent them, and so there is no Origin.
        let answer = self.sends(Request::get(to), json!(null)).await;
        assert_eq!(
            (answer.status, &answer.headers[header::REFERRER_POLICY], &answer.headers[header::CACHE_CONTROL]),
            (302, &"no-referrer".parse().unwrap(), &"no-store".parse().unwrap())
        );
        assert!(!self.has("board_oidc"));
        answer.headers[header::LOCATION].to_str().unwrap().to_owned()
    }

    pub fn has(&self, cookie: &str) -> bool {
        self.cookies.lock().unwrap().contains_key(&format!("__Host-{cookie}"))
    }

    /// Has the cookie that another browser has.
    pub fn takes(&self, cookie: &str, other: &Self) {
        let name = format!("__Host-{cookie}");
        let value = other.cookies.lock().unwrap()[&name].clone();
        self.cookies.lock().unwrap().insert(name, value);
    }

    /// The person's ways in through providers.
    async fn identities(&self) -> Vec<Value> {
        self.asks("GET", OWN, json!(null)).await.body["identities"].as_array().unwrap().clone()
    }

    async fn removes(&self, identity: &Value) -> Answered {
        self.asks("DELETE", &format!("{OWN}/{}", identity["id"].as_str().unwrap()), json!(null)).await
    }

    /// Asks for something that has to be confirmed.
    async fn moves_to(&self, address: &str, password: Value) -> Answered {
        self.asks("POST", "/api/me/address", json!({ "address": address, "password": password })).await
    }
}

impl Answered {
    /// The provider's page that somebody is sent to.
    pub fn goes_to(&self) -> String {
        assert_eq!(self.status, 200, "{self:?}");
        self.body["url"].as_str().unwrap().to_owned()
    }
}

#[tokio::test]
async fn a_person_adds_a_provider_and_signs_in_with_it() {
    let server = Offering::new().await;
    let anna = server.browser_of("anna");
    assert_eq!(anna.identities().await, Vec::<Value>::new());
    let page = anna.starts_to_add("example", json!(PASSWORD)).await.goes_to();
    assert_eq!(anna.comes_back(&server.example.sign_in(&page, "subject-of-anna")).await, "/settings/sign-ins");
    let own = anna.identities().await;
    let id = own[0]["id"].as_str().unwrap();
    assert!(id.starts_with("oi_") && id.len() == 19, "{id}");
    let mut identity = json!({ "id": id, "provider": "example", "name": "Example ID", "createdAt": "2026-12-24T08:00:00.123Z", "lastUsedAt": null, "available": true });
    assert_eq!(own, std::slice::from_ref(&identity));
    let stored = server.finds::<String>("SELECT concat_ws(' ', id, user_id, provider, issuer, subject, created_at, last_used_at) FROM account_identities");
    assert_eq!(stored, format!("{id} 1 example {} subject-of-anna 2026-12-24T08:00:00.123Z", server.example.issuer));
    let letters = server.letters().await;
    assert_eq!((letters.len(), &*letters[0].to, &*letters[0].subject), (1, "Anna@example.org", "Sign-in with Example ID was added to your Tilee board"));

    let (browser, later) = (server.browser(), MINUTE);
    server.later(later);
    assert_eq!(server.arrives(&browser, "subject-of-anna").await, "/");
    assert_eq!(browser.who().await.as_deref(), Some("anna"));
    assert_eq!(server.events(), ["signin.done anna provider"]);
    identity["lastUsedAt"] = json!("2026-12-24T08:01:00.123Z");
    assert_eq!(anna.identities().await, [identity]);
    // The password still does.
    assert_eq!(server.browser().signs_in_as("anna", PASSWORD).await.status, 200);
}

#[tokio::test]
async fn it_is_added_by_whoever_has_the_password_and_once_for_each_provider() {
    let server = Offering::new().await;
    let anna = server.browser_of("anna");
    assert_eq!(anna.starts_to_add("example", json!(null)).await.code(), "password_required");
    assert_eq!(anna.starts_to_add("example", json!("not the password")).await.code(), "bad_credentials");
    assert_eq!(anna.starts_to_add("nobody", json!(PASSWORD)).await.code(), "unknown_provider");
    assert!(!anna.has("board_oidc"));
    server.knows("1", "subject-of-anna");
    let second = anna.starts_to_add("example", json!("not even looked at")).await;
    assert_eq!((second.status, second.code()), (409, "identity_exists"));
    // The same one again, which a second window began before.
    server.does("DELETE FROM account_identities");
    let windows = [anna.starts_to_add("example", json!(PASSWORD)).await, anna.starts_to_add("example", json!(PASSWORD)).await].map(|started| started.goes_to());
    server.knows("1", "subject-of-anna");
    assert_eq!(anna.comes_back(&server.example.sign_in(&windows[1], "subject-of-anna")).await, "/settings/sign-ins");
    let page = {
        server.does("DELETE FROM account_identities");
        anna.starts_to_add("example", json!(PASSWORD)).await.goes_to()
    };
    server.knows("1", "subject-of-anna");
    assert_eq!(anna.comes_back(&server.example.sign_in(&page, "another-of-anna")).await, "/?signin=oidc_exists");
    assert_eq!((anna.identities().await.len(), server.mails().await.len()), (1, 0));
}

#[tokio::test]
async fn one_that_another_account_has_is_not_added() {
    let server = Offering::new().await;
    server.knows("2", "shared");
    let anna = server.browser_of("anna");
    let page = anna.starts_to_add("example", json!(PASSWORD)).await.goes_to();
    assert_eq!(anna.comes_back(&server.example.sign_in(&page, "shared")).await, "/?signin=oidc_taken");
    assert_eq!(anna.identities().await, Vec::<Value>::new());
    assert_eq!(server.becomes("shared").await.as_deref(), Some("berta"));
}

#[tokio::test]
async fn it_is_added_in_the_session_that_asked_for_it() {
    let server = Offering::new().await;
    let anna = server.browser_of("anna");
    let begin = async || server.example.sign_in(&anna.starts_to_add("example", json!(PASSWORD)).await.goes_to(), "subject-of-anna");
    // Somebody else is signed in there by then, or nobody.
    let back = begin().await;
    anna.takes("board_session", &server.browser_of("berta"));
    assert_eq!(anna.comes_back(&back).await, "/?signin=oidc_failed");
    anna.takes("board_session", &server.browser_of("anna"));
    let back = begin().await;
    anna.cookies.lock().unwrap().remove("__Host-board_session");
    assert_eq!(anna.comes_back(&back).await, "/?signin=oidc_failed");
    // The session has ended, whatever the browser still has.
    anna.takes("board_session", &server.browser_of("anna"));
    let back = begin().await;
    assert_eq!(anna.asks("DELETE", "/api/session", json!(null)).await.status, 200);
    anna.takes("board_session", &server.browser_of("anna"));
    assert_eq!(anna.comes_back(&back).await, "/?signin=oidc_failed");
    assert_eq!(server.finds::<i64>("SELECT count(*) FROM account_identities"), 0);
}

#[tokio::test]
async fn whoever_comes_back_is_who_went_there() {
    let server = Offering::new().await;
    server.knows("1", "subject-of-anna");
    let sign_in = async |browser: &Browser| server.example.sign_in(&browser.starts("example").await.goes_to(), "subject-of-anna");
    // In another browser.
    let (one, other) = (server.browser(), server.browser());
    let back = sign_in(&one).await;
    assert_eq!(other.comes_back(&back).await, "/?signin=oidc_expired");
    // Too late.
    server.later(MINUTE * 10);
    assert_eq!(one.comes_back(&back).await, "/?signin=oidc_expired");
    // With something else than what the server gave them.
    let back = sign_in(&one).await;
    one.cookies.lock().unwrap().get_mut("__Host-board_oidc").unwrap().push('A');
    assert_eq!(one.comes_back(&back).await, "/?signin=oidc_failed");
    // To the way back of another provider, or with an answer to something else.
    let back = sign_in(&one).await;
    assert_eq!(one.comes_back(&back.replace("/example/", "/other/")).await, "/?signin=oidc_failed");
    let back = sign_in(&one).await;
    assert_eq!(one.comes_back(&back.replace("state=", "state=x")).await, "/?signin=oidc_failed");
    assert_eq!(server.example.asked(ProviderStandIn::TOKEN) + server.other.asked(ProviderStandIn::TOKEN), 0);
    // A copy of all of it, once it was used.
    let back = sign_in(&one).await;
    other.takes("board_oidc", &one);
    let copy = server.browser();
    copy.takes("board_oidc", &one);
    assert_eq!((one.comes_back(&back).await, one.who().await.as_deref()), ("/".to_owned(), Some("anna")));
    assert_eq!(other.comes_back(&back).await, "/?signin=oidc_failed");
    assert_eq!(copy.comes_back(&back.replace("code=", "code=another-")).await, "/?signin=oidc_failed");
    assert_eq!((other.who().await, copy.who().await, server.example.asked(ProviderStandIn::TOKEN)), (None, None, 1));
}

#[tokio::test]
async fn nothing_that_somebody_sends_along_says_where_they_go() {
    let server = Offering::new().await;
    server.knows("1", "subject-of-anna");
    let along = "&return_to=https://elsewhere.example&redirect_uri=https://elsewhere.example&error_description=https://elsewhere.example";
    let browser = server.browser();
    for (subject, to) in [(Some("subject-of-anna"), "/"), (Some("somebody"), "/?signin=oidc_unknown"), (None, "/?signin=oidc_cancelled")] {
        let page = browser.starts("example").await.goes_to();
        let back = subject.map_or_else(|| server.example.refuse(&page), |subject| server.example.sign_in(&page, subject));
        assert_eq!(browser.comes_back(&format!("{back}{along}")).await, to);
    }
    for (brought, to) in [("error=server_error", "failed"), ("code=", "failed"), ("", "failed")] {
        let page = browser.starts("example").await.goes_to();
        let back = server.example.refuse(&page);
        assert_eq!(browser.comes_back(&format!("{}&{brought}{along}", back.split_once("&error=").unwrap().0)).await, format!("/?signin=oidc_{to}"));
    }
    assert_eq!(browser.comes_back(&format!("/api/signin/oidc/example/callback?code=x&state=y{along}")).await, "/?signin=oidc_expired");
}

#[tokio::test]
async fn an_account_that_is_not_in_use_is_not_signed_in() {
    let server = Offering::new().await;
    server.knows("1", "subject-of-anna");
    assert_eq!(server.arrives(&server.browser(), "somebody").await, "/?signin=oidc_unknown");
    server.does("UPDATE users SET suspended_at = '2026-12-24T07:00:00.000Z' WHERE id = '1'");
    assert_eq!(server.arrives(&server.browser(), "subject-of-anna").await, "/?signin=oidc_suspended");
    server.does("UPDATE users SET suspended_at = NULL WHERE id = '1'");
    assert_eq!(server.becomes("subject-of-anna").await.as_deref(), Some("anna"));
    server.does(
        "INSERT INTO account_deletions (user_id, handle, kind, workspace, by_whom, started_at, step, step_at)
         SELECT id, handle, kind, workspace_mode, 'person', created_at, 'started', created_at FROM users WHERE handle = 'anna'",
    );
    assert_eq!(server.arrives(&server.browser(), "subject-of-anna").await, "/?signin=oidc_unknown");
}

#[tokio::test]
async fn one_is_removed_unless_it_is_the_last_way_in() {
    let server = Offering::new().await;
    server.knows("1", "subject-of-anna");
    let anna = server.browser_of("anna");
    let [identity] = anna.identities().await.try_into().unwrap();
    assert_eq!(server.browser_of("berta").removes(&identity).await.status, 404);
    assert_eq!((anna.removes(&identity).await.status, anna.removes(&identity).await.code()), (200, "not_found"));
    assert_eq!(server.mails().await, ["Anna@example.org: Sign-in with Example ID was removed from your Tilee board"]);
    assert_eq!(server.arrives(&server.browser(), "subject-of-anna").await, "/?signin=oidc_unknown");

    // Carl has no password.
    server.knows("4", "subject-of-carl");
    let carl = server.browser_of("carl");
    let [identity] = carl.identities().await.try_into().unwrap();
    let last = carl.removes(&identity).await;
    assert_eq!((last.status, last.code()), (409, "last_sign_in"));
    server.confirms_as(&carl, "subject-of-carl", "sign-ins").await;
    let page = carl.starts_to_add("other", json!(null)).await.goes_to();
    assert_eq!(carl.comes_back(&server.other.sign_in(&page, "carl-there")).await, "/settings/sign-ins");
    assert_eq!(carl.removes(&identity).await.status, 200);
    assert_eq!(carl.identities().await[0]["provider"], "other");
}

#[tokio::test]
async fn a_new_password_ends_every_other_way_in() {
    let server = Offering::new().await;
    server.knows("1", "subject-of-anna");
    let browser = server.browser();
    browser.wants_code("anna@example.org").await;
    browser.types(&server.code_for("anna@example.org").await).await;
    assert_eq!(browser.asks("POST", "/api/password-reset", json!({ "password": "another horse battery" })).await.status, 200);
    assert_eq!(server.finds::<i64>("SELECT count(*) FROM account_identities"), 0);
    let letters = server.letters().await;
    assert!(letters[0].text.contains("Its sign-ins with other services were removed with it"), "{}", letters[0].text);
}

#[tokio::test]
async fn a_server_without_a_provider_says_so_and_who_cannot_get_in() {
    let server = Offering::new().await;
    server.knows("1", "subject-of-anna");
    server.knows("4", "subject-of-carl");
    let stranded = |world: &World| world.log().into_iter().filter(|line| line.starts_with("oidc.")).collect::<Vec<_>>();
    let both = server.again_with("both").await;
    assert_eq!(stranded(&both), Vec::<String>::new());
    // One that is not in the file any more signs nobody in, and is called by its id.
    let one = server.again_with("one").await;
    assert_eq!(stranded(&one), ["oidc.stranded accounts=1"]);
    let anna = one.browser_of("anna");
    let [identity] = anna.identities().await.try_into().unwrap();
    assert_eq!((&identity["name"], &identity["available"]), (&json!("example"), &json!(false)));
    assert_eq!(anna.starts("example").await.code(), "unknown_provider");
    assert_eq!(anna.comes_back("/api/signin/oidc/example/callback?code=x&state=y").await, "/?signin=oidc_failed");
    // The same subject somewhere else is somebody else.
    let page = anna.starts("other").await.goes_to();
    assert_eq!(anna.comes_back(&server.other.sign_in(&page, "subject-of-anna")).await, "/?signin=oidc_unknown");
    // It is no way in, and so whoever has no other can remove it.
    assert_eq!(one.browser_of("carl").removes(&json!({ "id": "oi_4" })).await.status, 200);

    let none = server.again_with("none").await;
    assert_eq!(stranded(&none), ["oidc.stranded accounts=1"]);
    let anna = none.browser_of("anna");
    for (method, path) in [
        ("POST", "/api/signin/oidc/example"),
        ("GET", "/api/signin/oidc/example/callback?code=x&state=y"),
        ("GET", "/api/signup/identity"),
        ("GET", OWN),
        ("POST", "/api/me/identities/example"),
        ("DELETE", "/api/me/identities/oi_1"),
        ("POST", "/api/me/confirm/example"),
    ] {
        let answer = anna.asks(method, path, json!(null)).await;
        assert_eq!((answer.status, answer.code()), (404, "oidc_off"), "{path}");
    }
}

#[tokio::test]
async fn what_a_browser_gets_is_for_the_way_back_alone() {
    let server = Offering::new().await;
    server.knows("1", "subject-of-anna");
    let browser = server.browser();
    let started = browser.starts("example").await;
    let cookies = |answer: &Answered| answer.headers.get_all(header::SET_COOKIE).iter().map(|cookie| cookie.to_str().unwrap().to_owned()).collect::<Vec<_>>();
    let [flow] = cookies(&started).try_into().unwrap();
    assert!(flow.starts_with("__Host-board_oidc=hs256.") && flow.ends_with("; Max-Age=600; Path=/; HttpOnly; Secure; SameSite=Lax"), "{flow}");
    let back = browser.sends(Request::get(server.example.sign_in(&started.goes_to(), "subject-of-anna")), json!(null)).await;
    let [flow, session] = cookies(&back).try_into().unwrap();
    assert_eq!(flow, "__Host-board_oidc=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax");
    assert!(session.starts_with("__Host-board_session="));

    // It is begun on a page of the server alone, for one thing alone.
    for origin in ["https://elsewhere.example", "https://tiles.tilee.example"] {
        let asked = Request::post("/api/signin/oidc/example").header(header::ORIGIN, origin);
        assert_eq!(browser.sends(asked, json!({ "purpose": "signin" })).await.status, 403);
    }
    for body in [json!({ "purpose": "link" }), json!({}), json!({ "purpose": "signin", "invite": "x" }), json!({ "purpose": "signin", "return": "/" })] {
        assert_eq!(browser.asks("POST", "/api/signin/oidc/example", body).await.code(), "invalid_body");
    }
    assert_eq!(browser.starts("nobody").await.code(), "unknown_provider");
}

#[tokio::test]
async fn nobody_can_ask_a_provider_for_ever() {
    let server = Offering::new().await;
    let (many, browser) = (server.browser(), server.browser().from(2));
    for _ in 0..30 {
        assert_eq!(many.starts("example").await.status, 200);
    }
    let refused = many.starts("example").await;
    assert_eq!((refused.status, refused.code(), refused.wait()), (429, "too_many_attempts", 15 * 60));
    // What was not begun here costs those nothing who share the address.
    for _ in 0..40 {
        assert_eq!(server.browser().comes_back("/api/signin/oidc/example/callback?code=x&state=y").await, "/?signin=oidc_expired");
    }
    for _ in 0..30 {
        let page = browser.starts("example").await.goes_to();
        many.takes("board_oidc", &browser);
        assert_eq!(many.comes_back(&server.example.refuse(&page)).await, "/?signin=oidc_cancelled");
    }
    let browser = browser.from(3);
    let page = browser.starts("example").await.goes_to();
    many.takes("board_oidc", &browser);
    assert_eq!(many.comes_back(&server.example.refuse(&page)).await, "/?signin=oidc_busy");
    server.later(MINUTE * 15);
    assert_eq!(server.arrives(&many, "somebody").await, "/?signin=oidc_unknown");
}

#[tokio::test]
async fn a_provider_that_does_not_answer_holds_up_nobody_else() {
    let server = Offering::new().await;
    server.knows("1", "subject-of-anna");
    server.example.fails(ProviderStandIn::ABOUT, || Reply::status(500));
    let silent = server.browser().starts("example").await;
    assert_eq!((silent.status, silent.code()), (502, "oidc_unreachable"));
    server.example.mends(ProviderStandIn::ABOUT);
    let mut coming = Vec::new();
    for _ in 0..9 {
        let browser = server.browser();
        let back = server.example.sign_in(&browser.starts("example").await.goes_to(), "subject-of-anna");
        coming.push(async move { browser.comes_back(&back).await });
    }
    server.example.fails(ProviderStandIn::TOKEN, || Reply::Silence);
    let mut came = futures_util::future::join_all(coming).await;
    came.sort();
    assert_eq!((&*came[0], &*came[1], &*came[8]), ("/?signin=oidc_busy", "/?signin=oidc_unreachable", "/?signin=oidc_unreachable"));
    let log = server.log();
    let said: Vec<_> = log.iter().filter(|line| line.starts_with("oidc.") && !line.contains("stranded")).collect();
    assert_eq!(said, ["oidc.unreachable provider=example reason=status", "oidc.ready provider=example", "oidc.unreachable provider=example reason=timeout"]);
}

#[tokio::test]
async fn nobody_signs_in_past_the_proxies() {
    let server = Offering::new().await;
    let anna = server.browser_of("anna");
    for (method, path) in [
        ("POST", "/api/signin/oidc/example"),
        ("GET", "/api/signin/oidc/example/callback?code=x&state=y"),
        ("GET", "/api/signup/identity"),
        ("GET", OWN),
        ("POST", "/api/me/identities/example"),
        ("DELETE", "/api/me/identities/oi_1"),
        ("POST", "/api/me/confirm/example"),
    ] {
        let refused = anna.sends(Request::builder().method(method).uri(path).header(header::ORIGIN, ORIGIN).extension(PastProxies), json!(null)).await;
        assert_eq!((refused.status, refused.code()), (403, "not_from_workspace"), "{path}");
    }
}

#[tokio::test]
async fn whoever_has_no_password_confirms_with_the_provider_once_for_each_time() {
    let server = Offering::new().await;
    server.knows("4", "subject-of-carl");
    let carl = server.browser_of("carl");
    let page = carl.starts_to_confirm("example", "address").await.goes_to();
    assert!(page.ends_with("&prompt=login&max_age=0"), "{page}");
    for (place, to, method, path) in [
        ("address", "/settings/e-mail-address", "POST", "/api/me/address"),
        ("passkeys", "/settings/passkeys", "POST", "/api/passkeys/registration"),
        ("sign-ins", "/settings/sign-ins", "POST", "/api/me/identities/other"),
    ] {
        let body = |password: Value| json!({ "address": "carl@example.org", "password": password });
        for password in [json!(null), json!(PASSWORD), json!("")] {
            let refused = carl.asks(method, path, if place == "address" { body(password) } else { json!({ "password": password }) }).await;
            assert_eq!((refused.status, refused.code()), (401, "confirmation_required"), "{place}");
        }
        assert_eq!(server.confirms_as(&carl, "subject-of-carl", place).await, to);
        // It is for this place alone, and one for another is left as it is.
        let elsewhere = if place == "address" { "/api/passkeys/registration" } else { "/api/me/address" };
        assert_eq!(carl.asks("POST", elsewhere, json!({ "address": "carl@example.org" })).await.code(), "confirmation_required");
        let ask = async || carl.asks(method, path, if place == "address" { body(json!(null)) } else { json!({}) }).await;
        assert!(ask().await.status < 300, "{place}");
        assert_eq!(ask().await.code(), "confirmation_required", "{place}");
    }
    assert_eq!(server.events(), Vec::<String>::new());
}

#[tokio::test]
async fn a_confirmation_is_the_same_persons_in_the_same_session_and_soon() {
    let server = Offering::new().await;
    server.knows("4", "subject-of-carl");
    server.knows("2", "subject-of-berta");
    let (carl, elsewhere) = (server.browser_of("carl"), server.browser());
    let is_let = async |browser: &Browser| browser.moves_to("carl@example.org", json!(null)).await.status == 202;
    for subject in ["subject-of-berta", "somebody"] {
        assert_eq!(server.confirms_as(&carl, subject, "address").await, "/?signin=oidc_failed");
    }
    // Back in another session of theirs.
    server.arrives(&elsewhere, "subject-of-carl").await;
    let page = carl.starts_to_confirm("example", "address").await.goes_to();
    elsewhere.takes("board_oidc", &carl);
    assert_eq!(elsewhere.comes_back(&server.example.sign_in(&page, "subject-of-carl")).await, "/?signin=oidc_failed");
    assert!(!is_let(&carl).await && !is_let(&elsewhere).await);
    // One that another session of theirs has.
    server.confirms_as(&carl, "subject-of-carl", "address").await;
    elsewhere.takes("board_confirm", &carl);
    assert!(!is_let(&elsewhere).await);
    server.later(MINUTE * 5);
    assert!(!is_let(&carl).await);

    // What the provider says of when they signed in there, if it does.
    let ago = |seconds: i64| json!({ "auth_time": server.kit.clock.now().0 / 1000 - seconds });
    for (claims, to) in [
        (ago(3600), "/?signin=oidc_stale"),
        (ago(62), "/?signin=oidc_stale"),
        (json!({ "auth_time": "now" }), "/?signin=oidc_failed"),
        (ago(50), "/settings/e-mail-address"),
        (json!({}), "/settings/e-mail-address"),
    ] {
        server.example.claims(claims.clone());
        assert_eq!(server.confirms_as(&carl, "subject-of-carl", "address").await, to, "{claims}");
    }
    assert!(is_let(&carl).await);
}

#[tokio::test]
async fn whoever_has_a_password_confirms_with_that_alone() {
    let server = Offering::new().await;
    server.knows("1", "subject-of-anna");
    server.knows("4", "subject-of-carl");
    let (anna, carl) = (server.browser_of("anna"), server.browser_of("carl"));
    let refused = anna.starts_to_confirm("example", "address").await;
    assert_eq!((refused.status, refused.code()), (409, "has_password"));
    // One that they got before they had a password.
    let kept = "UPDATE users SET password = (SELECT password FROM users WHERE id = '2') WHERE id = '4'";
    server.confirms_as(&carl, "subject-of-carl", "address").await;
    server.does(kept);
    assert_eq!(carl.moves_to("carl@example.org", json!(null)).await.code(), "password_required");
    assert_eq!(carl.moves_to("carl@example.org", json!(PASSWORD)).await.status, 202);

    server.does("UPDATE users SET password = '' WHERE id = '4'");
    for place in ["https://elsewhere.example/", "/settings/passkeys", "look", ""] {
        assert_eq!(carl.starts_to_confirm("example", place).await.code(), "invalid_body", "{place}");
    }
    let without = carl.starts_to_confirm("other", "address").await;
    assert_eq!((without.status, without.code()), (409, "no_sign_in"));
    assert!(!carl.has("board_oidc"));
}

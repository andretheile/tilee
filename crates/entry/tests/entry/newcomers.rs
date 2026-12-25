//! Making an account through an identity provider, without a password.

use std::time::Duration;

use serde_json::{Value, json};

use crate::identities::Offering;
use crate::world::{Answered, Browser, NO_MAIL, PASSWORD, World};

const MINUTE: Duration = Duration::from_secs(60);
/// What a server has that is open to anybody. The files are any texts that it can read.
const OPEN: [(&str, &str); 3] = [("REGISTRATION", "open"), ("WORKSPACE_MODE", "hybrid"), ("PRIVACY_FILE", "Cargo.toml")];

impl Offering {
    async fn open(settings: &[(&str, &str)]) -> Self {
        Self::with(&[&OPEN, settings].concat()).await
    }

    /// Somebody whom `example` knows, and whose e-mail address it proves, and who has no account here yet.
    async fn newcomer(&self, address: &str) -> Browser {
        let browser = self.browser();
        self.example.claims(json!({ "email": address, "email_verified": true }));
        assert_eq!(self.arrives(&browser, &format!("subject-of-{address}")).await, "/signup?with=example");
        browser
    }

    /// Somebody goes to `example` from the page of an invitation, and is there again.
    async fn invited(&self, browser: &Browser, invite: &str) -> String {
        let page = browser.asks("POST", "/api/signin/oidc/example", json!({ "purpose": "signin", "invite": invite })).await.goes_to();
        browser.comes_back(&self.example.sign_in(&page, "subject-of-nora")).await
    }
}

impl Browser {
    /// Who waits here for an account.
    async fn waits(&self) -> Value {
        self.asks("GET", "/api/signup/identity", json!(null)).await.body
    }

    /// Makes an account without a password, with an invitation or for whom the browser knows.
    async fn joins(&self, invite: Option<&str>, handle: &str) -> Answered {
        let path = invite.map_or_else(|| "/api/signup".to_owned(), |invite| format!("/api/invites/{invite}/accept"));
        self.asks("POST", &path, json!({ "handle": handle, "name": "Nora N." })).await
    }
}

/// The accounts that there are now besides those of the beginning: whether each has a password, its address, and who has it
/// at which provider.
fn made(world: &World) -> Vec<String> {
    let mut find = world
        .db
        .prepare(
            "SELECT concat_ws(' ', u.handle, iif(u.password = '', NULL, 'password'), a.display, i.provider, i.subject) FROM users u
             LEFT JOIN account_addresses a ON a.user_id = u.id LEFT JOIN account_identities i ON i.user_id = u.id WHERE length(u.id) > 1 ORDER BY u.handle",
        )
        .unwrap();
    find.query_map([], |row| row.get(0)).unwrap().map(Result::unwrap).collect()
}

#[tokio::test]
async fn whose_address_the_provider_proves_needs_neither_a_code_nor_a_password() {
    let server = Offering::open(&[]).await;
    let browser = server.newcomer("Nora@Example.org").await;
    assert_eq!(browser.waits().await, json!({ "provider": { "id": "example", "name": "Example ID" }, "address": "Nora@example.org", "code": false }));
    let checked = browser.asks("GET", "/api/signup/handle?handle=nora", json!(null)).await;
    assert_eq!(checked.body, json!({ "handle": "nora", "available": true, "problem": null, "message": null }));
    let nora = browser.joins(None, "nora").await;
    assert_eq!((nora.status, &nora.body["address"], &nora.body["noPassword"]), (201, &json!("Nora@example.org"), &json!(true)));
    assert_eq!(made(&server), ["nora Nora@example.org example subject-of-Nora@Example.org"]);
    assert_eq!(browser.cookies.lock().unwrap().keys().collect::<Vec<_>>(), ["__Host-board_session"]);
    assert_eq!(browser.asks("GET", "/api/me", json!(null)).await.body["noPassword"], json!(true));
    assert_eq!((server.mails().await, server.events()), (vec![], vec!["account.made nora open".to_owned()]));

    let again = server.browser();
    assert_eq!((server.arrives(&again, "subject-of-Nora@Example.org").await, again.who().await.as_deref()), ("/".to_owned(), Some("nora")));
    for password in ["", PASSWORD] {
        assert_eq!(server.browser().signs_in_as("nora", password).await.code(), "bad_credentials");
    }
}

#[tokio::test]
async fn an_address_that_nobody_proves_is_proven_with_a_code() {
    let server = Offering::open(&[]).await;
    // The server does not take the word of the other one, and `example` says that it does not know.
    let said = json!({ "email": "nora@example.org", "email_verified": true });
    server.other.claims(said.clone());
    let (one, two) = (server.browser(), server.browser());
    let page = one.starts("other").await.goes_to();
    assert_eq!(one.comes_back(&server.other.sign_in(&page, "nora-there")).await, "/signup?with=other");
    server.example.claims(json!({ "email": "nora@example.org", "email_verified": "true" }));
    assert_eq!(server.arrives(&two, "subject-of-nora").await, "/signup?with=example");
    for browser in [&one, &two] {
        let waits = browser.waits().await;
        assert_eq!((&waits["address"], &waits["code"]), (&json!(null), &json!(true)));
        assert_eq!(browser.joins(None, "nora").await.code(), "no_challenge");
    }
    one.wants_account(None, "nora.n@example.org").await;
    one.types(&server.code_for("nora.n@example.org").await).await;
    assert_eq!(one.joins(None, "nora").await.status, 201);
    assert_eq!(made(&server), ["nora nora.n@example.org other nora-there"]);
    assert_eq!(one.cookies.lock().unwrap().keys().collect::<Vec<_>>(), ["__Host-board_session"]);
}

#[tokio::test]
async fn whoever_chooses_a_password_after_all_has_no_provider() {
    let server = Offering::open(&[]).await;
    let browser = server.newcomer("nora@example.org").await;
    assert_eq!(browser.signs_up(json!({})).await.code(), "no_challenge");
    browser.wants_account(None, "nora.n@example.org").await;
    browser.types(&server.code_for("nora.n@example.org").await).await;
    assert_eq!(browser.signs_up(json!({})).await.status, 201);
    assert_eq!(made(&server), ["nora password nora.n@example.org"]);
}

#[tokio::test]
async fn an_account_is_nobodys_because_of_an_address() {
    let server = Offering::open(&[]).await;
    let browser = server.newcomer("anna@example.org").await;
    let refused = browser.joins(None, "nora").await;
    assert_eq!((refused.status, refused.code()), (409, "address_taken"));
    assert_eq!((made(&server), server.finds::<i64>("SELECT count(*) FROM account_identities")), (vec![], 0));
    assert_eq!(server.arrives(&server.browser(), "subject-of-anna@example.org").await, "/signup?with=example");
}

#[tokio::test]
async fn what_everybody_has_to_do_holds_here_too() {
    let server = Offering::open(&[("TERMS_FILE", "Cargo.toml")]).await;
    let terms = server.browser().asks("GET", "/api/terms", json!(null)).await.body["hash"].clone();
    let browser = server.newcomer("nora@example.org").await;
    let join = async |handle: &str, terms: &Value| browser.asks("POST", "/api/signup", json!({ "handle": handle, "name": "Nora N.", "terms": terms })).await;
    assert_eq!(join("anna", &terms).await.code(), "handle_taken");
    assert_eq!(join("nora", &json!(null)).await.code(), "terms_required");
    assert_eq!(join("nora", &terms).await.status, 201);
}

#[tokio::test]
async fn so_many_make_one_as_on_any_open_server() {
    // The four of the beginning are three people.
    for full in ["MAX_ACCOUNTS", "MAX_PEOPLE"] {
        let server = Offering::open(&[(full, if full == "MAX_ACCOUNTS" { "5" } else { "4" }), ("MAX_SIGNUPS_PER_DAY", "50")]).await;
        let (one, late) = (server.newcomer("one@example.org").await, server.newcomer("late@example.org").await);
        assert_eq!(one.joins(None, "one").await.status, 201);
        assert_eq!(late.joins(None, "late").await.code(), "accounts_full", "{full}");
        assert_eq!(server.arrives(&server.browser(), "later").await, "/?signin=oidc_full");
        // Whoever has one still gets in.
        assert_eq!(server.arrives(&server.browser(), "subject-of-one@example.org").await, "/");
    }
    let server = Offering::open(&[("MAX_SIGNUPS_PER_DAY", "6")]).await;
    for (at, code) in ["", "", "", "", "", "too_many_attempts"].into_iter().enumerate() {
        let browser = server.newcomer(&format!("p{at}@example.org")).await;
        assert_eq!(browser.joins(None, &format!("person{at}")).await.code(), code);
    }
    for (last, code) in [(2, ""), (3, "too_many_signups")] {
        let browser = server.newcomer(&format!("q{last}@example.org")).await.from(last);
        assert_eq!(browser.joins(None, &format!("another{last}")).await.code(), code);
    }
    assert_eq!(made(&server).len(), 6);
}

#[tokio::test]
async fn whoever_waits_is_who_came_and_not_for_ever() {
    let server = Offering::open(&[]).await;
    let (browser, copy) = (server.newcomer("nora@example.org").await, server.browser());
    copy.takes("board_oidc_pending", &browser);
    copy.cookies.lock().unwrap().get_mut("__Host-board_oidc_pending").unwrap().insert(10, 'A');
    assert_eq!((copy.waits().await["error"]["code"].as_str(), copy.joins(None, "nora").await.code()), (Some("no_identity"), "no_challenge"));
    server.later(MINUTE * 15);
    let late = browser.joins(None, "nora").await;
    assert_eq!((browser.waits().await["error"]["code"].as_str(), late.status, late.code()), (Some("no_identity"), 410, "identity_expired"));
    // Once they have an account, what a copy has of them makes no other.
    let browser = server.newcomer("nora@example.org").await;
    copy.takes("board_oidc_pending", &browser);
    assert_eq!(browser.joins(None, "nora").await.status, 201);
    let taken = copy.joins(None, "nora2").await;
    assert_eq!((taken.status, taken.code(), made(&server).len()), (409, "identity_taken", 1));
    // Nor when somebody added it to theirs meanwhile.
    let browser = server.newcomer("olga@example.org").await;
    server.knows("1", "subject-of-olga@example.org");
    assert_eq!((browser.joins(None, "olga").await.code(), made(&server).len()), ("identity_taken", 1));
}

#[tokio::test]
async fn an_account_is_made_with_all_that_belongs_to_it_or_not_at_all() {
    let server = Offering::open(&[]).await;
    let browser = server.newcomer("nora@example.org").await;
    server.does("CREATE TRIGGER fails BEFORE INSERT ON account_identities BEGIN SELECT RAISE(ABORT, 'the disk is on fire'); END");
    assert_eq!(browser.joins(None, "nora").await.status, 500);
    assert_eq!((made(&server), server.finds::<i64>("SELECT count(*) FROM open_signups")), (vec![], 0));
    server.does("DROP TRIGGER fails");
    assert_eq!(browser.joins(None, "nora").await.status, 201);
}

#[tokio::test]
async fn a_server_that_is_not_open_sends_strangers_away() {
    let closed = Offering::with(&[("REGISTRATION", "closed")]).await;
    let browser = closed.browser();
    assert_eq!((closed.arrives(&browser, "somebody").await, browser.has("board_oidc_pending")), ("/?signin=oidc_closed".to_owned(), false));
    let invited = Offering::new().await;
    assert_eq!(invited.arrives(&invited.browser(), "somebody").await, "/?signin=oidc_unknown");
    assert_eq!(invited.invited(&invited.browser(), &"x".repeat(43)).await, "/?signin=oidc_unknown");
}

#[tokio::test]
async fn an_invitation_is_accepted_through_a_provider() {
    let server = Offering::with(&NO_MAIL).await;
    let (invite, other, browser) = (server.invites(&[]).await, server.invites(&[]).await, server.browser());
    server.example.claims(json!({ "email": "nora@example.org", "email_verified": true }));
    assert_eq!(server.invited(&browser, &invite).await, format!("/invite/{invite}?with=example"));
    // An address counts here once somebody proves it with a code, which nobody can on a server without mail.
    assert_eq!((&browser.waits().await["code"], browser.asks("GET", "/api/signup/handle?handle=nora", json!(null)).await.status), (&json!(false), 200));
    let mismatch = browser.joins(Some(&other), "nora").await;
    assert_eq!((mismatch.status, mismatch.code()), (409, "identity_mismatch"));
    let nora = browser.joins(Some(&invite), "nora").await;
    assert_eq!((nora.status, &nora.body["noPassword"], &nora.body["address"]), (201, &json!(true), &json!(null)));
    assert_eq!((made(&server), browser.has("board_oidc_pending")), (vec!["nora example subject-of-nora".to_owned()], false));
    assert_eq!(server.events(), ["account.made nora invitation"]);
    // Used up.
    assert_eq!(server.browser().joins(Some(&invite), "olga").await.code(), "invalid_invite");
    // Whoever has neither a password nor a provider has no way in.
    assert_eq!(server.browser().joins(Some(&other), "olga").await.code(), "invalid_body");
    // Whoever has an account needs no other.
    let again = server.browser();
    assert_eq!((server.invited(&again, &other).await, again.who().await.as_deref()), ("/".to_owned(), Some("nora")));
    assert_eq!(server.browser().asks("GET", &format!("/api/invites/{other}"), json!(null)).await.body["valid"], true);
}

#[tokio::test]
async fn with_mail_whoever_is_invited_proves_an_address_as_well() {
    let server = Offering::new().await;
    let (invite, other, browser) = (server.invites(&[]).await, server.invites(&[]).await, server.browser());
    server.example.claims(json!({ "email": "nora@example.org", "email_verified": true }));
    server.invited(&browser, &invite).await;
    assert_eq!(browser.waits().await["code"], true);
    assert_eq!(browser.joins(Some(&invite), "nora").await.code(), "address_required");
    assert_eq!(browser.joins(None, "nora").await.code(), "no_challenge");
    // With the code for another invitation.
    browser.wants_account(Some(&other), "nora@example.org").await;
    browser.types(&server.code_for("nora@example.org").await).await;
    assert_eq!(browser.joins(None, "nora").await.code(), "identity_mismatch");
    server.later(MINUTE);
    browser.wants_account(Some(&invite), "nora@example.org").await;
    browser.types(&server.code_for("nora@example.org").await).await;
    assert_eq!(browser.joins(None, "nora").await.status, 201);
    assert_eq!(made(&server), ["nora nora@example.org example subject-of-nora"]);
}

#[tokio::test]
async fn an_invitation_that_ends_meanwhile_is_no_use() {
    let server = Offering::with(&NO_MAIL).await;
    let (invite, browser) = (server.invites(&[]).await, server.browser());
    assert_eq!(server.invited(&browser, &invite).await, format!("/invite/{invite}?with=example"));
    server.does("UPDATE invites SET withdrawn_at = '2026-12-24T07:00:00.000Z'");
    assert_eq!(browser.joins(Some(&invite), "nora").await.code(), "invalid_invite");
    assert_eq!(server.invited(&server.browser(), &invite).await, "/?signin=oidc_unknown");
    assert_eq!(made(&server), Vec::<String>::new());
}

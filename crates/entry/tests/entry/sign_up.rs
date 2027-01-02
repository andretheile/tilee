//! Making an account: with an invitation, or by oneself on a server that is open to anybody.

use std::time::Duration;

use serde_json::{Value, json};

use crate::world::{Answered, Browser, NO_MAIL, PASSWORD, World};

const MINUTE: Duration = Duration::from_secs(60);
const DAY: Duration = Duration::from_secs(24 * 60 * 60);
/// What a server has that is open to anybody.
const OPEN: [(&str, &str); 3] = [("REGISTRATION", "open"), ("WORKSPACE_MODE", "hybrid"), ("PRIVACY_FILE", FILE)];
/// Any text that the server can read.
const FILE: &str = "Cargo.toml";

impl Browser {
    /// Asks for a code to make an account with this address.
    pub async fn wants_account(&self, invite: Option<&str>, address: &str) -> Answered {
        self.asks("POST", "/api/codes", json!({ "purpose": "signup", "invite": invite, "address": address })).await
    }

    /// Nora is who somebody says they are, but for what is in `other`.
    pub async fn signs_up(&self, other: Value) -> Answered {
        self.is_nora("/api/signup", other).await
    }

    /// The same with an invitation alone.
    async fn accepts(&self, invite: &str, other: Value) -> Answered {
        self.is_nora(&format!("/api/invites/{invite}/accept"), other).await
    }

    async fn is_nora(&self, path: &str, other: Value) -> Answered {
        let mut nora = json!({ "handle": "nora", "name": "Nora N.", "password": PASSWORD });
        nora.as_object_mut().unwrap().extend(other.as_object().unwrap().clone());
        self.asks("POST", path, nora).await
    }

    async fn checks(&self, handle: &str) -> Answered {
        self.asks("GET", &format!("/api/signup/handle?handle={handle}"), json!(null)).await
    }
}

impl World {
    /// Somebody who typed the code that this address was sent for a new account.
    async fn proven_for(&self, invite: Option<&str>, address: &str) -> Browser {
        let browser = self.browser();
        assert_eq!(browser.wants_account(invite, address).await.status, 202);
        assert_eq!(browser.types(&self.code_for(address).await).await.status, 200);
        browser
    }

    fn accounts(&self) -> i64 {
        self.finds("SELECT count(*) FROM users")
    }
}

#[tokio::test]
async fn somebody_who_is_invited_has_an_account_with_the_address_they_prove() {
    let world = World::new().await;
    let invite = world.invites(&[]).await;
    let shown = world.browser().asks("GET", &format!("/api/invites/{invite}"), json!(null)).await;
    assert_eq!(shown.body, json!({ "valid": true, "handle": null, "address": true }));
    let without = world.browser().accepts(&invite, json!({})).await;
    assert_eq!((without.status, without.code()), (409, "address_required"));

    let browser = world.browser();
    let asked = json!({ "purpose": "signup", "invite": invite, "address": "Nora.N@Example.org", "language": "de" });
    assert_eq!(browser.asks("POST", "/api/codes", asked).await.status, 202);
    let proven = browser.types(&world.code_for("Nora.N@example.org").await).await;
    assert_eq!(proven.body, json!({ "purpose": "signup", "address": "Nora.N@example.org", "handle": null }));
    assert_eq!(world.accounts(), 4);
    let made = browser.signs_up(json!({ "handle": " NORA ", "timezone": "europe/berlin" })).await;
    let nora = json!({
        "user": { "handle": "nora", "name": "Nora N." }, "timezone": "Europe/Berlin", "language": "de", "admin": false, "onboarding": "agent",
        "address": "Nora.N@example.org", "server": "tilee.example", "workspaceMode": "provisioned"
    });
    assert_eq!((made.status, &made.body), (201, &nora));
    assert_eq!(browser.cookies.lock().unwrap().keys().collect::<Vec<_>>(), ["__Host-board_session"]);
    assert_eq!(browser.asks("GET", "/api/me", json!(null)).await.body, nora);
    assert_eq!(world.events(), ["account.made nora invitation"]);
    assert_eq!(world.finds::<String>("SELECT address || ' ' || display FROM account_addresses WHERE user_id > 4"), "nora.n@example.org Nora.N@example.org");
    for login in ["nora", "NORA.n@example.org"] {
        assert_eq!(world.browser().signs_in_as(login, PASSWORD).await.status, 200, "{login}");
    }
    assert_eq!(browser.signs_up(json!({ "handle": "nora2" })).await.code(), "no_challenge");
    assert_eq!(world.browser().wants_account(Some(&invite), "other@example.org").await.code(), "invalid_invite");
}

#[tokio::test]
async fn what_somebody_says_of_themselves_is_right_in_everything_or_refused() {
    let world = World::with(&[("TERMS_FILE", FILE), ("MAX_WORKSPACES", "1")]).await;
    let browser = world.proven_for(Some(&world.invites(&[]).await), "nora@example.org").await;
    world.does("UPDATE users SET workspace_mode = 'provisioned' WHERE id = '1'; INSERT INTO onboarding (user_id, state, created_at) VALUES ('1', 'done', '')");
    let terms = world.browser().asks("GET", "/api/terms", json!(null)).await.body["hash"].clone();
    // In the order in which they are looked at.
    let refused = [
        ("handle", json!("not one!"), "invalid_handle"),
        ("handle", json!(1), "invalid_handle"),
        ("handle", json!("welcome"), "reserved_handle"),
        ("name", json!("Nora @nora"), "invalid_name"),
        ("name", json!(" "), "invalid_name"),
        ("name", json!(null), "invalid_name"),
        ("password", json!("short"), "invalid_password"),
        ("password", json!(null), "invalid_password"),
        ("timezone", json!("Mars/Base"), "invalid_timezone"),
        ("timezone", json!(1), "invalid_timezone"),
        ("language", json!("fr"), "invalid_language"),
        ("terms", json!(true), "terms_required"),
        ("terms", json!(terms.as_str().unwrap().to_uppercase()), "terms_required"),
        ("terms", json!("0".repeat(64)), "terms_changed"),
    ];
    for (at, (field, value, code)) in refused.iter().enumerate() {
        // Those after it are wrong as well.
        let mut body = json!({ "handle": "anna", "terms": terms });
        for (field, value, _) in refused[at..].iter().rev() {
            body[*field] = value.clone();
        }
        let answer = browser.signs_up(body).await;
        assert_eq!((answer.status, answer.code()), (if *code == "terms_changed" { 409 } else { 400 }, *code), "{field} {value}");
    }
    // Then what others have counts.
    assert_eq!(browser.signs_up(json!({ "terms": terms, "handle": "anna" })).await.code(), "handle_taken");
    let full = browser.signs_up(json!({ "terms": terms })).await;
    assert_eq!((full.status, full.code(), world.accounts()), (409, "no_places_left", 4));
    world.does("DELETE FROM onboarding");
    let made = browser.signs_up(json!({ "terms": terms, "timezone": null, "language": null })).await;
    assert_eq!((made.status, &made.body["language"], &made.body["timezone"], made.body.get("terms")), (201, &json!("en"), &json!(null), None));
    assert_eq!(world.finds::<String>("SELECT terms_hash FROM users WHERE handle = 'nora'"), terms);
    assert!(world.log().iter().all(|line| !line.contains(terms.as_str().unwrap()) && !line.contains("Nora")));
}

#[tokio::test]
async fn an_account_takes_an_address_that_was_proven_for_it() {
    let world = World::new().await;
    let stranger = world.browser();
    assert_eq!(stranger.signs_up(json!({})).await.code(), "no_challenge");
    assert_eq!(stranger.checks("nora").await.code(), "no_challenge");
    stranger.wants_account(Some(&world.invites(&[]).await), "nora@example.org").await;
    let code = world.code_for("nora@example.org").await;
    assert_eq!(stranger.signs_up(json!({})).await.code(), "no_challenge");
    // Not one that was proven for a new password.
    let anna = world.browser();
    anna.wants_code("anna@example.org").await;
    anna.types(&world.code_for("anna@example.org").await).await;
    assert_eq!(anna.signs_up(json!({})).await.code(), "no_challenge");
    assert_eq!(anna.checks("nora").await.code(), "no_challenge");
    stranger.types(&code).await;
    assert_eq!(stranger.asks("POST", "/api/password-reset", json!({ "password": PASSWORD })).await.code(), "no_challenge");
    // Twice at once makes one.
    let (one, other) = tokio::join!(stranger.signs_up(json!({})), stranger.signs_up(json!({ "handle": "nora2" })));
    assert_eq!([one.status, other.status].iter().filter(|status| **status == 201).count(), 1);
    assert_eq!(world.accounts(), 5);
}

#[tokio::test]
async fn the_page_asks_about_a_handle_while_somebody_types_it() {
    let world = World::new().await;
    let browser = world.proven_for(Some(&world.invites(&["--handle", "Nora"]).await), "nora@example.org").await;
    let nora = json!({ "handle": "nora", "available": true, "problem": null, "message": null });
    assert_eq!(browser.checks("%20Nora").await.body, nora);
    for (handle, problem) in [("anna", "taken"), ("choir", "taken"), ("help", "reserved"), ("no%20way", "invalid"), ("", "invalid")] {
        let checked = browser.checks(handle).await.body;
        assert_eq!((&checked["available"], &checked["problem"]), (&json!(false), &json!(problem)), "{handle}");
        assert!(checked["message"].is_string());
    }
    assert_eq!(browser.asks("GET", "/api/signup/handle", json!(null)).await.body["problem"], "invalid");
    for _ in 0..53 {
        assert_eq!(browser.checks("nora").await.status, 200);
    }
    let much = browser.checks("nora").await;
    assert_eq!((much.status, much.code(), much.wait()), (429, "too_many_checks", 60));
    world.later(MINUTE);
    assert_eq!(browser.checks("nora").await.body, nora);
    // Nobody else has this handle while the invitation is open, and whoever has it takes no other.
    let other = world.proven_for(Some(&world.invites(&[]).await), "olga@example.org").await;
    assert_eq!(other.checks("nora").await.body["problem"], "taken");
    assert_eq!(other.signs_up(json!({})).await.code(), "handle_taken");
    let mismatch = browser.signs_up(json!({ "handle": "olga" })).await;
    assert_eq!((mismatch.status, mismatch.code()), (400, "handle_mismatch"));
    assert_eq!(browser.signs_up(json!({})).await.status, 201);
}

#[tokio::test]
async fn what_changed_since_the_address_was_proven_counts() {
    let world = World::new().await;
    let (one, other) = (world.browser(), world.proven_for(Some(&world.invites(&[]).await), "nora@example.org").await);
    one.wants_account(Some(&world.invites(&[]).await), "nora@example.org").await;
    one.types(&world.code_for("nora@example.org").await).await;
    assert_eq!(other.signs_up(json!({})).await.status, 201);
    let taken = one.signs_up(json!({ "handle": "nora2" })).await;
    assert_eq!((taken.status, taken.code()), (409, "address_taken"));

    let late = world.proven_for(Some(&world.invites(&[]).await), "olga@example.org").await;
    world.does("UPDATE invites SET withdrawn_at = '2026-12-24T07:00:00.000Z' WHERE used_at IS NULL");
    let withdrawn = late.signs_up(json!({ "handle": "olga" })).await;
    assert_eq!((withdrawn.status, withdrawn.code(), world.accounts()), (404, "invalid_invite", 5));
}

#[tokio::test]
async fn without_mail_an_invitation_is_enough() {
    let world = World::with(&NO_MAIL).await;
    let (invite, browser) = (world.invites(&[]).await, world.browser());
    assert_eq!(browser.asks("GET", &format!("/api/invites/{invite}"), json!(null)).await.body, json!({ "valid": true, "handle": null, "address": false }));
    let gone = json!({ "valid": false, "handle": null, "address": false });
    assert_eq!(browser.asks("GET", "/api/invites/nope", json!(null)).await.body, gone);
    assert_eq!(browser.asks("POST", "/api/invites/nope/accept", json!(null)).await.code(), "invalid_invite");
    for (wrong, code) in [
        (json!({ "handle": "a!" }), "invalid_handle"),
        (json!({ "name": null }), "invalid_body"),
        (json!({ "password": "short" }), "invalid_body"),
        (json!({ "language": "fr" }), "invalid_language"),
    ] {
        assert_eq!(browser.accepts(&invite, wrong).await.code(), code);
    }
    let made = browser.accepts(&invite, json!({})).await;
    assert_eq!((made.status, &made.body["address"], &made.body["language"]), (201, &json!(null), &json!(null)));
    assert_eq!(browser.who().await.as_deref(), Some("nora"));
    assert_eq!(browser.asks("GET", &format!("/api/invites/{invite}"), json!(null)).await.body, gone);
    assert_eq!(browser.accepts(&invite, json!({ "handle": "nora2" })).await.code(), "invalid_invite");
}

#[tokio::test]
async fn a_server_without_workspaces_gives_who_is_invited_a_board_on_the_hub() {
    let world = World::with(&[("WORKSPACE_MODE", "byo")]).await;
    let browser = world.proven_for(Some(&world.invites(&[]).await), "nora@example.org").await;
    let made = browser.signs_up(json!({})).await.body;
    assert_eq!((&made["workspaceMode"], &made["onboarding"]), (&json!("hub"), &json!("done")));
    let history = browser.asks("GET", "/api/history", json!(null)).await.body;
    assert_eq!(history["commits"].as_array().map(Vec::len), Some(1), "{history}");
}

#[tokio::test]
async fn anybody_has_an_account_on_an_open_server() {
    let world = World::with(&OPEN).await;
    let made = world.proven_for(None, "nora@example.org").await.signs_up(json!({})).await;
    assert_eq!((made.status, &made.body["workspaceMode"], &made.body["onboarding"]), (201, &json!("hub"), &json!("done")));
    assert_eq!(world.finds::<i64>("SELECT count(*) FROM workspace_jobs"), 0);
    assert_eq!(world.events(), ["account.made nora open"]);

    // Whose handle is held for somebody else is not theirs, while whoever is invited goes on as before.
    let invite = world.invites(&["--handle", "olga"]).await;
    let stranger = world.proven_for(None, "stranger@example.org").await;
    assert_eq!(stranger.signs_up(json!({ "handle": "olga" })).await.code(), "handle_taken");
    let olga = world.proven_for(Some(&invite), "olga@example.org").await.signs_up(json!({ "handle": "olga" })).await;
    assert_eq!(olga.body["workspaceMode"], "provisioned");

    // It takes so many, which counts again when the account is made.
    let full = [&OPEN[..], &[("MAX_PEOPLE", "6")]].concat();
    let world = world.again(&full).await;
    let (one, late) = (world.proven_for(None, "one@example.org").await, world.proven_for(None, "late@example.org").await);
    assert_eq!(one.signs_up(json!({ "handle": "one" })).await.status, 201);
    for refused in [late.signs_up(json!({ "handle": "late" })).await, world.browser().wants_account(None, "later@example.org").await] {
        assert_eq!((refused.status, refused.code()), (409, "accounts_full"));
    }
    let world = world.again(&[&OPEN[..], &[("MAX_ACCOUNTS", "7")]].concat()).await;
    assert_eq!(world.browser().wants_account(None, "later@example.org").await.code(), "accounts_full");
    assert_eq!(world.browser().wants_account(Some(&world.invites(&[]).await), "later@example.org").await.status, 202);
}

#[tokio::test]
async fn an_address_that_has_an_account_is_told_so_by_mail_alone() {
    let world = World::with(&OPEN).await;
    let invite = world.invites(&[]).await;
    for (invite, subject) in [(None, "About your Tilee account"), (Some(&*invite), "About your Tilee invitation")] {
        let mut seen = Vec::new();
        for address in ["anna@example.org", "olga@example.org"] {
            let (browser, last) = (world.browser(), if invite.is_some() { 2 } else { 1 });
            let browser = browser.from(last);
            let asked = browser.wants_account(invite, address).await;
            let letters = world.letters().await;
            assert_eq!(letters.len(), 1, "{address}");
            assert_eq!(letters[0].subject == subject, address.starts_with("anna"), "{}", letters[0].subject);
            let wrong = browser.types("1234567").await;
            let current = browser.asks("GET", "/api/codes/current", json!(null)).await;
            let answers = [asked, wrong, current].map(|answer| format!("{} {}", answer.status, answer.body).replace(address, ""));
            seen.push((answers, world.log().into_iter().map(|line| line.split("ref=").next().unwrap().to_owned()).collect::<Vec<_>>()));
        }
        assert_eq!(seen[0], seen[1]);
        world.later(MINUTE * 11);
    }
    // Whoever is suspended is told nothing.
    world.does("UPDATE users SET suspended_at = '2026-12-24T07:00:00.000Z' WHERE id = '1'");
    assert_eq!(world.browser().from(3).wants_account(None, "anna@example.org").await.status, 202);
    assert_eq!(world.mails().await, Vec::<String>::new());
}

#[tokio::test]
async fn a_stranger_can_have_little_mail_sent() {
    let settings = [&OPEN[..], &[("MAX_SIGNUPS_PER_DAY", "7")]].concat();
    let world = World::with(&settings).await;
    let browser = world.browser();
    assert_eq!(browser.wants_account(None, "olga@example.org").await.body["sendsLeft"], 0);
    world.later(MINUTE);
    let again = browser.asks("POST", "/api/codes/current/resend", json!(null)).await;
    assert_eq!((again.status, again.code()), (429, "too_many_codes"));
    let soon = world.browser().wants_account(None, "olga+1@example.org").await;
    assert_eq!((soon.status, soon.code(), soon.wait()), (429, "too_many_codes", 9 * 60));
    world.later(MINUTE * 9);
    assert_eq!(world.browser().wants_account(None, "olga@example.org").await.status, 202);
    for address in ["a@example.org", "b@example.org", "c@example.org"] {
        assert_eq!(browser.wants_account(None, address).await.status, 202);
    }
    let sixth = browser.wants_account(None, "d@example.org").await;
    assert_eq!((sixth.status, sixth.code()), (429, "too_many_attempts"));

    // The whole server has a limit, which a restart does not end.
    let world = world.again(&settings).await;
    assert_eq!(world.browser().wants_account(None, "d@example.org").await.code(), "too_many_attempts");
    for (client, address) in [(2, "d@example.org"), (3, "e@example.org")] {
        assert_eq!(world.browser().from(client).wants_account(None, address).await.status, 202);
    }
    world.log();
    for client in [4, 5] {
        let full = world.browser().from(client).wants_account(None, "f@example.org").await;
        assert_eq!((full.status, full.code()), (429, "too_many_signups"));
        assert!(full.wait() > 23 * 60 * 60);
    }
    let said = world.log();
    assert!(said.len() == 1 && said[0].starts_with("codes.signups-full MAX_SIGNUPS_PER_DAY=7 minutes="), "{said:?}");
    assert_eq!(world.finds::<i64>("SELECT count(*) FROM open_signups WHERE client LIKE '%192.0%' OR address LIKE '%example%'"), 0);
    // Whoever is invited is no stranger.
    assert_eq!(world.browser().from(4).wants_account(Some(&world.invites(&[]).await), "f@example.org").await.status, 202);
    world.later(DAY);
    assert_eq!(world.browser().wants_account(None, "g@example.org").await.status, 202);
}

#[tokio::test]
async fn many_behind_one_address_can_sign_up_on_a_day_for_many() {
    for (a_day, at_most) in [("100", 5), ("300", 12)] {
        let world = World::with(&[&OPEN[..], &[("MAX_SIGNUPS_PER_DAY", a_day), ("MAIL_PER_HOUR", "1000")]].concat()).await;
        let mut all = Vec::new();
        for n in 0..=at_most {
            // Within an hour a client is sent ten codes at most.
            world.later(MINUTE * 10);
            all.push(world.browser().wants_account(None, &format!("a{n}@example.org")).await.status);
        }
        assert_eq!(all, [vec![202; at_most], vec![429]].concat(), "{a_day}");
        assert_eq!(world.browser().from(2).wants_account(None, "b@example.org").await.status, 202);
    }
}

#[tokio::test]
async fn whoever_has_a_network_of_their_own_leaves_the_day_to_others() {
    let world = World::with(&[&OPEN[..], &[("MAX_SIGNUPS_PER_DAY", "50"), ("MAIL_PER_HOUR", "1000")]].concat()).await;
    let asks = async |from: String, n: usize| world.browser().at(&from).wants_account(None, &format!("a{n}@example.org")).await;
    // Each time from another /64 of a /48.
    let mut all = Vec::new();
    for n in 0..50 {
        all.push(asks(format!("2001:db8:7:{n:x}::1"), n).await.status);
    }
    assert_eq!(all, [vec![202; 10], vec![429; 40]].concat());
    let refused = asks("2001:db8:7:ff::1".into(), 50).await;
    assert_eq!((refused.code(), refused.wait()), ("too_many_attempts", 24 * 60 * 60));
    for (n, other) in ["2001:db8:8:1::1", "192.0.2.7", "192.0.2.8"].into_iter().enumerate() {
        assert_eq!(asks(other.into(), 60 + n).await.status, 202, "{other}");
    }
    world.later(DAY);
    assert_eq!(asks("2001:db8:7:1::1".into(), 70).await.status, 202);
}

#[tokio::test]
async fn a_server_is_open_only_with_what_that_needs() {
    let world = World::new().await;
    for (settings, why) in [
        (NO_MAIL.to_vec(), "REGISTRATION=open needs mail: set MAIL_FROM"),
        (vec![("PRIVACY_FILE", "")], "REGISTRATION=open needs a privacy notice: set PRIVACY_FILE"),
        (vec![("WORKSPACE_MODE", "")], "REGISTRATION=open never gives a new account a workspace made by the server: set WORKSPACE_MODE=byo"),
        (vec![("WORKSPACE_MODE", ""), ("PROVISIONER_SOCKET", "/run/provisioner.sock")], "REGISTRATION=open never gives a stranger a container by itself"),
        (vec![("MAX_PEOPLE", "3"), ("MAX_ACCOUNTS", "2")], "MAX_PEOPLE (3) must not be larger than MAX_ACCOUNTS (2)"),
        (vec![("MAX_ACCOUNTS", "0")], "MAX_ACCOUNTS"),
        (vec![("MAX_SIGNUPS_PER_DAY", "many")], "MAX_SIGNUPS_PER_DAY"),
        (vec![("REGISTRATION", "public")], "REGISTRATION must be \"invite\", \"open\" or \"closed\""),
    ] {
        let refused = world.refuses(&[&OPEN[..], &settings].concat()).await;
        assert!(refused.starts_with(why), "{refused}");
    }
    // Where there are no boards, nobody gets a workspace whatever is set.
    world.again(&[&OPEN[..], &[("WORKSPACE_MODE", ""), ("BOARDS", "off")]].concat()).await;
}

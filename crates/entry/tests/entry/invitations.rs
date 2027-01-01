//! What administrators do about new accounts.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tilee_kit::live::Topic;
use tilee_workspaces::{RemovalsChanged, SetupChanged};

use crate::device::ORIGIN;
use crate::world::{Answered, Browser, NO_MAIL, World};

const NEW: &str = "/api/admin/new-accounts";
const INVITATIONS: &str = "/api/admin/invitations";
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

impl Browser {
    async fn invites(&self, body: Value) -> Answered {
        self.asks("POST", INVITATIONS, body).await
    }

    async fn withdraws(&self, id: &str) -> Answered {
        self.asks("DELETE", &format!("{INVITATIONS}/{id}"), json!(null)).await
    }

    /// The accounts that are still to come.
    async fn expects(&self) -> Value {
        self.asks("GET", NEW, json!(null)).await.body
    }
}

impl World {
    /// The code of a new invitation that is made on the server itself.
    pub async fn invites(&self, how: &[&str]) -> String {
        let (code, out, said) = self.admin(&[&["invite"], how].concat()).await;
        assert_eq!(code, 0, "{said}");
        code_in(&out[0])
    }
}

fn code_in(link: &str) -> String {
    link.strip_prefix(&format!("{ORIGIN}/invite/")).unwrap().to_owned()
}

fn places(total: i64, used: i64, held: i64, left: i64) -> Value {
    json!({ "total": total, "used": used, "held": held, "left": left })
}

#[tokio::test]
async fn an_administrator_makes_an_invitation_and_sees_what_becomes_of_it() {
    let world = World::new().await;
    let berta = world.browser_of("berta");
    let made = berta.invites(json!({ "note": "  Nora,   from the   choir " })).await;
    let id = made.body["invitation"]["id"].as_str().unwrap();
    assert!(id.len() == 15 && id.starts_with("iv_"), "{id}");
    let open = json!({
        "id": id, "note": "Nora, from the choir", "createdAt": "2026-12-24T08:00:00.123Z", "expiresAt": "2026-12-31T08:00:00.123Z", "state": "open", "endedAt": null,
        "madeBy": "berta", "handle": null, "account": null
    });
    assert_eq!((made.status, &made.body["invitation"]), (201, &open));
    let code = code_in(made.body["link"].as_str().unwrap());
    assert_eq!(code.len(), 43);
    assert_eq!(berta.expects().await, json!({ "places": places(8, 0, 1, 7), "registration": "invite", "invitations": [open], "builder": true }));
    assert_eq!(world.finds::<i64>(&format!("SELECT count(*) FROM invites WHERE hash = '{code}' OR id = '{code}'")), 0);

    world.later(DAY);
    let nora = world.browser();
    nora.wants_account(Some(&code), "nora@example.org").await;
    nora.types(&world.code_for("nora@example.org").await).await;
    assert_eq!(nora.signs_up(json!({})).await.status, 201);
    let mut used = open;
    used["state"] = json!("used");
    used["endedAt"] = json!("2026-12-25T08:00:00.123Z");
    used["account"] = json!({ "handle": "nora", "name": "Nora N." });
    let now = berta.expects().await;
    assert_eq!((&now["places"], &now["invitations"]), (&places(8, 1, 0, 7), &json!([used])));
    let late = berta.withdraws(id).await;
    assert_eq!((late.status, late.code()), (409, "invitation_ended"));
    assert!(world.log().iter().all(|line| !line.contains("choir") && !line.contains(&code)));
}

#[tokio::test]
async fn only_whoever_runs_the_server_does_so() {
    let world = World::new().await;
    let paths = [("GET", NEW), ("PUT", NEW), ("POST", INVITATIONS), ("DELETE", "/api/admin/invitations/iv_AAAAAAAAAAAA")];
    // Being one of them is the person's, and no page account's.
    world.does("UPDATE sessions SET acting_as = '3' WHERE user_id = '1'");
    for (handle, status, code) in [("anna", 403, "not_admin"), ("carl", 403, "not_admin"), ("nobody", 401, "not_signed_in")] {
        for (method, path) in paths {
            let refused = world.browser_of(handle).asks(method, path, json!(null)).await;
            assert_eq!((refused.status, refused.code()), (status, code), "{handle} {method} {path}");
        }
    }
    let world = world.again(&[("ADMINS", "choir, Anna")]).await;
    let made = world.browser_of("anna").invites(json!(null)).await;
    assert_eq!((made.status, &made.body["invitation"]["madeBy"], &made.body["invitation"]["note"]), (201, &json!("anna"), &json!(null)));
}

#[tokio::test]
async fn a_note_says_whom_an_invitation_is_for() {
    let world = World::new().await;
    let berta = world.browser_of("berta");
    let long = "x".repeat(80);
    for (note, kept) in [(json!(null), None), (json!("  "), None), (json!("Ben (@ben)"), Some("Ben (@ben)")), (json!(long), Some(&*long))] {
        assert_eq!(berta.invites(json!({ "note": note })).await.body["invitation"]["note"], json!(kept));
    }
    let wrong = [json!({ "note": "x".repeat(81) }), json!({ "note": "two\nlines" }), json!({ "note": 1 }), json!({ "note": "a", "handle": "b" })];
    for body in wrong {
        let refused = berta.invites(body.clone()).await;
        assert_eq!((refused.status, refused.code()), (400, "invalid_note"), "{body}");
    }
}

#[tokio::test]
async fn a_withdrawn_invitation_ends_all_that_was_begun_with_it() {
    let world = World::new().await;
    let berta = world.browser_of("berta");
    let made = berta.invites(json!(null)).await.body;
    let (id, code) = (made["invitation"]["id"].as_str().unwrap(), code_in(made["link"].as_str().unwrap()));
    let (asked, other) = (world.browser(), world.browser());
    asked.wants_account(Some(&code), "nora@example.org").await;
    other.wants_code("anna@example.org").await;
    let withdrawn = berta.withdraws(id).await;
    assert_eq!((withdrawn.status, &withdrawn.body["invitation"]["state"]), (200, &json!("withdrawn")));
    for path in ["/api/codes/current", "/api/codes/current/resend"] {
        let method = if path.ends_with("resend") { "POST" } else { "GET" };
        assert_eq!(asked.asks(method, path, json!(null)).await.code(), "no_challenge");
    }
    assert_eq!(other.asks("GET", "/api/codes/current", json!(null)).await.status, 200);
    let gone = world.browser().asks("GET", &format!("/api/invites/{code}"), json!(null)).await;
    assert_eq!(gone.body, json!({ "valid": false, "handle": null, "address": true }));
    assert_eq!(world.browser().wants_account(Some(&code), "nora@example.org").await.code(), "invalid_invite");
    assert_eq!(berta.expects().await["places"], places(8, 0, 0, 8));
    assert_eq!(berta.withdraws(id).await.code(), "invitation_ended");
    let unknown = berta.withdraws("iv_AAAAAAAAAAAA").await;
    assert_eq!((unknown.status, unknown.code()), (404, "unknown_invitation"));
}

#[tokio::test]
async fn an_invitation_needs_a_place_and_a_server_that_takes_people() {
    let world = World::with(&[("MAX_WORKSPACES", "2")]).await;
    let berta = world.browser_of("berta");
    let first = code_in(berta.invites(json!(null)).await.body["link"].as_str().unwrap());
    world.invites(&[]).await;
    let full = berta.invites(json!(null)).await;
    assert_eq!((full.status, full.code(), &full.body["error"]["message"]), (409, "no_places_left", &json!("all 2 places are taken (MAX_WORKSPACES)")));
    let (code, out, said) = world.admin(&["invite"]).await;
    let why = "Failed: no place is left: MAX_WORKSPACES is 2, 0 are used and 2 held by open invitations. Withdraw an invitation in the page, or raise MAX_WORKSPACES";
    assert_eq!((code, out, &*said), (1, vec![], why));

    // Without boards there is nothing that runs out.
    let chat = world.again(&[("BOARDS", "off"), ("MAX_WORKSPACES", "0")]).await;
    let berta = chat.browser_of("berta");
    assert_eq!((berta.invites(json!(null)).await.status, &berta.expects().await["places"]), (201, &json!(null)));
    chat.invites(&["--handle", "olga"]).await;

    // Nobody can use one while the server takes nobody; it stays open.
    let nora = world.browser();
    nora.wants_account(Some(&first), "nora@example.org").await;
    let closed = world.again(&[("REGISTRATION", "closed")]).await;
    let berta = closed.browser_of("berta");
    assert_eq!((berta.invites(json!(null)).await.code(), &berta.expects().await["registration"]), ("registration_closed", &json!("closed")));
    for invite in [Some(&*first), None] {
        assert_eq!(closed.browser().wants_account(invite, "nora@example.org").await.code(), "registration_closed");
    }
    assert_eq!(closed.admin(&["invite"]).await.2, "Failed: invitations are switched off on this server (REGISTRATION=closed)");
    assert_eq!(berta.expects().await["invitations"].as_array().unwrap().len(), 4);
}

#[tokio::test]
async fn an_invitation_is_tried_with_five_addresses_and_ten_mails_a_day() {
    let world = World::new().await;
    let (invite, other) = (world.invites(&[]).await, world.invites(&[]).await);
    let mut client = 0;
    let mut asks = |address: String| {
        client += 1;
        let (browser, invite) = (world.browser().from(client), invite.clone());
        async move { browser.wants_account(Some(&invite), &address).await }
    };
    for person in 1..=5 {
        assert_eq!(asks(format!("person{person}@example.org")).await.status, 202);
    }
    let sixth = asks("person6@example.org".into()).await;
    assert_eq!((sixth.status, sixth.code(), &sixth.body["limit"]), (429, "too_many_codes", &json!("invitation")));
    for person in 1..=5 {
        assert_eq!(asks(format!("person{person}+again@example.org")).await.status, 202);
    }
    assert_eq!(asks("person1@example.org".into()).await.body["limit"], "invitation");
    world.later(DAY);
    assert_eq!(asks("person1@example.org".into()).await.status, 202);
    assert_eq!(asks("person6@example.org".into()).await.body["limit"], "invitation");
    assert_eq!(world.browser().from(99).wants_account(Some(&other), "person6@example.org").await.status, 202);
}

#[tokio::test]
async fn a_code_is_sent_again_only_while_the_invitation_is_open() {
    let world = World::new().await;
    let invite = world.invites(&[]).await;
    let (nora, late) = (world.browser(), world.browser());
    nora.wants_account(Some(&invite), "nora@example.org").await;
    let code = world.code_for("nora@example.org").await;
    late.wants_account(Some(&invite), "late@example.org").await;
    world.later(Duration::from_secs(30));
    assert_eq!(nora.asks("POST", "/api/codes/current/resend", json!(null)).await.body["sendsLeft"], 1);
    nora.types(&code).await;
    assert_eq!(nora.signs_up(json!({})).await.status, 201);
    let used = late.asks("POST", "/api/codes/current/resend", json!(null)).await;
    assert_eq!((used.status, used.code()), (404, "invalid_invite"));
}

#[tokio::test]
async fn whoever_joins_has_the_builder_or_not() {
    let world = World::with(&NO_MAIL).await;
    let berta = world.browser_of("berta");
    for wrong in [json!({}), json!({ "builder": "no" }), json!({ "builder": false, "more": 1 }), json!([])] {
        assert_eq!(berta.asks("PUT", NEW, wrong).await.code(), "invalid_body");
    }
    let mut joined = Vec::new();
    for (handle, builder) in [("nora", false), ("olga", true)] {
        let set = berta.asks("PUT", NEW, json!({ "builder": builder })).await;
        assert_eq!((set.status, &set.body, &set.body["builder"]), (200, &berta.expects().await, &json!(builder)));
        let (invite, browser) = (world.invites(&[]).await, world.browser());
        let person = json!({ "handle": handle, "name": handle, "password": "correct horse battery" });
        browser.asks("POST", &format!("/api/invites/{invite}/accept"), person).await;
        joined.push(browser);
    }
    for (browser, without) in joined.iter().zip([Some(&json!(true)), None]) {
        assert_eq!(browser.asks("GET", "/api/me", json!(null)).await.body.get("noBuilder"), without);
    }
}

#[tokio::test]
async fn the_pages_of_the_administrators_hear_of_every_change() {
    let world = World::with(&NO_MAIL).await;
    let heard = Arc::new(Mutex::new(0));
    let hears = Arc::clone(&heard);
    world.kit.live.watch(move |topic: &Topic, event| {
        if *topic == Topic::Operators && event.name == "invitations" {
            *hears.lock().unwrap() += 1;
        }
    });
    let news = |what: &'static str| {
        assert!(std::mem::take(&mut *heard.lock().unwrap()) > 0, "{what}");
    };
    let berta = world.browser_of("berta");
    let first = berta.invites(json!(null)).await.body;
    news("made");
    berta.withdraws(first["invitation"]["id"].as_str().unwrap()).await;
    news("withdrawn");
    berta.asks("PUT", NEW, json!({ "builder": true })).await;
    news("the builder");
    let invite = code_in(berta.invites(json!(null)).await.body["link"].as_str().unwrap());
    news("made again");
    let person = json!({ "handle": "nora", "name": "Nora", "password": "correct horse battery" });
    world.browser().asks("POST", &format!("/api/invites/{invite}/accept"), person).await;
    news("used");
    world.kit.tell(&SetupChanged { account: "1".into() });
    news("a workspace is another");
    world.kit.tell(&RemovalsChanged);
    news("a workspace waits to be removed");

    berta.invites(json!(null)).await;
    news("one that will run out");
    for (passes, times) in [(DAY * 7 - Duration::from_secs(1), 0), (Duration::from_secs(1), 1), (DAY, 0)] {
        world.later(passes);
        assert!(world.kit.work.round("invitations").await);
        assert_eq!(std::mem::take(&mut *heard.lock().unwrap()), times, "{passes:?}");
    }
    assert_eq!(berta.expects().await["invitations"][0]["state"], "expired");
}

#[tokio::test]
async fn a_link_that_was_lost_is_made_anew() {
    // Two have an account, so that the invitation holds the last place, which the new one takes over.
    let world = World::with(&[&NO_MAIL[..], &[("MAX_WORKSPACES", "1")]].concat()).await;
    let asks = async |words: &[&str]| world.admin(&[&["invite", "--handle"], words].concat()).await;
    let lost = asks(&["nora"]).await.1.remove(0);
    assert_eq!(asks(&["nora"]).await.2, "Failed: the handle \"nora\" is already taken");
    let (code, out, said) = asks(&["nora", "--anew"]).await;
    assert_eq!((code, &*said), (0, "One-time invite for the handle \"nora\", valid for 7 days. Send the link to the person."));

    let person = json!({ "handle": "nora", "name": "Nora", "password": "correct horse battery" });
    let accepts = async |link: &str| world.browser().asks("POST", &format!("/api/invites/{}/accept", code_in(link)), person.clone()).await;
    assert_eq!(accepts(&lost).await.code(), "invalid_invite");
    assert_eq!(accepts(&out[0]).await.status, 201);
    // Whoever has an account is asked for the password.
    assert_eq!(asks(&["nora", "--anew"]).await.2, "Failed: the handle \"nora\" is already taken");
}

#[tokio::test]
async fn an_operator_makes_one_on_the_server_itself() {
    let world = World::new().await;
    let (code, out, said) = world.admin(&["invite", "--note", "Nora, from work", "--handle", "Nora"]).await;
    assert_eq!((code, out.len(), &*said), (0, 1, "One-time invite for the handle \"nora\", valid for 7 days. Send the link to the person."));
    code_in(&out[0]);
    world.later(Duration::from_secs(1));
    assert_eq!(world.admin(&["invite"]).await.2, "One-time invite, valid for 7 days. Send the link to the person.");
    let list = world.browser_of("berta").expects().await["invitations"].clone();
    assert_eq!((&list[0]["madeBy"], &list[0]["handle"], &list[0]["note"]), (&json!(null), &json!("nora"), &json!("Nora, from work")));

    let long = "x".repeat(81);
    for (words, says) in [
        (vec!["--take-listed"], "--take-listed goes with --handle <handle>"),
        (vec!["--anew"], "--anew goes with --handle <handle>"),
        (vec!["--note", &long], "--note: "),
        (vec!["--note"], "--note"),
        (vec!["nora"], ""),
    ] {
        let (code, _, said) = world.admin(&[&["invite"], &words[..]].concat()).await;
        assert!(code == 2 && said.starts_with(says), "{words:?} {said}");
    }
    for (handle, says) in [
        ("anna", "Failed: the handle \"anna\" is already taken"),
        ("nora", "Failed: the handle \"nora\" is already taken"),
        ("help", "Failed: \"help\" is reserved"),
        ("a!", "Failed: \"a!\" is not a valid handle"),
    ] {
        let (code, _, said) = world.admin(&["invite", "--handle", handle]).await;
        assert!(code == 1 && said.starts_with(says), "{said}");
    }
}

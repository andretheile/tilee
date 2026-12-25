//! The first visit of whoever was invited.

use serde_json::{Value, json};
use tilee_workspaces::SetupChanged;

use crate::world::{Answered, Browser, World};

const VISIT: &str = "/api/onboarding";

impl Browser {
    async fn goes_on(&self, body: Value) -> Answered {
        self.asks("PUT", VISIT, body).await
    }
}

/// Nora, who was invited a moment ago, and her browser.
async fn invited() -> (World, Browser) {
    let world = World::new().await;
    let code = world.invites(&[]).await;
    let nora = world.browser();
    nora.wants_account(Some(&code), "nora@example.org").await;
    nora.types(&world.code_for("nora@example.org").await).await;
    assert_eq!(nora.signs_up(json!({})).await.status, 201);
    world.kit.work.settled().await;
    (world, nora)
}

#[tokio::test]
async fn whoever_was_invited_chooses_an_ai() {
    let (world, nora) = invited().await;
    let first = nora.sees(VISIT).await;
    let workspace = json!({ "state": "none", "step": null, "requestedAt": null, "since": "2026-12-24T08:00:00.123Z", "message": null });
    assert_eq!(first, json!({ "state": "agent", "agent": null, "skipped": false, "first": true, "workspace": workspace }));
    let (heard, account) = (world.hears(), world.finds::<String>("SELECT id FROM users WHERE handle = 'nora'"));
    for agent in ["codex", "claude"] {
        let chosen = nora.goes_on(json!({ "agent": agent })).await;
        assert_eq!((chosen.status, &chosen.body["onboarding"]["agent"], &chosen.body["onboarding"]["state"]), (200, &json!(agent), &json!("agent")));
    }
    for agent in [json!("opencode"), json!("cursor"), json!(42), json!(null), json!("")] {
        let refused = nora.goes_on(json!({ "agent": agent })).await;
        assert_eq!((refused.status, refused.code()), (400, "invalid_agent"), "{agent}");
    }
    for body in [json!({}), json!({ "skip": false }), json!({ "skip": "yes" }), json!({ "agent": "claude", "skip": true }), json!([]), json!("claude")] {
        let refused = nora.goes_on(body.clone()).await;
        assert_eq!((refused.status, refused.code()), (400, "invalid_body"), "{body}");
    }
    assert_eq!(nora.sees(VISIT).await["agent"], "claude");
    assert_eq!(*heard.lock().unwrap(), [format!("{account} onboarding"), format!("{account} onboarding")]);
}

#[tokio::test]
async fn it_is_over_for_whoever_goes_on_without_one() {
    let (_world, nora) = invited().await;
    nora.goes_on(json!({ "agent": "claude" })).await;
    let done = nora.goes_on(json!({ "skip": true })).await.body["onboarding"].clone();
    assert_eq!((&done["state"], &done["agent"], &done["skipped"], &done["first"]), (&json!("done"), &json!(null), &json!(true), &json!(true)));
    assert_eq!(nora.sees("/api/me").await["onboarding"], "done");
    for body in [json!({ "agent": "codex" }), json!({ "skip": true })] {
        let refused = nora.goes_on(body).await;
        assert_eq!((refused.status, refused.code()), (409, "onboarding_done"));
    }
}

#[tokio::test]
async fn other_accounts_have_none() {
    let world = World::new().await;
    let ready = json!({ "state": "ready", "step": null, "requestedAt": null, "since": null, "message": null });
    let anna = world.browser_of("anna");
    assert_eq!(anna.sees(VISIT).await, json!({ "state": "done", "agent": null, "skipped": false, "first": false, "workspace": ready }));
    assert_eq!(anna.goes_on(json!({ "agent": "claude" })).await.code(), "onboarding_done");
    let (_world, nora) = invited().await;
    nora.asks("POST", "/api/page-accounts", json!({ "handle": "garden", "name": "Garden" })).await;
    nora.acts_for("garden").await;
    let garden = nora.sees(VISIT).await;
    assert_eq!((&garden["state"], &garden["first"]), (&json!("done"), &json!(false)));
}

#[tokio::test]
async fn its_pages_hear_when_the_workspace_is_further() {
    let (world, _nora) = invited().await;
    let (heard, account) = (world.hears(), world.finds::<String>("SELECT id FROM users WHERE handle = 'nora'"));
    world.kit.tell(&SetupChanged { account: account.as_str().into() });
    world.kit.tell(&SetupChanged { account: "of nobody".into() });
    world.kit.look_at_all(|_| Ok(())).await.unwrap();
    let mut heard = heard.lock().unwrap().clone();
    // The bell is told as well, by the workspaces.
    heard.retain(|told| !told.ends_with(" notices"));
    heard.sort();
    assert_eq!(heard, [format!("{account} onboarding"), "operators invitations".into(), "operators invitations".into()]);
}

//! The first visit of whoever was invited.

use serde_json::{Value, json};
use tilee_chat::SignedIn;
use tilee_rules::agents::Agent;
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
    invited_to(World::new().await).await
}

async fn invited_to(world: World) -> (World, Browser) {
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
    assert_eq!(first, json!({ "state": "agent", "agent": null, "skipped": false, "first": true, "serverAi": [], "workspace": workspace }));
    let (heard, account) = (world.hears(), world.finds::<String>("SELECT id FROM users WHERE handle = 'nora'"));
    for agent in ["opencode", "claude"] {
        let chosen = nora.goes_on(json!({ "agent": agent })).await;
        assert_eq!((chosen.status, &chosen.body["onboarding"]["agent"], &chosen.body["onboarding"]["state"]), (200, &json!(agent), &json!("agent")));
    }
    for agent in [json!("cursor"), json!(42), json!(null), json!("")] {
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

/// A server with an AI of its own.
async fn with_an_ai() -> World {
    World::with(&[("MODEL_URL", "http://127.0.0.1:9"), ("MODEL_NAME", "org/glimmer:30b")]).await
}

#[tokio::test]
async fn the_ai_of_the_server_is_theirs_without_a_question() {
    let (world, nora) = invited_to(with_an_ai().await).await;
    let account: std::sync::Arc<str> = world.finds::<String>("SELECT id FROM users WHERE handle = 'nora'").into();
    let visit = nora.sees(VISIT).await;
    assert_eq!(
        (&visit["state"], &visit["agent"], &visit["serverAi"]),
        (&json!("agent"), &json!("server"), &json!([{ "model": "org/glimmer:30b", "on": { "is": "server" }, "stands": "there" }]))
    );
    // The visit lasts until the workspace has it.
    world.kit.tell(&SignedIn { account: account.clone(), agent: Agent::Claude, on_page: false });
    world.kit.work.settled().await;
    assert_eq!(nora.sees(VISIT).await["state"], "agent");
    world.kit.tell(&SignedIn { account, agent: Agent::Server, on_page: false });
    world.kit.work.settled().await;
    let done = nora.sees(VISIT).await;
    assert_eq!((&done["state"], &done["agent"], &done["skipped"]), (&json!("done"), &json!("server"), &json!(false)));
}

#[tokio::test]
async fn whoever_chose_another_is_not_done_with_the_ai_of_the_server() {
    let (world, nora) = invited_to(with_an_ai().await).await;
    let account: std::sync::Arc<str> = world.finds::<String>("SELECT id FROM users WHERE handle = 'nora'").into();
    let is_there = || world.kit.tell(&SignedIn { account: account.clone(), agent: Agent::Server, on_page: false });
    nora.goes_on(json!({ "agent": "claude" })).await;
    is_there();
    world.kit.work.settled().await;
    let visit = nora.sees(VISIT).await;
    assert_eq!((&visit["state"], &visit["agent"]), (&json!("agent"), &json!("claude")));
    assert_eq!(nora.goes_on(json!({ "agent": "server" })).await.body["onboarding"]["state"], "agent");
    is_there();
    world.kit.work.settled().await;
    assert_eq!(nora.sees(VISIT).await["state"], "done");
}

#[tokio::test]
async fn whom_the_ai_of_the_server_is_not_for_is_asked() {
    let (world, nora) = invited_to(with_an_ai().await).await;
    let account: std::sync::Arc<str> = world.finds::<String>("SELECT id FROM users WHERE handle = 'nora'").into();
    // The administrator keeps it to others.
    world.does("UPDATE models SET for_chosen = 1");
    let visit = nora.sees(VISIT).await;
    assert_eq!((&visit["state"], &visit["agent"], &visit["serverAi"]), (&json!("agent"), &json!(null), &json!([])));
    let refused = nora.goes_on(json!({ "agent": "server" })).await;
    assert_eq!((refused.status, refused.code()), (403, "model_not_yours"));
    // They let everybody have it, and it is there already.
    world.does("UPDATE models SET for_chosen = 0");
    let report = "INSERT INTO records (kind, id, record) VALUES ('agents-report', '', ?)";
    let there = json!({ "agents": { "server": { "installed": true, "signedIn": true } }, "at": "2026-12-24T08:00:00.000Z" }).to_string();
    world.kit.change(&account, move |own| Ok(own.db().execute(report, [there])?)).await.unwrap();
    assert_eq!(nora.sees(VISIT).await["agent"], "server");
    world.kit.work.settled().await;
    assert_eq!(nora.sees(VISIT).await["state"], "done");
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
    assert_eq!(anna.sees(VISIT).await, json!({ "state": "done", "agent": null, "skipped": false, "first": false, "serverAi": [], "workspace": ready }));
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

/// How far Nora is, and where her board is.
async fn stands(nora: &Browser) -> [Value; 3] {
    let visit = nora.sees(VISIT).await;
    [visit["state"].clone(), visit["workspace"]["state"].clone(), nora.sees("/api/me").await["workspaceMode"].clone()]
}

#[tokio::test]
async fn whoever_was_invited_to_the_chat_alone_gets_a_workspace_once_they_open_their_board() {
    let (chat, nora) = invited_to(World::with(&[("BOARDS", "off"), ("MAX_WORKSPACES", "0")]).await).await;
    // They talk, and nobody asks them for an AI of their own or makes them anything.
    let without = [json!("done"), json!("ready"), json!("hub")];
    assert_eq!(stands(&nora).await, without);
    assert_eq!(chat.finds::<String>("SELECT state FROM onboarding"), "later");

    // There are boards, and no place yet: theirs is on the hub until there is one.
    let full = chat.again(&[("MAX_WORKSPACES", "0")]).await;
    assert_eq!(stands(&full.browser_like(&nora)).await, without);
    let boards = full.again(&[]).await;
    let nora = boards.browser_like(&nora);
    assert_eq!(nora.sees("/api/me").await["workspaceMode"], "hub", "whoever only chats needs none");
    assert_eq!(stands(&nora).await, [json!("agent"), json!("none"), json!("provisioned")]);
    assert_eq!(nora.goes_on(json!({ "skip": true })).await.status, 200);
    assert_eq!(stands(&nora).await, [json!("done"), json!("none"), json!("provisioned")]);
}

#[tokio::test]
async fn a_first_visit_that_was_put_off_is_over_for_whoever_has_a_workspace_of_their_own() {
    let (chat, nora) = invited_to(World::with(&[("BOARDS", "off")]).await).await;
    let boards = chat.again(&[("WORKSPACE_MODE", "byo")]).await;
    assert_eq!(stands(&boards.browser_like(&nora)).await, [json!("done"), json!("ready"), json!("hub")]);
    boards.does("UPDATE users SET workspace_mode = 'byo' WHERE handle = 'nora'");
    let boards = boards.again(&[("WORKSPACE_MODE", "hybrid")]).await;
    let nora = boards.browser_like(&nora);
    assert_eq!(stands(&nora).await[2], "byo");
    boards.does("UPDATE users SET workspace_mode = 'hub' WHERE handle = 'nora'");
    assert_eq!(stands(&nora).await, [json!("done"), json!("ready"), json!("hub")], "they chose where their board is");
}

use serde_json::{Value, json};

use crate::world::{As, Hears, Said, World, key};

const ANNA: As = As::Person("anna");
const WORKSPACE: As = As::Workspace("anna");

fn music() -> Value {
    json!({
        "command": "./action.mjs", "hosts": ["api.example.com"], "secrets": ["TOKEN"],
        "can": { "now": { "title": "See what is playing", "reads": true }, "volume": { "title": "Change the volume", "input": { "percent": "number" } } },
    })
}

fn tile(actions: Value) -> Value {
    json!({ "title": "Music", "actions": actions })
}

impl World {
    /// Anna's tile `music` has the actions `now` and `volume`.
    async fn with_actions() -> (Self, Hears) {
        Self::with_runner(&[("music", tile(music()))]).await
    }

    async fn of_music(&self) -> Value {
        self.gets(ANNA, "/api/actions").await.ok()["tiles"][0].clone()
    }

    async fn allows(&self, digest: &Value) -> Said {
        self.asks(ANNA, "POST", "/api/widgets/music/actions/allow", json!({ "digest": digest })).await
    }

    async fn allows_what_it_sees(&self) {
        let digest = self.of_music().await["digest"].clone();
        assert_eq!(self.allows(&digest).await.ok()["stand"], "allowed");
    }

    async fn presses(&self, who: As<'_>, action: &str, input: Value) -> Said {
        self.asks(who, "POST", &format!("/api/widgets/music/actions/{action}/run"), json!({ "input": input })).await
    }

    /// The runner answers the next one, and what it was asked.
    async fn acts(&self, runner: &mut Hears, answer: Value) -> Value {
        let task = runner.task().await;
        let id = task["id"].as_str().unwrap();
        self.asks(WORKSPACE, "POST", &format!("/api/workspace/action-answers/{id}"), answer).await.ok();
        task
    }

    async fn is(&self, actions: Value) {
        self.has_tiles("anna", &[("music", tile(actions))]).await;
    }
}

#[tokio::test]
async fn a_tile_does_what_its_person_agreed_to() {
    let (world, mut runner) = World::with_actions().await;
    let shown = world.of_music().await;
    let actions = json!([{ "name": "now", "title": "See what is playing", "reads": true }, { "name": "volume", "title": "Change the volume", "reads": false }]);
    assert_eq!(
        shown,
        json!({ "widget": "music", "stand": "waiting", "digest": shown["digest"], "actions": actions, "hosts": ["api.example.com"], "secrets": ["TOKEN"] })
    );
    assert_eq!(world.presses(ANNA, "now", json!({})).await.code(), (409, "not_allowed"));
    assert_eq!(world.allows(&json!("0")).await.code(), (409, "actions_changed"));
    let mut page = world.page("anna").await;
    world.allows_what_it_sees().await;
    assert_eq!(world.told(&mut page).await, ["actions"]);

    let (answer, asked) = tokio::join!(world.presses(ANNA, "volume", json!({ "percent": 40 })), world.acts(&mut runner, json!({ "answer": { "percent": 40 } })));
    assert_eq!(answer.ok(), json!({ "answer": { "percent": 40 } }));
    let agreed = json!({ "hosts": ["api.example.com"], "secrets": ["TOKEN"], "actions": { "now": true, "volume": false } });
    assert_eq!(
        asked,
        json!({ "type": "action-run", "id": asked["id"], "widget": "music", "action": "volume", "input": { "percent": 40 }, "agreed": agreed, "ms": 10000 })
    );
    assert_eq!(world.presses(ANNA, "volume", json!({ "percent": "40" })).await.code(), (400, "invalid_input"));
    assert_eq!(world.presses(ANNA, "volume", json!({ "url": "x" })).await.code(), (400, "invalid_input"));
    assert_eq!(world.presses(ANNA, "off", json!({})).await.code(), (404, "unknown_action"));
}

#[tokio::test]
async fn nobody_else_has_it_done() {
    let (world, _runner) = World::with_actions().await;
    world.allows_what_it_sees().await;
    // Ben has no such tile, whoever's it is that he means.
    assert_eq!(world.presses(As::Person("ben"), "now", json!({})).await.code(), (404, "unknown_action"));
    for who in [WORKSPACE, As::Token("br_run_1"), As::Token("br_run_assistant")] {
        assert_eq!(world.presses(who, "now", json!({})).await.status, 403);
    }
    assert_eq!(world.presses(As::Nobody, "now", json!({})).await.status, 401);
    // An agent, which writes the tile, does not agree for its person, either.
    for path in ["/api/widgets/music/actions/allow", "/api/widgets/music/actions/off"] {
        assert_eq!(world.asks(As::Token("br_run_1"), "POST", path, json!({ "digest": "0" })).await.status, 403);
    }
}

#[tokio::test]
async fn a_person_is_asked_again_for_what_is_more() {
    let (world, _runner) = World::with_actions().await;
    world.allows_what_it_sees().await;
    let mut less = music();
    less["command"] = json!("./other.mjs");
    less["can"].as_object_mut().unwrap().remove("volume");
    world.is(less).await;
    assert_eq!(world.of_music().await["stand"], "allowed");

    let mut more = music();
    more["hosts"] = json!(["api.example.com", "example.net"]);
    more["can"]["now"]["reads"] = json!(false);
    world.is(more).await;
    let shown = world.of_music().await;
    assert_eq!((&shown["stand"], &shown["added"]), (&json!("waiting"), &json!({ "actions": ["now"], "hosts": ["example.net"], "secrets": [] })));
    assert_eq!(world.presses(ANNA, "volume", json!({})).await.code(), (409, "not_allowed"));
    world.allows_what_it_sees().await;
    assert_eq!(world.of_music().await["added"], json!({ "actions": [], "hosts": [], "secrets": [] }));

    let off = world.asks(ANNA, "POST", "/api/widgets/music/actions/off", Value::Null).await;
    assert_eq!(off.ok()["stand"], "off");
    assert_eq!(world.presses(ANNA, "now", json!({})).await.code(), (409, "not_allowed"));
    world.allows_what_it_sees().await;

    // Another tile of that name is another tile.
    world.has_tiles("anna", &[("other", json!({ "title": "Other" }))]).await;
    world.is(music()).await;
    let shown = world.of_music().await;
    assert_eq!((&shown["stand"], shown.get("added")), (&json!("waiting"), None));
}

#[tokio::test]
async fn why_it_came_to_nothing_is_said_there_and_to_the_builder() {
    let (world, mut runner) = World::with_actions().await;
    world.allows_what_it_sees().await;
    let faults = async || world.gets(ANNA, "/api/check").await.ok()["runtimeErrors"].clone();
    for (code, status, is) in [
        ("failed", 502, "action_failed"),
        ("not_startable", 502, "action_failed"),
        ("bad_answer", 502, "bad_answer"),
        ("too_slow", 504, "too_slow"),
        ("busy", 429, "busy"),
        ("not_agreed", 409, "not_allowed"),
    ] {
        let error = json!({ "error": { "code": code, "message": format!("why {code}") } });
        let failed = tokio::join!(world.presses(ANNA, "now", json!({})), world.acts(&mut runner, error)).0;
        assert_eq!(failed.code(), (status, is));
    }
    assert!(faults().await.to_string().contains("Action “now” failed: why too_slow"), "{}", faults().await);
    tokio::join!(world.presses(ANNA, "now", json!({})), world.acts(&mut runner, json!({ "answer": null }))).0.ok();
    assert_eq!(faults().await, json!([]));
}

#[tokio::test]
async fn a_workspace_that_cannot_do_it_is_not_asked() {
    let world = World::new().await;
    world.has_tiles("anna", &[("music", tile(music()))]).await;
    let stands = async || {
        let shown = world.gets(ANNA, "/api/actions").await.ok();
        (shown["available"].as_bool().unwrap(), shown["reason"].as_str().map(str::to_owned))
    };
    assert_eq!(stands().await, (false, Some("not_protected".into())));
    world.allows_what_it_sees().await;
    assert_eq!(world.presses(ANNA, "now", json!({})).await.code(), (409, "not_protected"));
    world.does("INSERT INTO separate_users (user_id, marked_at) VALUES ('anna', '2026-01-01T00:00:00.000Z')").await;
    world.asks(WORKSPACE, "PUT", "/api/workspace/secrets", json!({ "secrets": [], "publicKey": key("a"), "protected": true })).await.ok();
    assert_eq!(stands().await, (true, None));
    assert_eq!(world.presses(ANNA, "now", json!({})).await.code(), (409, "workspace_offline"));
    let _older = world.hears(As::Token("bw_anna"), "/api/workspace/triggers").await;
    assert_eq!(stands().await, (false, Some("needs_update".into())));
    assert_eq!(world.presses(ANNA, "now", json!({})).await.code(), (409, "needs_update"));
}

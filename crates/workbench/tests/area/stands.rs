use serde_json::{Value, json};
use tilee_boards::View;
use tilee_workbench::{Refreshed, Stand};

use crate::connectors::plug;
use crate::world::{As, World, key};

const ANNA: As = As::Person("anna");
const WORKSPACE: As = As::Workspace("anna");
const AT: &str = "2026-12-24T08:00:00.000Z";

impl World {
    /// How a tile of Anna's draft stands.
    async fn stands(&self, tile: &str) -> Stand {
        let draft = self.boards.board("anna", View::Draft).await.unwrap();
        self.workbench.stands("anna", &draft).await.unwrap().remove(tile).unwrap()
    }

    async fn holds(&self, tile: &str, contents: Value) {
        self.asks(ANNA, "PUT", &format!("/api/data/{tile}"), contents).await.ok();
    }
}

/// Its secrets, by their names.
fn secrets(names: &[&str]) -> Value {
    let held: Vec<_> = names.iter().map(|name| json!({ "name": name, "updatedAt": AT })).collect();
    json!({ "secrets": held, "publicKey": key("a"), "protected": true })
}

fn step(id: &str, does: &str) -> Value {
    json!({ "id": id, "title": "Do this", "does": does })
}

#[tokio::test]
async fn a_tile_stands_as_its_script_did_last() {
    let refreshed = json!({ "title": "Weather", "refresh": { "command": "./refresh.mjs", "every": "1h" } });
    let (world, _runner) = World::with_runner(&[("weather", refreshed), ("note", json!({ "title": "Note" }))]).await;
    assert_eq!(world.stands("note").await, Stand { refresh: None, setup_waits: false });
    assert_eq!(world.stands("weather").await.refresh, Some(Refreshed::default()), "it has not run yet");
    let failed = json!({ "weather": { "ok": false, "lastRun": AT, "lastSuccess": null, "nextRun": null, "message": "" } });
    world.asks(WORKSPACE, "PUT", "/api/workspace/refresh-status", json!({ "widgets": failed })).await.ok();
    assert_eq!(world.stands("weather").await, Stand { refresh: Some(Refreshed { ok: Some(false), at: Some(AT.parse().unwrap()) }), setup_waits: false });
}

#[tokio::test]
async fn its_setup_waits_until_each_step_is_done() {
    let tile = json!({
        "title": "Runs",
        "refresh": { "command": "./refresh.mjs", "every": "1h", "secrets": ["STRAVA_KEY"] },
        "connect": { "command": "./connect.mjs", "title": "Connect Strava" },
        "setup": [step("key", "secret:STRAVA_KEY"), step("signin", "connect")],
    });
    let (world, _runner) = World::with_runner(&[("runs", tile)]).await;
    let waits = async || world.stands("runs").await.setup_waits;
    assert!(waits().await);
    // The tile says which are done, and a secret that is set is done without that.
    world.holds("runs", json!({ "setup": { "signin": true } })).await;
    assert!(waits().await);
    world.asks(WORKSPACE, "PUT", "/api/workspace/secrets", secrets(&["OTHER_KEY"])).await.ok();
    assert!(waits().await);
    world.asks(WORKSPACE, "PUT", "/api/workspace/secrets", secrets(&["OTHER_KEY", "STRAVA_KEY"])).await.ok();
    assert!(!waits().await);
    world.holds("runs", json!({ "setup": "done" })).await;
    assert!(waits().await, "nothing says that they signed in");
}

#[tokio::test]
async fn a_tile_at_a_connector_has_its_secrets_there() {
    let mut tile = plug();
    tile["refresh"]["secrets"] = json!(["PLUG_KEY"]);
    tile["setup"] = json!([step("key", "secret:PLUG_KEY")]);
    let (world, _runner) = World::with_runner(&[("plug", tile)]).await;
    world.asks(WORKSPACE, "PUT", "/api/workspace/secrets", secrets(&["PLUG_KEY"])).await.ok();
    assert!(!world.stands("plug").await.setup_waits, "it has no connector to run at yet");
    let (_, token) = world.makes_connector().await;
    assert!(world.stands("plug").await.setup_waits);
    let mut there = secrets(&["PLUG_KEY"]);
    there.as_object_mut().unwrap().remove("protected");
    world.asks(As::Token(&token), "PUT", "/api/connector/secrets", there).await.ok();
    assert!(!world.stands("plug").await.setup_waits);
}

#[tokio::test]
async fn a_step_for_the_settings_of_its_project_waits_until_they_are_saved() {
    let tile = json!({ "title": "Coach", "project": "coach", "setup": [step("set", "settings")] });
    let (world, _runner) = World::with_runner(&[("coach", tile)]).await;
    let waits = async || world.stands("coach").await.setup_waits;
    assert!(waits().await, "there is no such project yet");
    // Whatever the tile says of it.
    world.holds("coach", json!({ "setup": { "set": true } })).await;

    let lock = format!("coach==1.0.0 --hash=sha256:{}\n", "a".repeat(64));
    let asked = json!({ "kind": "add", "source": "packages", "name": "coach", "package": "coach", "lock": lock, "hosts": [], "purpose": "Coaching" });
    let asked = world.asks(WORKSPACE, "POST", "/api/workspace/projects/requests", asked).await.ok();
    let id = asked["id"].as_str().unwrap();
    world.asks(ANNA, "POST", &format!("/api/projects/requests/{id}/approve"), Value::Null).await.ok();
    world.asks(WORKSPACE, "POST", &format!("/api/workspace/projects/requests/{id}/done"), json!({ "ok": true })).await.ok();
    assert!(waits().await, "its settings are not read yet");

    let reads = async |settings: Value| {
        let hash = tilee_rules::hash::Sha256::of(&lock);
        let contract = json!({ "lock": hash, "found": true, "problem": null, "settings": settings, "settingsProblem": null, "commands": null, "commandsProblem": null });
        let state = json!({ "name": "coach", "state": "ready", "commit": null, "lock": hash, "env": "python", "message": null, "contract": contract });
        world.asks(WORKSPACE, "PUT", "/api/workspace/projects/state", json!({ "projects": [state] })).await.ok();
    };
    reads(Value::Null).await;
    assert!(!waits().await, "it has none to set");
    let setting = |more: Value| json!({ "optional": [{ "env": "COACH_NAME", "type": "text", "default": "Ondrix" }, more] });
    reads(setting(json!({ "env": "COACH_HOME", "type": "text" }))).await;
    assert!(waits().await);
    let saves = async |values: Value| _ = world.asks(ANNA, "PUT", "/api/projects/coach/settings", json!({ "values": values })).await.ok();
    saves(json!({ "COACH_NAME": "Kai" })).await;
    assert!(waits().await, "one that is needed is not set");
    saves(json!({ "COACH_HOME": "Lisbon" })).await;
    assert!(!waits().await);
}

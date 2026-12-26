//! What sharing and the chat know of each other: what an assistant is told of questions, what it may read of others' notes,
//! and which run wrote a note.

use std::time::Duration;

use serde_json::{Value, json};

use crate::asks::{answers, asked};
use crate::hub::{Hub, page};
use crate::notes::{TRAIN, World};
use crate::workspace::{Folder, Workspace, note_page};

const NOTHING: Value = Value::Null;
const HOUR: Duration = Duration::from_secs(60 * 60);

/// Somebody's workspace with an agent that is signed in.
pub async fn with_agent(hub: &Hub, who: &str, workspace: &Workspace) {
    let how = json!({ "installed": true, "signedIn": true, "version": "2.1.0", "method": "subscription", "expiresAt": null, "detail": "", "internetLevels": ["off"], "separationRev": 1, "models": [] });
    let agents = json!({ "claude": how });
    hub.does(&format!("bw_{who}"), "PUT", "/api/workspace/agents", json!({ "agents": agents })).await;
    workspace.notes.lock().unwrap().asked.clear();
}

/// Somebody writes to an assistant of theirs; the answer is what the workspace is given for that.
pub async fn writes(hub: &Hub, who: &str, workspace: &Workspace, conversation: &str) -> Value {
    hub.does(who, "POST", "/api/chat/messages", json!({ "text": "What is new?", "conversation": conversation })).await;
    workspace.notes.lock().unwrap().asked.pop().unwrap()
}

pub async fn ends(hub: &Hub, who: &str, run: &Value) {
    let path = format!("/api/workspace/runs/{}/events", run["run"].as_str().unwrap());
    hub.does(&format!("bw_{who}"), "POST", &path, json!({ "events": [{ "type": "end", "ok": true, "text": "Fine." }] })).await;
}

#[tokio::test]
async fn an_assistant_is_told_once_what_came_of_questions() {
    let hub = Hub::with_chat().await;
    let tiles = [("rides", json!({ "version": 1, "title": "Rides", "people": true })), ("plain", page("Plain"))];
    hub.works_on("anna", tiles.clone(), &[]).await;
    hub.publishes("anna", tiles).await;
    for tile in ["rides", "plain"] {
        hub.gives(tile, "ben", "view").await;
    }
    let workspace = Workspace::opens(&hub, "anna", Folder::of(&[])).await;
    with_agent(&hub, "anna", &workspace).await;
    for (text, tile) in [("First?", "rides"), ("Second?", "plain")] {
        let id = asked(&hub, "anna", &["ben"], json!({ "text": text, "widget": tile })).await;
        hub.later(HOUR);
        answers(&hub, "ben", &id, 0).await;
    }
    let closed = asked(&hub, "anna", &["ben"], json!({ "text": "Never mind?" })).await;
    hub.does("anna", "POST", &format!("/api/asks/{closed}/close"), NOTHING).await;

    let run = writes(&hub, "anna", &workspace, "assistant").await;
    let prompt = run["prompt"].as_str().unwrap();
    let at = |said: &str| prompt.find(said).unwrap_or_else(|| panic!("{said} is missing: {prompt}"));
    assert!(at("Ben said yes: First?") < at("Ben said yes: Second?"));
    assert!(prompt.contains("Rides") && prompt.contains("Plain") && !prompt.contains("Never mind?"), "{prompt}");
    ends(&hub, "anna", &run).await;
    hub.later(HOUR);
    let again = writes(&hub, "anna", &workspace, "assistant").await;
    assert!(!again["prompt"].as_str().unwrap().contains("Ben said"), "{again}");
    ends(&hub, "anna", &again).await;

    // In the chat about a tile it is told of those about that one.
    hub.does("anna", "POST", "/api/chat/tiles", json!({ "widget": "plain" })).await;
    let of_plain = writes(&hub, "anna", &workspace, "assistant:plain").await;
    let prompt = of_plain["prompt"].as_str().unwrap();
    assert!(prompt.contains("Second?") && !prompt.contains("First?"), "{prompt}");
}

#[tokio::test]
async fn the_assistant_reads_what_others_show_in_the_chat_of_the_board_alone() {
    let world = World::on(Hub::with_chat().await).await;
    let hub = &world.hub;
    world.show("ben", &[TRAIN]).await;
    world.says("ben", "look").await;
    let shown = world.shown("ben").await["from"].clone();
    assert_eq!(shown.as_array().unwrap().len(), 1);
    hub.works_on("ben", [("mine", page("Mine"))], &[]).await;
    let workspace = Workspace::opens(hub, "ben", Folder::of(&[])).await;
    with_agent(hub, "ben", &workspace).await;
    hub.does("ben", "POST", "/api/chat/tiles", json!({ "widget": "mine" })).await;

    let path = "/api/workspace/shown-notes";
    let run = writes(hub, "ben", &workspace, "assistant").await;
    let token = run["runToken"].as_str().unwrap();
    assert_eq!(hub.does(token, "GET", path, NOTHING).await, json!({ "from": shown }));
    ends(hub, "ben", &run).await;
    let run = writes(hub, "ben", &workspace, "assistant:mine").await;
    assert_eq!(hub.refuses(run["runToken"].as_str().unwrap(), "GET", path, NOTHING).await, "403 board_chat_only");
    ends(hub, "ben", &run).await;
    let run = writes(hub, "ben", &workspace, "builder").await;
    assert_eq!(hub.refuses(run["runToken"].as_str().unwrap(), "GET", path, NOTHING).await, "403 token_not_allowed");
    assert_eq!(hub.refuses("bw_ben", "GET", path, NOTHING).await, "403 board_chat_only");
}

#[tokio::test]
async fn a_page_says_who_wrote_what() {
    let world = World::on(Hub::with_chat().await).await;
    let hub = &world.hub;
    with_agent(hub, "anna", &world.anna).await;
    let run = writes(hub, "anna", &world.anna, "assistant").await;
    let mark = &run["run"].as_str().unwrap()["run_".len()..][..8];
    let by_run = format!("2026-12-01: Ten kilometres. <!-- f-runs0001 tile:todo {mark} -->");
    world.anna.has("runs.md", &note_page("p-runs0001", "Runs", "", &[&by_run, "2026-12-02: Shoes are old. <!-- f-shoes001 you -->"]));
    let other = async || {
        let page = world.page("runs.md").await;
        (json!([page["page"]["others"], page["page"]["parts"][0]["fact"]["other"]]), page["runs"].clone())
    };
    let (others, runs) = other().await;
    assert_eq!((others, runs.as_object().unwrap().len()), (json!([0, false]), 1));
    assert_eq!((&runs[mark]["conversation"], &runs[mark]["message"], &runs[mark]["routine"]), (&json!("assistant"), &NOTHING, &NOTHING));

    // What a tile says that others may change is not her own word.
    hub.publishes("anna", [("todo", page("TODO"))]).await;
    hub.gives("todo", "ben", "edit").await;
    assert_eq!(other().await, (json!([1, true]), runs));
    hub.does("anna", "POST", "/api/notes/list", json!({ "set": null })).await;
    let asked = world.anna.notes.lock().unwrap().asked.clone();
    assert_eq!(asked.iter().rev().find(|asked| asked["type"] == "notes-list").unwrap()["theirs"], json!(["todo"]));
}

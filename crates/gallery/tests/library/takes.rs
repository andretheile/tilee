//! Taking a tile of the library, in a workspace and on a board that the hub keeps.

use serde_json::{Value, json};
use tilee_rules::hash::sha256;

use crate::hub::{Copy, Hub, OwnIdea};

const TODO: &str = "/api/library/st_todo/take";
const IDEA: &str = "gi_product_runs";
/// What the assistant is to do for the idea.
const PLAYBOOK: &str = "# Runs\n\nAdd a run when I tell you of one.\n";

/// A copy with a script that fetches something every hour.
fn with_script(title: &str) -> Copy {
    let manifest = json!({ "version": 1, "title": title, "description": "Counts", "size": { "w": 4, "h": 3 }, "refresh": { "command": "./refresh.py", "every": "1h" } });
    Copy::of(title).with("widget.json", &manifest.to_string()).with("refresh.py", "#!/usr/bin/env python3\nprint('{}')\n")
}

/// The files that a workspace is asked to write, and its `widget.json`.
fn written(asked: &Value) -> (Vec<&str>, Value) {
    let files = asked["files"].as_array().unwrap();
    let manifest = files.iter().find(|file| file["path"] == "widget.json").unwrap()["content"].as_str().unwrap();
    (files.iter().map(|file| file["path"].as_str().unwrap()).collect(), serde_json::from_str(manifest).unwrap())
}

async fn taken(hub: &Hub, id: &str) -> Value {
    hub.gets("anna", &format!("/api/library/{id}")).await["taken"].clone()
}

#[tokio::test]
async fn a_workspace_gets_a_copy_that_says_where_it_is_from() {
    let hub = Hub::new().await;
    let id = hub.offers("anna", "runs", &Copy::of("Runs").with("playbook.md", PLAYBOOK)).await;
    let (mut runner, mut page) = (hub.runner("ben").await, hub.page("ben").await);
    page.heard().await;
    let hash = hub.gets("ben", &format!("/api/library/{id}")).await["hash"].clone();
    let asked = hub.takes(&mut runner, &id, json!({ "version": 1, "hash": hash })).await;
    assert_eq!(
        (&asked["entry"], &asked["version"], &asked["title"], &asked["name"], &asked["place"], &asked["avoid"]),
        (&json!(id), &json!(1), &json!("Runs"), &json!("runs"), &json!(true), &json!([]))
    );
    // Neither what the gallery shows it with, nor instructions that nobody but its maker looked at.
    let (files, manifest) = written(&asked);
    assert_eq!((files, asked.get("playbook")), (vec!["index.html", "widget.json"], None));
    assert_eq!(manifest["from"], json!({ "entry": id, "version": 1, "by": "Anna", "hash": hash }));
    assert_eq!((page.heard().await, taken(&hub, &id).await), (vec!["trigger".to_owned()], json!(1)));

    // Its owner may take it too, which nobody counts, and call it otherwise.
    let mut annas = hub.runner("anna").await;
    let asked = hub.takes(&mut annas, &id, json!({ "version": 1, "as": "mine", "place": false })).await;
    assert_eq!((&asked["name"], &asked["place"], taken(&hub, &id).await), (&json!("mine"), &json!(false), json!(1)));
    let starter = hub.takes(&mut runner, "st_todo", json!({ "version": 1 })).await;
    let (_, manifest) = written(&starter);
    assert_eq!((&manifest["from"]["by"], &manifest["en"]["title"], &manifest["de"]["title"]), (&json!("Tilee"), &json!("To-do"), &json!("Aufgaben")));
    assert_eq!(taken(&hub, "st_todo").await, 1);
}

#[tokio::test]
async fn nothing_is_taken_that_its_person_did_not_see() {
    let hub = Hub::new().await;
    let id = hub.offers("anna", "runs", &with_script("Runs")).await;
    let path = format!("/api/library/{id}/take");
    let refused = async |body: Value| hub.refuses("ben", "POST", &path, body).await;
    let mut runner = hub.runner("ben").await;
    assert_eq!(refused(json!({ "version": 1 })).await, "409 script_not_seen");
    assert_eq!(refused(json!({ "version": 1, "script": "seen", "hash": "0".repeat(64) })).await, "409 changed");
    // Whoever saw another version is shown the one of now.
    let (status, answer) = hub.asks("ben", "POST", &path, json!({ "version": 2, "script": "seen" })).await;
    assert_eq!((status, &answer["error"]["code"], &answer["entry"]["version"]), (409, &json!("changed"), &json!(1)));
    assert_eq!(answer["entry"]["files"], hub.gets("ben", &format!("/api/library/{id}")).await["files"]);

    for wrong in [json!({}), json!({ "version": 1, "as": "Not A Name" }), json!({ "version": 1, "script": "yes" }), json!({ "version": 1, "playbook": "maybe" })] {
        assert_eq!(refused(wrong.clone()).await.split(' ').next(), Some("400"), "{wrong}");
    }
    for unknown in ["st_nothing", "le_aaaaaaaaaaaa", "gi_product_nothing", "no-id"] {
        assert_eq!(hub.refuses("ben", "POST", &format!("/api/library/{unknown}/take"), json!({ "version": 1 })).await, "404 unknown_entry", "{unknown}");
    }
    assert_eq!(hub.refuses("rt_builder", "POST", &path, json!({ "version": 1, "script": "seen" })).await, "403 token_not_allowed");
    assert!(runner.is_idle().await);
    // It is theirs, or they saw it.
    let mut annas = hub.runner("anna").await;
    hub.takes(&mut annas, &id, json!({ "version": 1 })).await;
    assert_eq!(written(&hub.takes(&mut runner, &id, json!({ "version": 1, "script": "seen" })).await).0, ["index.html", "refresh.py", "widget.json"]);
}

#[tokio::test]
async fn an_account_takes_one_thing_at_a_time_and_so_much_in_an_hour() {
    let hub = Hub::new().await;
    // One that is not there now is not waited for.
    assert_eq!(hub.refuses("ben", "POST", TODO, json!({ "version": 1 })).await, "409 workspace_offline");
    let mut runner = hub.runner("ben").await;
    assert_eq!(hub.asks("ben", "POST", TODO, json!({ "version": 1 })).await.0, 202);
    let first = runner.asked("library-take").await;
    assert_eq!(hub.refuses("ben", "POST", "/api/library/st_meters/take", json!({ "version": 1 })).await, "409 take_pending");
    let is_taking = || [("ben", "st_todo"), ("ben", "st_meters"), ("anna", "st_todo")].map(|(who, entry)| hub.gallery.is_taking(who, entry));
    assert_eq!(is_taking(), [true, false, false]);
    // What did not come is not counted as taken, and the next may be.
    runner.says(&first, json!({ "ok": false, "message": "there is no room" })).await;
    hub.until(async || !is_taking()[0]).await;
    hub.takes(&mut runner, "st_todo", json!({ "version": 1 })).await;
    assert_eq!(taken(&hub, "st_todo").await, 1);

    hub.sql("WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 58) INSERT INTO library_log SELECT 'ben', 'take', '2026-12-24T12:00:00.000Z' FROM n").await;
    assert_eq!(hub.refuses("ben", "POST", TODO, json!({ "version": 1 })).await, "429 too_many_takes");
    hub.clock.move_by(60 * 60 * 1000 + 1);
    hub.takes(&mut runner, "st_todo", json!({ "version": 1 })).await;
}

#[tokio::test]
async fn a_board_on_the_hub_has_the_tile_at_once() {
    let hub = Hub::new().await;
    let (plain, script) = (hub.offers("anna", "runs", &Copy::of("Runs")).await, hub.offers("anna", "sync", &with_script("Sync")).await);
    hub.keeps_board_of("ben").await;
    let (status, answer) = hub.asks("ben", "POST", &format!("/api/library/{plain}/take"), json!({ "version": 1 })).await;
    assert_eq!((status, taken(&hub, &plain).await), (202, json!(1)), "{answer}");
    // The page reads it as `TakeResponse`.
    let outcome = json!({ "id": answer["trigger"], "type": "library-take", "ok": true, "message": answer["outcome"]["message"], "entry": plain, "widget": "runs" });
    assert!(answer["trigger"].is_string() && answer["outcome"]["message"].is_string() && answer["outcome"] == outcome, "{answer}");
    let board = hub.gets("ben", "/api/board?view=draft").await;
    assert_eq!((&board["widgets"]["runs"]["manifest"]["title"], board["board"]["pinned"][0]["widget"].as_str()), (&json!("Runs"), Some("runs")));
    assert_eq!(hub.gets("ben", &format!("/api/library/{plain}")).await["onBoard"][0]["widget"], "runs");
    // Nothing runs a script there, and nothing sets up a project.
    for id in [&*script, "gi_product_garmin-coach"] {
        assert_eq!(hub.refuses("ben", "POST", &format!("/api/library/{id}/take"), json!({ "version": 1, "script": "seen" })).await, "409 needs_workspace", "{id}");
    }
}

#[tokio::test]
async fn the_assistant_follows_instructions_only_when_their_person_says_so() {
    let hub = Hub::with(OwnIdea::new(1, &[("playbook.md", PLAYBOOK)]).path()).await;
    let mut runner = hub.runner("ben").await;
    let sha = sha256(PLAYBOOK);
    assert_eq!(hub.gets("ben", &format!("/api/library/{IDEA}")).await["instructions"], json!({ "text": PLAYBOOK, "sha256": sha }));
    let refused = async |body: Value| hub.refuses("ben", "POST", &format!("/api/library/{IDEA}/take"), body).await;
    assert_eq!(refused(json!({ "version": 1 })).await, "409 playbook_not_seen");
    assert_eq!(refused(json!({ "version": 1, "playbook": "0".repeat(64) })).await, "409 changed");
    let kept = async |tile: &str| {
        let (chat, tile) = (hub.chat.clone(), tile.to_owned());
        hub.kit.look_at_all(move |everyone| chat.playbook_of(everyone, "ben", &tile)).await.unwrap()
    };
    let yes = hub.takes(&mut runner, IDEA, json!({ "version": 1, "playbook": sha })).await;
    assert_eq!((&yes["playbook"], written(&yes).0), (&json!({ "text": PLAYBOOK, "sha256": sha }), vec!["index.html", "widget.json"]));
    let playbook = kept("runs").await;
    assert_eq!((playbook.from.map(|from| (from.idea, from.version, from.text)), playbook.off), (Some((IDEA.into(), 1, PLAYBOOK.into())), None));
    // Whoever says no has them, to be switched on.
    let no = hub.takes(&mut runner, IDEA, json!({ "version": 1, "playbook": "no", "as": "walks" })).await;
    assert_eq!(no.get("playbook"), None);
    let playbook = kept("walks").await;
    assert!(playbook.from.is_some() && playbook.off == Some((PLAYBOOK.into(), sha)));
    assert_eq!(taken(&hub, IDEA).await, 2);
}

#[tokio::test]
async fn an_idea_is_judged_once_more_before_it_is_taken() {
    let hub = Hub::with(OwnIdea::new(1, &[]).path()).await;
    let mut runner = hub.runner("ben").await;
    let path = format!("/api/library/{IDEA}/take");
    // It was listed by rules that let this pass.
    hub.sql("UPDATE gallery_ideas SET files = replace(files, 'data.runs)', 'data.runs); new WebSocket(''wss://runs.example.org'')')").await;
    let (status, answer) = hub.asks("ben", "POST", &path, json!({ "version": 1 })).await;
    assert_eq!((status, &answer["error"]["code"], &answer["problems"][0]["file"]), (422, &json!("entry_refused"), &json!("index.html")), "{answer}");
    assert_eq!(hub.refuses("ben", "POST", &path, json!({ "version": 1 })).await, "404 unknown_entry");
    assert!(runner.is_idle().await);
}

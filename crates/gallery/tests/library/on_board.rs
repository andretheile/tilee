//! What a person learns of the tiles they took: that there is something new, on the board, on the card and in the list.

use serde_json::{Value, json};

use crate::hub::{Copy, Hub};

/// The manifest of a tile that was taken from an entry in this version.
fn taken(entry: &str, version: u32) -> Value {
    json!({ "version": 1, "title": "My runs", "from": { "entry": entry, "version": version, "by": "Anna", "hash": "0".repeat(64) } })
}

#[tokio::test]
async fn a_newer_version_is_told_on_the_board_on_the_card_and_in_the_list() {
    let hub = Hub::new().await;
    let id = hub.offers("anna", "runs", &Copy::of("Runs")).await;
    let hash = hub.gets("ben", "/api/library/st_todo").await["hash"].clone();
    let todo = json!({ "version": 1, "title": "To-do", "from": { "entry": "st_todo", "version": 1, "by": "Tilee", "hash": hash } });
    hub.has_board("ben", &[("runs", taken(&id, 1)), ("todo", todo), ("own", json!({ "version": 1, "title": "Own" }))]).await;
    let update = async |tile: &str, view: &str| hub.gets("ben", &format!("/api/board?view={view}")).await["widgets"][tile]["update"].clone();
    assert_eq!((update("runs", "draft").await, hub.news("ben").await), (Value::Null, vec![]));
    let card = async |id: &str| hub.gets("ben", &format!("/api/library/{id}")).await["onBoard"].clone();
    assert_eq!(card(&id).await, json!([{ "widget": "runs", "title": "My runs", "version": 1, "newer": false }]));
    assert_eq!(card("st_todo").await, json!([{ "widget": "todo", "title": "To-do", "version": null, "newer": false }]));

    let mut page = hub.page("ben").await;
    page.heard().await;
    hub.offers("anna", "runs", &Copy::of("Walks")).await;
    assert_eq!(page.heard().await, ["library", "notices"]);
    assert_eq!((update("runs", "draft").await, update("runs", "published").await, update("own", "draft").await), (json!({ "to": 2 }), Value::Null, Value::Null));
    assert_eq!(card(&id).await[0]["newer"], true);
    let news = hub.news("ben").await;
    assert_eq!(
        (&news[0]["key"], &news[0]["tile"], &news[0]["to"]),
        (&json!(format!("update:runs:{id}:v2")), &json!({ "widget": "runs", "title": "My runs" }), &json!(2)),
        "{news:?}"
    );
    // Whoever took nothing of it hears only that the library is another one.
    let mut page = hub.page("anna").await;
    page.heard().await;
    hub.offers("ben", "own", &Copy::of("Own")).await;
    assert!(!page.heard().await.is_empty());
}

#[tokio::test]
async fn a_starter_is_newer_when_its_files_are_others() {
    let hub = Hub::new().await;
    hub.has_board("ben", &[("todo", taken("st_todo", 1))]).await;
    assert_eq!(hub.gets("ben", "/api/board?view=draft").await["widgets"]["todo"]["update"], json!({ "to": null }));
    assert_eq!(hub.news("ben").await[0]["key"], "update:todo:st_todo:0000000000000000");
    // Nobody is told of what nobody may have.
    hub.sql("INSERT INTO library_starters (name, hidden_at) VALUES ('todo', '2026-12-24T12:00:00.000Z')").await;
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    assert_eq!(hub.gets("ben", "/api/board?view=draft").await["widgets"]["todo"].get("update"), None);
}

#[tokio::test]
async fn a_copy_that_is_ready_waits_in_its_owners_list_until_it_is_offered() {
    let hub = Hub::new().await;
    hub.has_board("anna", &[("runs", json!({ "version": 1, "title": "Runs" }))]).await;
    let mut page = hub.page("anna").await;
    page.heard().await;
    hub.brings("anna", "runs", &Copy::of("Runs")).await;
    assert_eq!(page.heard().await, ["offers", "notices"]);
    let news = hub.news("anna").await;
    assert_eq!(
        (news.len(), &news[0]["kind"], &news[0]["tile"]["widget"], &news[0]["at"]),
        (1, &json!("copy-ready"), &json!("runs"), &json!("2026-12-24T12:00:00.000Z")),
        "{news:?}"
    );
    // The same again is nothing new.
    hub.brings("anna", "runs", &Copy::of("Runs")).await;
    assert_eq!(page.heard().await, Vec::<String>::new());
    hub.clock.move_by(1000);
    hub.offers("anna", "runs", &Copy::of("Runs")).await;
    assert_eq!(hub.news("anna").await, Vec::<Value>::new());
}

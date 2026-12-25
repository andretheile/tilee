//! The tile that everybody has: who gets it unasked, and that they get it once.

use serde_json::{Value, json};

use crate::hub::{Hub, Runner};

const DAY: i64 = 24 * 60 * 60 * 1000;

fn own() -> (&'static str, Value) {
    ("own", json!({ "version": 1, "title": "Own" }))
}

/// Ben has been here since the first of the year.
async fn since_january() -> Hub {
    let hub = Hub::new().await;
    hub.sql("UPDATE users SET created_at = '2026-01-01T00:00:00.000Z' WHERE id = 'ben'").await;
    hub
}

/// Ben's board with a tile of his own, and with what his workspace was asked for.
async fn has_with(hub: &Hub, asked: &Value) {
    let files = asked["files"].as_array().unwrap();
    let manifest = files.iter().find(|file| file["path"] == "widget.json").unwrap()["content"].as_str().unwrap();
    hub.has_board("ben", &[own(), (asked["name"].as_str().unwrap(), serde_json::from_str(manifest).unwrap())]).await;
}

/// Whether Ben's workspace is asked for nothing when he opens his page.
async fn gets_nothing(hub: &Hub, runner: &mut Runner<'_>) -> bool {
    hub.page("ben").await.heard().await;
    runner.is_idle().await
}

#[tokio::test]
async fn whoever_has_a_board_gets_it_once_and_is_told() {
    let hub = since_january().await;
    hub.has_board("ben", &[own()]).await;
    let mut runner = hub.runner("ben").await;
    let mut page = hub.page("ben").await;
    let asked = runner.asked("library-take").await;
    assert_eq!((&asked["entry"], &asked["name"], &asked["place"]), (&json!("st_notebook"), &json!("notebook"), &json!(true)));
    // Another page of his does not ask for it again.
    assert!(gets_nothing(&hub, &mut runner).await);
    has_with(&hub, &asked).await;
    page.heard().await;
    runner.says(&asked, json!({ "ok": true, "widget": "notebook" })).await;
    hub.until(async || page.heard().await.contains(&"notices".to_owned())).await;
    let news = hub.news("ben").await;
    assert_eq!(
        (news.len(), &news[0]["kind"], &news[0]["key"], &news[0]["tile"]["widget"], &news[0]["at"]),
        (1, &json!("given"), &json!("given:st_notebook"), &json!("notebook"), &json!("2026-12-24T12:00:00.000Z")),
        "{news:?}"
    );
    // He did not take it, which is what the gallery counts.
    assert_eq!(hub.gets("ben", "/api/library/st_notebook").await["taken"], 0);
    assert!(gets_nothing(&hub, &mut runner).await);

    // Off the board it stays off, and nobody speaks of it any more.
    hub.has_board("ben", &[own()]).await;
    assert_eq!(hub.news("ben").await, Vec::<Value>::new());
    assert!(gets_nothing(&hub, &mut runner).await);
    has_with(&hub, &asked).await;
    hub.clock.move_by(31 * DAY);
    assert_eq!(hub.news("ben").await, Vec::<Value>::new());
    assert_eq!(hub.warned(), Vec::<String>::new());
}

#[tokio::test]
async fn what_does_not_come_is_given_at_the_next_visit() {
    let hub = since_january().await;
    hub.has_board("ben", &[own()]).await;
    // Nobody waits for a workspace that is away.
    hub.page("ben").await.heard().await;
    let mut runner = hub.runner("ben").await;
    let _page = hub.page("ben").await;
    let asked = runner.asked("library-take").await;
    runner.says(&asked, json!({ "ok": false, "message": "the disk is full" })).await;
    hub.settles().await;
    let _again = hub.page("ben").await;
    assert_eq!(runner.asked("library-take").await["entry"], "st_notebook");
    assert_eq!(hub.warned(), Vec::<String>::new());
}

#[tokio::test]
async fn a_board_that_the_hub_keeps_has_it_at_once() {
    let hub = since_january().await;
    hub.keeps_board_of("ben").await;
    assert_eq!(hub.asks("ben", "POST", "/api/library/st_todo/take", json!({ "version": 1 })).await.0, 202);
    hub.page("ben").await.heard().await;
    let board = hub.gets("ben", "/api/board?view=published").await;
    let tiles = || board["board"]["pinned"].as_array().unwrap().iter().map(|entry| entry["widget"].as_str().unwrap());
    assert_eq!(tiles().collect::<Vec<_>>(), ["todo", "notebook"]);
    assert_eq!(hub.news("ben").await[0]["kind"], "given");
}

#[tokio::test]
async fn whoever_begins_a_board_is_not_given_it() {
    // Their first tiles are suggested, and this one among them.
    let hub = since_january().await;
    let mut runner = hub.runner("ben").await;
    assert!(gets_nothing(&hub, &mut runner).await);
    hub.has_board("ben", &[own()]).await;
    hub.clock.move_by(31 * DAY);
    assert!(gets_nothing(&hub, &mut runner).await);

    // Also when no page of theirs was seen while it was empty: not on their first day.
    let hub = Hub::new().await;
    hub.has_board("anna", &[own()]).await;
    let mut annas = hub.runner("anna").await;
    hub.page("anna").await.heard().await;
    assert!(annas.is_idle().await);
    hub.clock.move_by(DAY);
    let _page = hub.page("anna").await;
    assert_eq!(annas.asked("library-take").await["entry"], "st_notebook");
}

#[tokio::test]
async fn whoever_has_it_already_gets_no_second_one() {
    // It may be the one of the product's gallery.
    for entry in ["st_notebook", "gi_product_notebook"] {
        let hub = since_january().await;
        let from = json!({ "entry": entry, "version": 1, "by": "Tilee", "hash": "0".repeat(64) });
        hub.has_board("ben", &[("diary", json!({ "version": 1, "title": "Diary", "from": from }))]).await;
        let mut runner = hub.runner("ben").await;
        assert!(gets_nothing(&hub, &mut runner).await, "{entry}");
        // Not when it is gone either.
        hub.has_board("ben", &[own()]).await;
        assert!(gets_nothing(&hub, &mut runner).await, "{entry}");
        assert!(hub.news("ben").await.iter().all(|notice| notice["kind"] != "given"), "{entry}");
    }
}

#[tokio::test]
async fn a_public_page_is_no_place_for_somebodys_notes() {
    let hub = since_january().await;
    hub.has_board("ben", &[own()]).await;
    let mut runner = hub.runner("ben").await;
    hub.sql(
        "UPDATE users SET kind = 'page' WHERE id = 'ben';
         INSERT INTO page_managers (account_id, manager_id, added_at) VALUES ('ben', 'anna', '2026-01-01T00:00:00.000Z');
         UPDATE sessions SET acting_as = 'ben' WHERE user_id = 'anna';",
    )
    .await;
    hub.page("anna").await;
    hub.settles().await;
    assert!(runner.is_idle().await);
}

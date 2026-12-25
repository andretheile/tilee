//! What tiles hold, in an account's archive.

use serde_json::{Map, Value, json};
use tilee_boards::origins::{self, Origin};
use tilee_kit::archive::{How, With};
use tilee_kit::{Answer, Time};

use crate::hub::{Hub, TODO};

const THEN: &str = "2026-02-01T00:00:00.000Z";

/// An archive in which tiles hold this, as they did then.
fn file(tiles: &[(&str, &str)]) -> Map<String, Value> {
    let data: Vec<_> = tiles.iter().map(|(tile, json)| json!({ "widget": tile, "json": json, "updatedAt": THEN, "bySelf": true, "goneSince": null })).collect();
    Map::from_iter([("widgetData".to_owned(), data.into())])
}

impl Hub {
    async fn archive(&self, account: &str) -> Map<String, Value> {
        tilee_boards::archive().take(&self.kit, account, With::default()).await.unwrap().write().unwrap()
    }

    /// Puts an archive into Anna's account, and answers what the script that reads it is told.
    async fn takes_in(&self, file: Map<String, Value>, is_restore: bool, keep_since: Option<Time>) -> Answer<Vec<(&'static str, Value)>> {
        let read = tilee_boards::archive().read(file).unwrap();
        let (judged, how) = (read.clone(), How::new(&self.kit, "anna".into(), is_restore, With::default(), keep_since));
        let how = self.kit.look_at_all(move |everyone| Ok((judged.says(everyone, &how)?, how).1)).await?;
        read.put(&self.kit, how).await
    }
}

#[tokio::test]
async fn it_has_what_the_tiles_hold_now() {
    let hub = Hub::with_people().await;
    hub.has_tiles("anna", &["todo", "plan"]);
    let written = hub.puts("anna", &json!({ "b": 1, "a": "secret" })).await;
    hub.puts("br_chat", &json!([1])).await;
    assert_eq!(hub.asks("anna", "PUT", "/api/data/plan", "2").await.0, 200);
    let archive = hub.archive("anna").await;
    let [plan, todo] = archive["widgetData"].as_array().unwrap().as_slice() else { panic!() };
    assert_eq!((&plan["widget"], &plan["json"], &plan["bySelf"], &plan["goneSince"]), (&json!("plan"), &json!("2"), &json!(true), &Value::Null));
    assert_eq!((&todo["json"], &todo["bySelf"]), (&json!("[1]"), &json!(false)));
    assert!(todo["updatedAt"].as_str().unwrap() > written.as_str());
    // Nothing of what was there before.
    assert!(!Value::from(archive).to_string().contains("secret"));

    let about = tilee_boards::archive().take(&hub.kit, "anna", With::default()).await.unwrap().about(With::default(), hub.clock.now());
    assert!(about.is_content);
    assert_eq!(about.counts, [("widgetData", json!(2)), ("dataBytes", json!(4 + 2 * 100))]);
}

#[tokio::test]
async fn it_comes_in_the_place_of_what_the_tiles_held() {
    let hub = Hub::with_people().await;
    hub.has_tiles("anna", &["todo", "plan"]);
    hub.puts("bw_1", &json!("old")).await;
    let old = hub.asks("anna", "PUT", "/api/data/plan", "\"old\"").await.1["updatedAt"].clone();
    let restored = hub.takes_in(file(&[("todo", "1")]), true, None).await.unwrap();
    assert_eq!(restored, [("keptNewer", json!([]))]);
    assert_eq!(hub.asks("anna", "GET", TODO, "").await.1, json!({ "data": 1, "updatedAt": THEN, "by": { "id": "anna", "name": "Anna" } }));
    assert_eq!(hub.asks("anna", "GET", "/api/data/plan", "").await.1["data"], Value::Null);
    assert_eq!(hub.asks("anna", "GET", "/api/widgets/todo/contents", "").await.1["earlier"], json!([]));

    // What the workspace wrote since the import began is newer.
    hub.puts("bw_1", &json!("new")).await;
    let since = old.as_str().unwrap().parse().unwrap();
    let told = hub.takes_in(file(&[("todo", "1"), ("plan", "2")]), true, Some(since)).await.unwrap();
    assert_eq!(told, [("keptNewer", json!(["todo"]))]);
    assert_eq!(hub.asks("anna", "GET", TODO, "").await.1["data"], "new");
    assert_eq!(hub.asks("anna", "GET", "/api/data/plan", "").await.1["data"], 2);
}

#[tokio::test]
async fn it_does_not_come_in_over_the_storage_of_an_account() {
    let hub = Hub::with_people().await;
    hub.has_tiles("anna", &["todo"]);
    hub.puts("anna", &json!(1)).await;
    let large = json!("x".repeat(600_000)).to_string();
    let refused = hub.takes_in(file(&[("todo", &large), ("plan", &large)]), true, None).await.unwrap_err();
    assert_eq!(format!("{refused:#}"), "the archive's stored widget data (1200204 bytes) exceeds this server's data limit (1048576 bytes, DATA_LIMIT_MB)");
    assert_eq!(hub.asks("anna", "GET", TODO, "").await.1["data"], 1);
}

#[tokio::test]
async fn where_a_tile_is_from_is_known_only_of_the_board_that_was_there() {
    let hub = Hub::with_people().await;
    let noted = async || hub.kit.look_at_all(|everyone| Ok(everyone.db().query_one("SELECT count(*) FROM widget_origins", [], |row| row.get::<_, i64>(0))?)).await.unwrap();
    let note = |everyone: &tilee_kit::Everyone<'_>| origins::note(everyone, "anna", &"todo".try_into().unwrap(), &Origin::Starter { entry: "st_todo".into() });
    hub.kit.change_all(note).await.unwrap();
    hub.takes_in(file(&[]), true, None).await.unwrap();
    assert_eq!(noted().await, 1);
    hub.takes_in(file(&[]), false, None).await.unwrap();
    assert_eq!(noted().await, 0);
}

#[test]
fn what_no_hub_has_written_is_refused() {
    let why = |file: Map<String, Value>| tilee_boards::archive().read(file).err().unwrap();
    assert_eq!(why(file(&[("todo", "1"), ("No!", "1")])), "widgetData.1.widget: not a widget name");
    assert_eq!(why(file(&[("todo", "{")])), "widgetData.0.json: not JSON");
    assert_eq!(why(file(&[("todo", &" ".repeat(1024 * 1024 + 1))])), "widgetData.0.json: longer than 1048576 bytes");
    assert_eq!(why(file(&[("todo", "1"), ("todo", "2")])), "the data of the widget \"todo\" twice");
    let deep = "[".repeat(2000) + &"]".repeat(2000);
    assert!(tilee_boards::archive().read(file(&[("todo", &deep)])).is_ok());
}

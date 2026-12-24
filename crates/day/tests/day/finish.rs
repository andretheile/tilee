//! Finishing a line from Today, taking that back, and putting it off.

use serde_json::{Value, json};

use crate::hub::Hub;

const FRIDAY: &str = "2026-12-25T18:00:00.000Z";

/// A line about one thing in the list `items`, which finishing it ticks.
fn about(id: &str, text: &str) -> Value {
    json!({ "text": text, "until": FRIDAY, "done": { "list": "items", "id": id, "set": { "done": true } } })
}

fn at(tile: &str, text: &str) -> Value {
    json!({ "widget": tile, "text": text })
}

impl Hub {
    /// Anna has two things to do in `todo`.
    async fn with_things() -> Self {
        let hub = Self::new().await;
        hub.holds("anna", "todo", json!({ "items": [{ "id": "rent", "done": false }, { "id": "bread", "done": false }] })).await;
        hub
    }

    async fn says(&self, who: &str, tile: &str, lines: Value) {
        self.does(who, "PUT", "/api/now-lines", json!({ "widget": tile, "lines": lines })).await;
    }

    async fn finish(&self, who: &str, tile: &str, text: &str) -> String {
        self.does(who, "POST", "/api/now-lines/done", at(tile, text)).await["undo"].as_str().unwrap().to_owned()
    }

    async fn not_undone(&self, who: &str, undo: &str) -> String {
        self.refuses(who, "POST", "/api/now-lines/undo", json!({ "undo": undo })).await
    }

    /// What of Anna's list is done.
    async fn done(&self) -> Vec<bool> {
        self.data("anna", "todo").await["items"].as_array().unwrap().iter().map(|item| item["done"] == true).collect()
    }

    async fn texts(&self, who: &str) -> Vec<String> {
        self.lines(who).await.iter().map(|line| format!("{} {}", line["text"].as_str().unwrap(), line["tick"].as_str().unwrap_or("-"))).collect()
    }
}

#[tokio::test]
async fn a_line_is_finished_and_that_is_taken_back() {
    let hub = Hub::with_things().await;
    hub.says("anna", "todo", json!([about("bread", "Bread"), about("rent", "Rent")])).await;
    assert_eq!(hub.texts("anna").await, ["Bread open", "Rent open"]);
    let undo = hub.finish("anna", "todo", "Rent").await;
    assert_eq!((hub.done().await, hub.texts("anna").await), (vec![true, false], vec!["Bread open".to_owned(), "Rent made".into()]));
    assert_eq!(hub.refuses("anna", "POST", "/api/now-lines/done", at("todo", "Rent")).await, "409 line_changed");
    // The page hears of it, and says what is left. The line is back at its place all the same.
    hub.says("anna", "todo", json!([about("bread", "Bread")])).await;
    assert_eq!(hub.not_undone("ben", &undo).await, "404 line_not_kept");
    hub.does("anna", "POST", "/api/now-lines/undo", json!({ "undo": undo })).await;
    assert_eq!((hub.done().await, hub.texts("anna").await), (vec![false, false], vec!["Bread open".to_owned(), "Rent open".into()]));
    assert_eq!(hub.not_undone("anna", &undo).await, "404 line_not_kept");

    // Never more lines than a tile may say.
    let undo = hub.finish("anna", "todo", "Rent").await;
    hub.says("anna", "todo", json!(["A", "B", "C"].map(|text| json!({ "text": text, "until": FRIDAY })))).await;
    hub.does("anna", "POST", "/api/now-lines/undo", json!({ "undo": undo })).await;
    assert_eq!(hub.texts("anna").await, ["A -", "Rent open", "B -"]);
}

#[tokio::test]
async fn only_what_was_changed_is_taken_back_and_not_for_ever() {
    let hub = Hub::with_things().await;
    hub.says("anna", "todo", json!([about("rent", "Rent")])).await;
    let undo = hub.finish("anna", "todo", "Rent").await;
    hub.holds("anna", "todo", json!({ "items": [{ "id": "rent", "text": "By transfer", "done": true }, { "id": "new" }] })).await;
    hub.does("anna", "POST", "/api/now-lines/undo", json!({ "undo": undo })).await;
    assert_eq!(hub.data("anna", "todo").await["items"], json!([{ "id": "rent", "text": "By transfer", "done": false }, { "id": "new" }]));

    let undo = hub.finish("anna", "todo", "Rent").await;
    hub.holds("anna", "todo", json!({ "items": [{ "id": "rent", "done": "by Sam" }] })).await;
    assert_eq!(hub.not_undone("anna", &undo).await, "409 line_changed");
    hub.holds("anna", "todo", json!({ "items": [{ "id": "rent", "done": false }] })).await;
    let undo = hub.finish("anna", "todo", "Rent").await;
    hub.passes(10);
    assert_eq!(hub.not_undone("anna", &undo).await, "404 line_not_kept");
    // Of one person the last fifty are kept.
    hub.holds("anna", "todo", json!({ "items": [{ "id": "rent", "done": false }] })).await;
    let first = hub.finish("anna", "todo", "Rent").await;
    for _ in 0..50 {
        hub.holds("anna", "todo", json!({ "items": [{ "id": "rent", "done": false }] })).await;
        hub.finish("anna", "todo", "Rent").await;
    }
    assert_eq!(hub.not_undone("anna", &first).await, "404 line_not_kept");
}

#[tokio::test]
async fn somebody_else_finishes_it_as_far_as_the_tile_is_theirs_to_change() {
    let hub = Hub::with_things().await;
    hub.says("ben", "@anna/todo", json!([about("rent", "Rent"), about("gone", "Gone")])).await;
    assert_eq!(hub.texts("ben").await, ["Rent open", "Gone -"]);
    assert_eq!(hub.refuses("ben", "POST", "/api/now-lines/done", at("@anna/todo", "Gone")).await, "409 line_changed");
    // Another tile with the same words is another line.
    assert_eq!(hub.refuses("ben", "POST", "/api/now-lines/done", at("todo", "Rent")).await, "409 line_changed");
    let undo = hub.finish("ben", "@anna/todo", "Rent").await;
    assert_eq!(hub.done().await, [true, false]);
    hub.sql("UPDATE person_shares SET access = 'view'").await;
    assert_eq!(hub.not_undone("ben", &undo).await, "403 read_only");
    hub.sql("DELETE FROM person_shares").await;
    assert_eq!(hub.not_undone("ben", &undo).await, "404 not_found");

    hub.sql("INSERT INTO person_shares (owner_id, widget, person_id, access, shared_at) VALUES ('anna', 'todo', 'ben', 'view', '2026-01-01T00:00:00.000Z')").await;
    hub.says("ben", "@anna/todo", json!([about("bread", "Bread")])).await;
    assert_eq!(hub.texts("ben").await, ["Bread -"]);
    assert_eq!(hub.refuses("ben", "POST", "/api/now-lines/done", at("@anna/todo", "Bread")).await, "403 read_only");
    assert_eq!(hub.done().await, [true, false]);
}

#[tokio::test]
async fn says_whose_storage_is_full() {
    let hub = Hub::with_things().await;
    let long = json!({ "text": "Rent", "until": FRIDAY, "done": { "list": "items", "id": "rent", "set": { "done": true, "note": "x".repeat(100) } } });
    hub.says("anna", "todo", json!([long])).await;
    hub.says("ben", "@anna/todo", json!([long])).await;
    // So much that less than a hundred bytes are left of the 1 MB.
    let mut bytes = 1024 * 1024;
    while hub.asks("anna", "PUT", "/api/data/notes", json!("x".repeat(bytes))).await.0 != 200 {
        bytes -= 50;
    }
    assert_eq!(hub.refuses("ben", "POST", "/api/now-lines/done", at("@anna/todo", "Rent")).await, "413 owner_full");
    assert_eq!(hub.refuses("anna", "POST", "/api/now-lines/done", at("todo", "Rent")).await, "413 storage_full");
    assert_eq!(hub.done().await, [false, false]);
}

#[tokio::test]
async fn a_line_is_put_off_until_the_persons_midnight() {
    let hub = Hub::with_things().await;
    hub.sql("UPDATE users SET timezone = 'Europe/Berlin' WHERE id = 'anna'").await;
    hub.does("bw_anna", "PUT", "/api/tile-lines/todo", json!({ "lines": [about("rent", "Rent")] })).await;
    let (berlin, utc) = ("2026-12-24T23:00:00.000Z", "2026-12-25T00:00:00.000Z");
    assert_eq!((hub.lines("anna").await[0]["tomorrow"].clone(), hub.lines("ben").await[0]["tomorrow"].clone()), (json!(berlin), json!(utc)));
    assert_eq!(hub.does("anna", "POST", "/api/now-lines/later", at("todo", "Rent")).await, json!({ "until": berlin }));
    assert_eq!((hub.lines("anna").await[0]["later"].clone(), hub.lines("ben").await[0]["later"].clone()), (json!(berlin), Value::Null));
    assert_eq!(hub.refuses("anna", "POST", "/api/now-lines/later", at("todo", "Rent")).await, "409 line_changed");
    hub.does("ben", "POST", "/api/now-lines/later", at("@anna/todo", "Rent")).await;
    // Said again, it stays put off for both.
    let again = json!({ "text": "Rent", "until": "2026-12-25T19:00:00.000Z" });
    hub.does("bw_anna", "PUT", "/api/tile-lines/todo", json!({ "lines": [again] })).await;
    assert_eq!((hub.lines("anna").await[0]["later"].clone(), hub.lines("ben").await[0]["later"].clone()), (json!(berlin), json!(utc)));
    hub.passes(11 * 60);
    assert_eq!((hub.lines("anna").await[0]["later"].clone(), hub.lines("ben").await[0]["later"].clone()), (Value::Null, json!(utc)));
}

#[tokio::test]
async fn a_line_is_not_put_off_on_its_last_day_unless_another_one_takes_over() {
    let hub = Hub::with_things().await;
    let (midnight, day_after) = ("2026-12-25T00:00:00.000Z", "2026-12-26T00:00:00.000Z");
    let last = |id: &str| json!({ "text": "Due today", "until": midnight, "done": { "list": "items", "id": id, "set": { "done": true } } });
    let next = |id: &str, from: &str| json!({ "text": "Overdue", "from": from, "until": day_after, "done": { "list": "items", "id": id, "set": { "done": true } } });
    for (lines, can) in [
        (json!([last("rent")]), false),
        (json!([last("rent"), next("bread", midnight)]), false),
        (json!([last("rent"), next("rent", "2026-12-25T01:00:00Z")]), false),
        (json!([last("rent"), next("rent", midnight)]), true),
    ] {
        hub.says("anna", "todo", lines.clone()).await;
        let expected = if can { "200 " } else { "409 last_day" };
        assert_eq!(hub.refuses("anna", "POST", "/api/now-lines/later", at("todo", "Due today")).await, expected, "{lines}");
    }
    // One that has not begun is not before anybody yet.
    assert_eq!(hub.refuses("anna", "POST", "/api/now-lines/later", at("todo", "Overdue")).await, "409 line_changed");
}

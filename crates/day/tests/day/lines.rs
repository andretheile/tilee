//! What the tiles say, and to whom.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use axum::body::Body;
use serde_json::{Value, json};
use tilee_workbench::RefreshFailed;

use crate::hub::{Dora, Hub, hears};

const EVENING: &str = "2026-12-24T18:00:00.000Z";
const TOMORROW: &str = "2026-12-25T18:00:00.000Z";

fn line(text: &str) -> Value {
    json!({ "text": text, "until": EVENING })
}

/// What a tile's page says.
fn page(tile: &str, lines: &[Value]) -> Value {
    json!({ "widget": tile, "lines": lines })
}

fn texts(lines: &[Value]) -> Vec<String> {
    lines.iter().map(|line| format!("{}: {}", line["widget"].as_str().unwrap(), line["text"].as_str().unwrap())).collect()
}

#[tokio::test]
async fn what_a_page_says_is_for_the_person_alone_who_has_it_open() {
    let hub = Hub::new().await;
    let (mut annas, mut bens) = (hub.answers("anna", "GET", "/api/events", Body::empty()).await, hub.answers("ben", "GET", "/api/events", Body::empty()).await);
    let kept = hub
        .does(
            "ben",
            "PUT",
            "/api/now-lines",
            page("@anna/todo", &[line(" Rent "), json!({ "text": "Bread", "from": "2026-12-24T13:00Z", "until": TOMORROW, "due": "2026-12-25" })]),
        )
        .await;
    let bread = json!({ "text": "Bread", "from": "2026-12-24T13:00:00.000Z", "until": TOMORROW, "due": "2026-12-25" });
    assert_eq!(kept, json!({ "lines": [line("Rent"), bread] }));
    // Said again, nobody hears of it.
    hub.does("ben", "PUT", "/api/now-lines", page("@anna/todo", &[line("Rent"), bread])).await;
    assert_eq!((hears(&hub, "ben", &mut bens, "now").await, hears(&hub, "anna", &mut annas, "now").await), (1, 0));
    assert_eq!(
        hub.lines("ben").await,
        [
            json!({ "widget": "@anna/todo", "text": "Rent", "until": EVENING }),
            json!({ "widget": "@anna/todo", "text": "Bread", "from": "2026-12-24T13:00:00.000Z", "until": TOMORROW, "due": "2026-12-25", "tomorrow": "2026-12-25T00:00:00.000Z" }),
        ]
    );
    assert_eq!(hub.lines("anna").await, Vec::<Value>::new());
    hub.passes(6 * 60);
    assert_eq!(texts(&hub.lines("ben").await), ["@anna/todo: Bread"]);
    hub.does("ben", "PUT", "/api/now-lines", page("@anna/todo", &[])).await;
    assert_eq!(hub.lines("ben").await, Vec::<Value>::new());
}

#[tokio::test]
async fn takes_lines_from_the_page_for_a_tile_that_the_person_sees() {
    let hub = Hub::new().await;
    let says = async |who, body| hub.refuses(who, "PUT", "/api/now-lines", body).await;
    assert_eq!(says("bw_anna", page("todo", &[])).await, "403 page_only");
    assert_eq!(says("anna", page("To do", &[])).await, "400 invalid_widget_name");
    assert_eq!(says("anna", page("gone", &[])).await, "404 unknown_widget");
    assert_eq!(says("ben", page("@anna/notes", &[])).await, "404 unknown_widget");
    assert_eq!(says("ben", page("@nobody/todo", &[])).await, "404 unknown_widget");
    assert_eq!(says("anna", json!({ "widget": "todo" })).await, "400 invalid_lines");
    for path in ["dismiss", "done", "undo", "later"] {
        assert_eq!(hub.refuses("bw_anna", "POST", &format!("/api/now-lines/{path}"), json!({})).await, "403 page_only");
    }
}

#[tokio::test]
async fn a_line_that_was_hidden_stays_so_while_it_reads_the_same() {
    let hub = Hub::new().await;
    let hide = json!({ "widget": "todo", "text": "Rent" });
    assert_eq!(hub.refuses("anna", "POST", "/api/now-lines/dismiss", hide.clone()).await, "404 not_in_now");
    hub.does("anna", "PUT", "/api/now-lines", page("todo", &[line("Rent"), line("Bread")])).await;
    hub.does("anna", "POST", "/api/now-lines/dismiss", hide.clone()).await;
    assert_eq!(hub.refuses("anna", "POST", "/api/now-lines/dismiss", hide).await, "404 not_in_now");
    hub.does("anna", "PUT", "/api/now-lines", page("todo", &[json!({ "text": "Rent", "until": TOMORROW }), line("Bread")])).await;
    let lines = hub.lines("anna").await;
    assert_eq!((lines[0]["dismissed"].clone(), lines[1]["dismissed"].clone()), (json!(true), Value::Null));
    hub.does("anna", "PUT", "/api/now-lines", page("todo", &[line("Rent!")])).await;
    assert_eq!(hub.lines("anna").await[0]["dismissed"], Value::Null);
}

#[tokio::test]
async fn what_a_script_says_is_for_everybody_who_sees_the_tile() {
    let hub = Hub::new().await;
    let mut bens = hub.answers("ben", "GET", "/api/events", Body::empty()).await;
    for (who, tile, text) in [("bw_anna", "todo", "Rain"), ("bw_anna", "plan", "Trip"), ("bw_anna", "notes", "Own")] {
        assert_eq!(hub.does(who, "PUT", &format!("/api/tile-lines/{tile}"), json!({ "lines": [line(text)] })).await, json!({ "lines": [line(text)] }));
    }
    // Not for `notes`, which Ben does not see.
    assert_eq!(hears(&hub, "ben", &mut bens, "now").await, 2);
    assert_eq!(texts(&hub.lines("anna").await), ["todo: Rain", "notes: Own", "plan: Trip"]);
    let bens_lines = hub.lines("ben").await;
    assert_eq!(texts(&bens_lines), ["@anna/todo: Rain", "@anna/plan: Trip"]);
    assert_eq!(bens_lines[0], json!({ "widget": "@anna/todo", "text": "Rain", "until": EVENING, "script": true }));

    // Whoever hides it hides it for themselves; and one that the page says too is there once.
    hub.does("ben", "PUT", "/api/now-lines", page("@anna/todo", &[line("Rain")])).await;
    hub.does("ben", "POST", "/api/now-lines/dismiss", json!({ "widget": "@anna/todo", "text": "Rain" })).await;
    let bens_lines = hub.lines("ben").await;
    assert_eq!((bens_lines.len(), &bens_lines[0]), (2, &json!({ "widget": "@anna/todo", "text": "Rain", "until": EVENING, "dismissed": true })));
    assert_eq!(hub.lines("anna").await[0]["dismissed"], Value::Null);

    // What is shared no longer says nothing any more, and what it said is gone.
    hub.sql("DELETE FROM person_shares WHERE widget = 'todo'").await;
    assert_eq!(texts(&hub.lines("ben").await), ["@anna/plan: Trip"]);
    hub.sql("INSERT INTO person_shares (owner_id, widget, person_id, access, shared_at) VALUES ('anna', 'todo', 'ben', 'view', '2026-01-01T00:00:00.000Z')").await;
    assert_eq!(hub.lines("ben").await[0], json!({ "widget": "@anna/todo", "text": "Rain", "until": EVENING, "dismissed": true, "script": true }));
}

#[tokio::test]
async fn what_a_script_said_goes_when_what_it_fetches_cannot_be_fetched_again() {
    let hub = Hub::new().await;
    for (who, tile) in [("bw_anna", "todo"), ("bw_anna", "notes"), ("bw_ben", "todo")] {
        hub.does(who, "PUT", &format!("/api/tile-lines/{tile}"), json!({ "lines": [line("Rain")] })).await;
    }
    hub.does("anna", "PUT", "/api/now-lines", page("todo", &[line("Rent")])).await;
    let mut bens = hub.answers("ben", "GET", "/api/events", Body::empty()).await;
    hub.kit.tell(&RefreshFailed { account: "anna".into(), tiles: ["todo", "plan"].map(|tile| tile.try_into().unwrap()).into() });
    hub.kit.work.settled().await;
    assert_eq!(texts(&hub.lines("anna").await), ["todo: Rent", "notes: Rain"]);
    assert_eq!(texts(&hub.lines("ben").await), ["todo: Rain"]);
    assert_eq!(hears(&hub, "ben", &mut bens, "now").await, 1);
}

#[tokio::test]
async fn a_script_says_lines_for_a_tile_of_its_workspace_and_not_too_often() {
    let hub = Hub::new().await;
    let says = async |who, tile, lines: Value| hub.refuses(who, "PUT", &format!("/api/tile-lines/{tile}"), json!({ "lines": lines })).await;
    assert_eq!(says("anna", "todo", json!([])).await, "403 script_only");
    assert!(says("br_chat", "todo", json!([])).await.starts_with("403"));
    assert_eq!(says("bw_anna", "To%20do", json!([])).await, "400 invalid_widget_name");
    assert_eq!(says("bw_anna", "gone", json!([])).await, "404 unknown_widget");
    assert_eq!(says("bw_anna", "todo", json!("Rain")).await, "400 invalid_lines");
    for _ in 3..30 {
        says("bw_anna", "todo", json!([])).await;
    }
    assert_eq!(says("bw_anna", "todo", json!([])).await, "429 too_many_requests");
    hub.passes(60);
    assert_eq!(says("bw_anna", "todo", json!([])).await, "200 ");
}

#[tokio::test]
async fn an_agent_and_an_app_read_what_the_person_has_before_them() {
    let hub = Hub::new().await;
    hub.holds("anna", "todo", json!({ "items": [{ "id": "a", "done": false }, { "id": "b", "done": true }] })).await;
    let done = |id: &str, text: &str| json!({ "text": text, "until": TOMORROW, "done": { "list": "items", "id": id, "set": { "done": true } } });
    hub.does("anna", "PUT", "/api/now-lines", page("todo", &[done("a", "Rent"), done("b", "Bread"), line("Rain")])).await;
    hub.does("anna", "POST", "/api/now-lines/later", json!({ "widget": "todo", "text": "Rent" })).await;
    // What is finished is not told, nor what finishing it changes.
    let expected = json!([{ "widget": "todo", "text": "Rent", "until": TOMORROW, "dismissed": true }, { "widget": "todo", "text": "Rain", "until": EVENING }]);
    for who in ["br_chat", "ba_1", "bw_anna"] {
        assert_eq!(hub.does(who, "GET", "/api/now", Value::Null).await["lines"], expected, "{who}");
    }
    hub.does("bw_anna", "PUT", "/api/tile-lines/todo", json!({ "lines": [line("Snow")] })).await;
    let bens = hub.does("ben", "GET", "/api/now", Value::Null).await["lines"].clone();
    assert_eq!(bens, json!([{ "widget": "@anna/todo", "text": "Snow", "until": EVENING, "script": true, "owner": "Anna" }]));
}

#[tokio::test]
async fn what_a_tile_said_goes_when_it_leaves_the_board() {
    let hub = Hub::new().await;
    for tile in ["todo", "@anna/todo", "@anna/plan"] {
        hub.does("ben", "PUT", "/api/now-lines", page(tile, &[line("Rent")])).await;
    }
    hub.has_board("ben", &["todo", "@anna/plan"]).await;
    // Whoever looks at what is published takes nothing away.
    hub.board("ben", "published").await;
    hub.has_board("ben", &["todo", "@anna/todo"]).await;
    assert_eq!(texts(&hub.lines("ben").await), ["todo: Rent", "@anna/todo: Rent"]);
    hub.has_board("ben", &["todo", "@anna/todo", "@anna/plan"]).await;
    assert_eq!(texts(&hub.lines("ben").await), ["todo: Rent", "@anna/todo: Rent"]);
}

#[tokio::test]
async fn a_tile_on_another_server_says_its_lines_through_the_page_alone() {
    let hub = Hub::new().await;
    let is_shared = Arc::new(AtomicBool::new(true));
    hub.boards.brings(Dora(Arc::clone(&is_shared)));
    let dora = "@dora@far.example/todo";
    hub.has_board("ben", &["todo", dora]).await;
    let rent = json!({ "text": "Rent", "until": TOMORROW, "done": { "list": "items", "id": "a", "set": { "done": true } } });
    assert_eq!(hub.refuses("anna", "PUT", "/api/now-lines", page(dora, &[])).await, "404 unknown_widget");
    hub.does("ben", "PUT", "/api/now-lines", page(dora, &[rent])).await;
    // Of what the tile holds nothing is here to say whether the matter is done, so there is nothing to press.
    let lines = hub.lines("ben").await;
    assert_eq!((texts(&lines), lines[0].get("tick")), (vec![format!("{dora}: Rent")], None));
    let rent = json!({ "widget": dora, "text": "Rent" });
    assert_eq!(hub.refuses("ben", "POST", "/api/now-lines/done", rent.clone()).await, "409 line_changed");
    hub.does("ben", "POST", "/api/now-lines/later", rent.clone()).await;
    assert_eq!(hub.lines("ben").await[0]["later"], "2026-12-25T00:00:00.000Z");
    hub.does("ben", "POST", "/api/now-lines/dismiss", rent).await;
    assert_eq!(hub.lines("ben").await[0]["dismissed"], true);
    assert_eq!(hub.does("ben", "GET", "/api/now", Value::Null).await["lines"][0]["owner"], "Dora");
    // It goes with the tile, as every other's does.
    is_shared.store(false, Ordering::Relaxed);
    assert_eq!(hub.lines("ben").await, Vec::<Value>::new());
    is_shared.store(true, Ordering::Relaxed);
    assert_eq!(hub.lines("ben").await, Vec::<Value>::new());
}

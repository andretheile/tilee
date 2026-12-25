//! The board in an order for one day.

use serde_json::{Value, json};

use crate::hub::{Hub, Workspace, daily, with};

const SENT: &str = "/api/workspace/arrange";

/// Anna's routine that arranges her board, and its run.
async fn arranges(hub: &Hub, workspace: &mut Workspace) -> (String, Value) {
    let routine = hub.has("anna", with(daily("Morning", "13:00"), json!({ "arranges": true }))).await;
    assert_eq!(hub.asks("anna", "POST", &format!("{routine}/run"), json!({})).await.0, 202);
    (routine, workspace.run().await)
}

fn token(run: &Value) -> &str {
    run["runToken"].as_str().unwrap()
}

/// What comes of an order that a run sends.
async fn sends(hub: &Hub, run: &Value, order: Value) -> (u16, Value) {
    let path = format!("/api/workspace/runs/{}/arrange", run["run"].as_str().unwrap());
    hub.asks(token(run), "PUT", &path, json!({ "order": order })).await
}

#[tokio::test]
async fn the_board_stands_in_the_order_of_the_day_until_its_end() {
    let (hub, mut workspace) = Hub::with_workspace().await;
    let (_, run) = arranges(&hub, &mut workspace).await;
    let read = hub.does(token(&run), "GET", SENT, Value::Null).await;
    let keys: Vec<_> = read["entries"].as_array().unwrap().iter().map(|entry| entry["key"].as_str().unwrap()).collect();
    assert_eq!((keys, &read["today"], &read["writesLeft"], &read["arranged"]), (vec!["todo", "notes", "plan"], &json!("2026-12-24"), &json!(6), &Value::Null));

    let (status, kept) = sends(&hub, &run, json!(["plan"])).await;
    let order = json!({ "order": ["plan", "todo", "notes"], "routine": "Morning", "at": "2026-12-24T12:00:00.000Z" });
    assert_eq!((status, kept), (200, json!({ "arranged": order, "movedFirst": [], "writesLeft": 5 })));
    assert_eq!(hub.board("anna", "draft").await["arranged"], order);
    // Only for her, and only on the board on which she works.
    for (who, view) in [("anna", "published"), ("ben", "draft")] {
        assert_eq!(hub.board(who, view).await["arranged"], Value::Null, "{who}");
    }
    hub.passes(12 * 60);
    assert_eq!(hub.board("anna", "draft").await["arranged"], Value::Null);
}

#[tokio::test]
async fn what_waits_for_the_person_stands_first() {
    let (hub, mut workspace) = Hub::with_workspace().await;
    let mut files = json!({ "board.json": json!({ "version": 1, "title": "Board", "pinned": [
        { "widget": "todo", "x": 0, "y": 0, "w": 4, "h": 2 },
        { "folder": "home", "groupTitle": "Home", "x": 0, "y": 2, "w": 4, "h": 2, "subTiles": [{ "widget": "lights", "x": 0, "y": 0, "w": 4, "h": 2 }] },
        { "widget": "@ben/plan", "x": 0, "y": 4, "w": 4, "h": 2 },
    ] }).to_string() });
    let manifests = [
        (
            "todo",
            json!({ "version": 1, "title": "To do", "description": format!("What is to be done. {}", "More. ".repeat(40)), "refresh": { "command": "./refresh.mjs", "every": "1h" } }),
        ),
        ("lights", json!({ "version": 1, "title": "Lights", "connect": { "command": "./connect.mjs" }, "setup": [{ "id": "in", "title": "Sign in", "does": "connect" }] })),
    ];
    for (tile, manifest) in manifests {
        files[format!("widgets/{tile}/widget.json")] = manifest.to_string().into();
        files[format!("widgets/{tile}/index.html")] = "<p>".into();
    }
    hub.does("bw_anna", "PUT", "/api/workspace/snapshot/draft", json!({ "commit": "abc1234", "files": files })).await;
    hub.sql("INSERT INTO person_shares (owner_id, widget, person_id, access, shared_at) VALUES ('ben', 'plan', 'anna', 'view', '2026-01-01T00:00:00.000Z')").await;
    let (_, run) = arranges(&hub, &mut workspace).await;
    let entries = async || hub.does(token(&run), "GET", SENT, Value::Null).await["entries"].clone();
    let read = entries().await;
    assert_eq!(read[0]["description"].as_str().unwrap().chars().count(), 160);
    assert_eq!((&read[1]["title"], &read[1]["tiles"], &read[1]["setupWaits"], &read[1]["waits"]), (&json!("Home"), &json!(["Lights"]), &json!(true), &json!(true)));
    assert_eq!(read[2], json!({ "key": "@ben/plan", "title": "plan", "size": { "w": 4, "h": 2 }, "owner": "Ben", "waits": false }));
    let (_, kept) = sends(&hub, &run, json!(["@ben/plan"])).await;
    assert_eq!((&kept["arranged"]["order"], &kept["movedFirst"]), (&json!(["folder:home", "@ben/plan", "todo"]), &json!(["folder:home"])));

    hub.holds("anna", "lights", json!({ "setup": { "in": true } })).await;
    assert_eq!((&entries().await[1]["waits"], &entries().await[1]["data"]), (&json!(false), &json!(true)));
}

#[tokio::test]
async fn an_order_is_the_routines_to_send_and_the_persons_to_take_back() {
    let (hub, mut workspace) = Hub::with_workspace().await;
    let (routine, run) = arranges(&hub, &mut workspace).await;
    for (order, refused) in [(json!(["gone"]), "unknown_entry"), (json!(["todo", "todo"]), "doubled_entry"), (json!("todo"), "invalid_body")] {
        assert_eq!(sends(&hub, &run, order).await.1["error"]["code"], refused);
    }
    assert_eq!(hub.refuses("bw_anna", "GET", SENT, Value::Null).await, "403 run_token_required");
    assert_eq!(hub.refuses(token(&run), "PUT", "/api/workspace/runs/r1/arrange", json!({ "order": [] })).await, "404 unknown_run");

    let is_there = async || hub.board("anna", "draft").await["arranged"].is_object();
    assert_eq!(sends(&hub, &run, json!([])).await.0, 200);
    assert!(hub.refuses(token(&run), "DELETE", "/api/arranged", Value::Null).await.starts_with("403"));
    assert!(is_there().await);
    for dropped in [true, false] {
        assert_eq!(hub.does("anna", "DELETE", "/api/arranged", Value::Null).await, json!({ "dropped": dropped }));
    }
    // It counts among those of the day, though it is gone; and what a routine did goes with its leave to do it.
    for left in [4, 3, 2, 1, 0] {
        assert_eq!(sends(&hub, &run, json!([])).await.1["writesLeft"], left);
    }
    assert_eq!(sends(&hub, &run, json!([])).await.1["error"]["code"], "arrange_limit");
    hub.does("anna", "PATCH", &routine, json!({ "enabled": false })).await;
    assert!(!is_there().await);
    assert_eq!(sends(&hub, &run, json!([])).await.1["error"]["code"], "not_arranging");
    hub.does("anna", "PATCH", &routine, json!({ "enabled": true })).await;
    assert_eq!(sends(&hub, &run, json!([])).await.1["error"]["code"], "arrange_limit");
}

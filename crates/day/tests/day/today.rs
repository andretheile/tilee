//! The entries and the assistant's note.

use serde_json::{Value, json};

use crate::hub::{Hub, NOON, hears};

fn entries(entries: Value) -> Value {
    json!({ "entries": entries })
}

#[tokio::test]
async fn an_entry_says_who_put_it_there_and_ends() {
    let hub = Hub::new().await;
    let mut page = hub.answers("anna", "GET", "/api/events", axum::body::Body::empty()).await;
    let rent = json!({ "widget": "todo", "reason": "  Rent ", "until": "2026-12-24T19:00:00+01:00" });
    let set = hub.does("anna", "PUT", "/api/now", entries(json!([rent]))).await;
    let kept = json!({ "widget": "todo", "reason": "Rent", "until": "2026-12-24T18:00:00.000Z", "by": "user", "at": NOON });
    assert_eq!(set, entries(json!([kept])));
    assert_eq!(hears(&hub, "anna", &mut page, "now").await, 1);

    // One that stays as it was is still by whom it was.
    hub.passes(60);
    for (who, by) in [("br_chat", "assistant"), ("br_routine", "routine"), ("br_builder", "builder"), ("ba_1", "assistant"), ("bw_anna", "script")] {
        let until = "2026-12-24T14:00:00.000Z";
        let set = hub.does(who, "PUT", "/api/now", entries(json!([rent, { "widget": "@ben/todo", "until": until }]))).await;
        assert_eq!(set["entries"][0], kept, "{who}");
        assert_eq!(set["entries"][1], json!({ "widget": "@ben/todo", "reason": "", "until": until, "by": by, "at": "2026-12-24T13:00:00.000Z" }), "{who}");
        hub.does(who, "DELETE", "/api/now/@ben%2Ftodo", Value::Null).await;
        assert_eq!(hub.refuses(who, "DELETE", "/api/now/@ben/todo", Value::Null).await, "404 not_in_now", "{who}");
    }
    assert_eq!(hub.board("anna", "published").await["board"]["now"], json!([{ "widget": "todo", "reason": "Rent", "until": "2026-12-24T18:00:00.000Z", "by": "user" }]));
    hub.passes(5 * 60);
    assert_eq!(hub.board("anna", "draft").await["board"]["now"], json!([]));
    assert_eq!(hub.does("anna", "GET", "/api/now", Value::Null).await, json!({ "entries": [], "note": null, "lines": [] }));
}

#[tokio::test]
async fn a_workspace_is_its_builder_while_that_is_at_work() {
    let hub = Hub::new().await;
    let run = json!({
        "id": "r9", "conversation": "builder", "origin": "chat", "status": "running", "agent": "claude", "startedAt": NOON, "endedAt": null, "error": null,
        "message": null, "session": "s", "startsSession": true, "takenAt": NOON, "raw": false, "under": {}, "told": 0,
    });
    let keep = "INSERT INTO runs (id, conversation, status, run) VALUES ('r9', 'builder', 'running', ?)";
    hub.kit.change("anna", move |own| Ok(own.db().execute(keep, [run.to_string()])?)).await.unwrap();
    let set = hub.does("bw_anna", "PUT", "/api/now", entries(json!([{ "widget": "todo", "until": "2026-12-24T14:00:00Z" }]))).await;
    assert_eq!(set["entries"][0]["by"], "builder");
}

#[tokio::test]
async fn refuses_entries_that_are_not_right() {
    let hub = Hub::new().await;
    let until = "2026-12-24T18:00:00Z";
    let a_word = "a string of more than eighty characters, which is more than there is room for in the strip above";
    for (sent, why) in [
        (json!({}), "entries: entries must be a list"),
        (entries(json!(["todo"])), r#"entries.0: each entry is { "widget", "reason", "until" }"#),
        (entries(json!([{ "until": until }])), "entries.0.widget: widget is required"),
        (entries(json!([{ "widget": "To do", "until": until }])), r#"entries.0.widget: widget must be a widget name or a shared widget such as "@alex/shopping""#),
        (entries(json!([{ "widget": "todo", "until": until }, { "widget": "plan" }])), "entries.1.until: until is required: every entry ends, for example 2026-11-25T18:00:00Z"),
        (
            entries(json!([{ "widget": "todo", "until": "2026-02-30T18:00:00Z" }])),
            "entries.0.until: until must be an ISO 8601 date and time with a time zone, for example 2026-11-25T18:00:00Z",
        ),
        (entries(json!([{ "widget": "todo", "until": until, "reason": 1 }])), "entries.0.reason: reason must be a string"),
        (entries(json!([{ "widget": "todo", "until": until, "reason": a_word }])), "entries.0.reason: reason may have at most 80 characters"),
        (entries(json!([{ "widget": "todo", "until": until, "reason": "a\nb" }])), "entries.0.reason: reason may not contain control characters"),
        (entries(json!(["a", "b", "c", "d", "e"].map(|widget| json!({ "widget": widget, "until": until })))), "entries: the Now zone has at most 4 entries"),
        (entries(json!([{ "widget": "todo", "until": until }, { "widget": "todo", "until": until }])), "entries: a widget can be in the Now zone once"),
    ] {
        let (status, answer) = hub.asks("anna", "PUT", "/api/now", sent).await;
        assert_eq!((status, answer["error"]["code"].as_str(), answer["error"]["message"].as_str()), (400, Some("invalid_body"), Some(why)));
    }
    assert_eq!(hub.refuses("anna", "PUT", "/api/now", entries(json!([{ "widget": "gone", "until": until }]))).await, "404 unknown_widget");
    assert_eq!(hub.refuses("anna", "DELETE", "/api/now/To%20do", Value::Null).await, "400 invalid_widget_name");
    assert_eq!(hub.refuses("bc_1", "PUT", "/api/now", entries(json!([]))).await, "403 token_not_allowed");
    assert_eq!(hub.refuses("", "GET", "/api/now", Value::Null).await, "401 not_signed_in");
}

#[tokio::test]
async fn the_note_is_the_assistants_and_goes_when_anybody_of_the_two_takes_it_away() {
    let hub = Hub::new().await;
    let note = |text: &str| json!({ "text": text, "until": "2026-12-24T18:00:00Z" });
    for who in ["anna", "bw_anna", "br_builder"] {
        let refused = hub.refuses(who, "PUT", "/api/now-note", note("x")).await;
        assert!(refused.starts_with("403"), "{who}: {refused}");
    }
    for (who, by) in [("br_chat", "assistant"), ("br_routine", "routine"), ("ba_1", "assistant")] {
        let set = hub.does(who, "PUT", "/api/now-note", note(who)).await;
        assert_eq!(set, json!({ "note": { "text": who, "until": "2026-12-24T18:00:00.000Z", "by": by, "at": NOON } }));
        assert_eq!(hub.board("anna", "draft").await["nowNote"], set["note"]);
        assert_eq!(hub.does("anna", "GET", "/api/now", Value::Null).await["note"], set["note"]);
    }
    assert_eq!(hub.refuses("br_chat", "PUT", "/api/now-note", json!({ "text": "x" })).await, "400 invalid_note");
    // Entries and the note are kept in one place, and neither takes the other's.
    hub.does("anna", "PUT", "/api/now", entries(json!([{ "widget": "todo", "until": "2026-12-25T18:00:00Z" }]))).await;
    hub.does("anna", "DELETE", "/api/now-note", Value::Null).await;
    assert_eq!(hub.refuses("br_chat", "DELETE", "/api/now-note", Value::Null).await, "404 no_note");
    hub.does("br_chat", "PUT", "/api/now-note", note("again")).await;
    hub.passes(6 * 60);
    let today = hub.does("anna", "GET", "/api/now", Value::Null).await;
    assert_eq!((today["note"].clone(), today["entries"].as_array().unwrap().len()), (Value::Null, 1));
}

#[tokio::test]
async fn a_hub_without_accounts_knows_the_page_by_where_it_asks_from() {
    let folder = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(folder.path().join("widgets/todo")).unwrap();
    let board = r#"{ "version": 1, "title": "Board", "pinned": [{ "widget": "todo", "x": 0, "y": 0, "w": 4, "h": 2 }] }"#;
    for (file, text) in [("board.json", board), ("widgets/todo/widget.json", r#"{ "version": 1, "title": "To do" }"#), ("widgets/todo/index.html", "<p>")] {
        std::fs::write(folder.path().join(file), text).unwrap();
    }
    let hub = Hub::with(&[("WORKSPACE_DIR", folder.path().to_str().unwrap())]);
    let entry = entries(json!([{ "widget": "todo", "until": "2026-12-24T18:00:00Z" }]));
    assert_eq!(hub.does("page", "PUT", "/api/now", entry.clone()).await["entries"][0]["by"], "user");
    hub.does("page", "PUT", "/api/now", entries(json!([]))).await;
    assert_eq!(hub.does("", "PUT", "/api/now", entry).await["entries"][0]["by"], "builder");
    let lines = json!({ "widget": "todo", "lines": [{ "text": "Rent", "until": "2026-12-24T18:00:00Z" }] });
    assert_eq!(hub.refuses("", "PUT", "/api/now-lines", lines.clone()).await, "403 page_only");
    hub.does("page", "PUT", "/api/now-lines", lines).await;
    hub.does("", "PUT", "/api/tile-lines/todo", json!({ "lines": [{ "text": "Rain", "until": "2026-12-24T18:00:00Z" }] })).await;
    assert_eq!(hub.lines("page").await.len(), 2);
}

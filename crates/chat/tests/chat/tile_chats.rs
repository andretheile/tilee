//! Chats about one tile or a folder: opened, written in and removed.

use serde_json::{Value, json};
use tilee_chat::Standing;

use crate::hub::{Hub, Page, TileChat, kept_messages, routine, said, tile_chat};

/// At a place of the board.
fn at(tile: &str, x: u32) -> Value {
    json!({ "widget": tile, "x": x, "y": 0, "w": 4, "h": 3 })
}

fn folder(key: &str, tiles: &[&str]) -> Value {
    let tiles: Vec<_> = (0..).zip(tiles).map(|(n, tile)| at(tile, n * 4)).collect();
    json!({ "folder": key, "groupTitle": "Daily things", "x": 0, "y": 0, "w": 4, "h": 3, "subTiles": tiles })
}

/// A hub on whose board a folder has two tiles, and one stands alone.
async fn world() -> (Hub, Page) {
    let hub = Hub::new().await;
    hub.has_board(json!([folder("todo", &["todo", "extra"]), at("notes", 4)]), &[]).await;
    let runner = hub.runner().await;
    (hub, runner)
}

async fn opens(hub: &Hub, tile: &str) -> (u16, Value) {
    let (status, body) = hub.asks("POST", "/api/chat/tiles", json!({ "widget": tile })).await;
    (status, body["tileChat"]["conversation"].clone())
}

async fn open_ones(hub: &Hub) -> Vec<Value> {
    hub.asks("GET", "/api/chat/tiles", Value::Null).await.1["tileChats"].as_array().unwrap().clone()
}

#[tokio::test]
async fn one_is_opened_for_what_is_on_the_board() {
    let (hub, _runner) = world().await;
    let mut page = hub.page();
    assert_eq!(opens(&hub, "todo").await, (201, json!("assistant:todo")));
    assert_eq!(hub.told(&mut page).await, ["tile-chats"]);
    // A tile in a folder has the folder's.
    assert_eq!(opens(&hub, "extra").await, (200, json!("assistant:todo")));
    assert!(hub.told(&mut page).await.is_empty());
    let named = hub.asks("POST", "/api/chat/tiles", json!({ "widget": "notes", "title": " My\n*notes* " })).await;
    let shown = |tile: &str, title: &str| json!({ "conversation": format!("assistant:{tile}"), "widget": tile, "title": title, "telegramLink": null });
    assert_eq!(named, (201, json!({ "tileChat": shown("notes", "My *notes*") })));
    assert_eq!(open_ones(&hub).await, [shown("todo", "Daily things"), shown("notes", "My *notes*")]);

    for (body, refusal) in [
        (json!({ "widget": "missing" }), (404, "unknown_widget")),
        (json!({ "widget": "BAD NAME" }), (400, "invalid_body")),
        (json!({ "widget": "notes", "title": " " }), (400, "invalid_body")),
        (json!({ "widget": "notes", "title": "x".repeat(61) }), (400, "invalid_body")),
        (json!({ "widget": "notes", "more": 1 }), (400, "invalid_body")),
    ] {
        assert_eq!(hub.refused("POST", "/api/chat/tiles", body.clone()).await, (refusal.0, refusal.1.to_owned()), "{body}");
    }
    assert_eq!((hub.gets("bw_anna", "/api/chat/tiles").await.0, hub.posts("bw_anna", "/api/chat/tiles", json!({ "widget": "todo" })).await.0), (403, 403));
}

#[tokio::test]
async fn a_title_that_nobody_gave_is_the_tiles_in_its_persons_language() {
    let hub = Hub::new().await;
    hub.has_board(json!([at("notes", 0)]), &[]).await;
    opens(&hub, "notes").await;
    assert_eq!(open_ones(&hub).await[0]["title"], "Notes");
}

#[tokio::test]
async fn an_account_has_so_many_and_no_more() {
    let (hub, _runner) = world().await;
    for n in 0..32 {
        hub.has("anna", tile_chat(&format!("tile-{n}"))).await;
    }
    assert_eq!(hub.refused("POST", "/api/chat/tiles", json!({ "widget": "todo" })).await, (409, "too_many_tile_chats".into()));
}

#[tokio::test]
async fn a_routine_answers_in_the_chat_about_its_tile_or_the_folder_of_it() {
    let (hub, _runner) = world().await;
    let answers_in = async |tile: Option<&str>| {
        let standing = Standing { tile: tile.map(|tile| tile.try_into().unwrap()), ..Standing::default() };
        hub.routines.lock().unwrap().insert("r1", standing);
        let run = hub.starts(routine()).await.unwrap();
        hub.kit.work.settled().await;
        hub.ends(&run.id, "Done.").await;
        run.conversation.to_string()
    };
    assert_eq!(answers_in(Some("extra")).await, "assistant");
    opens(&hub, "todo").await;
    assert_eq!([answers_in(Some("todo")).await, answers_in(Some("extra")).await], ["assistant:todo"; 2]);
    assert_eq!([answers_in(Some("notes")).await, answers_in(None).await], ["assistant"; 2]);
}

#[tokio::test]
async fn one_that_is_removed_leaves_nothing() {
    let (hub, mut runner) = world().await;
    opens(&hub, "todo").await;
    let going = hub.run("assistant:todo", "First").await;
    let first = runner.hears().await;
    let waiting = hub.run("assistant:todo", "Second").await;
    let of_the_board = hub.run("assistant", "Something else").await;
    let mut page = hub.page_of("tile-chats");

    assert_eq!(hub.asks("DELETE", "/api/chat/tiles/todo", Value::Null).await, (200, json!({ "ok": true })));
    let stopped = runner.hears().await;
    assert_eq!((&stopped["type"], &stopped["run"]), (&json!("run-cancel"), &json!(going)));
    // What waited beside it goes on, and nobody acts for it any longer.
    assert_eq!(runner.hears().await["run"], json!(of_the_board));
    assert_eq!(page.hears().await, json!({}));
    assert_eq!(hub.gets(first["runToken"].as_str().unwrap(), "/api/workspace/agent-access").await.0, 401);
    assert_eq!(hub.says(&going, json!([{ "type": "end", "ok": true, "text": "Late" }])).await.0, 404);
    let ended = hub.ended();
    assert_eq!(ended.iter().map(|ended| &ended.run.id).collect::<Vec<_>>(), [&going, &waiting]);
    assert!(open_ones(&hub).await.is_empty());
    for (method, path) in [("DELETE", "/api/chat/tiles/todo"), ("DELETE", "/api/chat/tiles/BAD"), ("GET", "/api/chat?conversation=assistant:todo")] {
        assert_eq!(hub.refused(method, path, Value::Null).await, (404, "unknown_tile_chat".into()), "{path}");
    }

    // Opened again, it is another one.
    hub.ends(&of_the_board, "Yes.").await;
    opens(&hub, "todo").await;
    assert!(said(&hub.reads("assistant:todo").await).is_empty());
    hub.run("assistant:todo", "Again").await;
    let again = runner.hears().await;
    assert_eq!((&again["newConversation"], again["conversation"] == first["conversation"]), (&json!(true), false));
}

#[tokio::test]
async fn the_workspace_hears_which_conversations_go_on() {
    let (hub, mut runner) = world().await;
    let go_on = async || hub.gets("bw_anna", "/api/workspace/conversations").await.1["conversations"].clone();
    assert_eq!(go_on().await, json!([]));
    opens(&hub, "todo").await;
    let mut names = Vec::new();
    for conversation in ["assistant", "assistant:todo"] {
        let run = hub.run(conversation, "Yes?").await;
        let goes = runner.hears().await;
        names.push(goes["conversation"].clone());
        if conversation == "assistant" {
            hub.ends(&run, "Yes.").await;
        }
    }
    let mut both = names.clone();
    both.sort_by_key(Value::to_string);
    assert_eq!(go_on().await, json!(both));
    assert_eq!(hub.asks("DELETE", "/api/chat/tiles/todo", Value::Null).await.0, 200);
    assert_eq!(go_on().await, json!([names[0]]));
    // One that begins anew has another name, and nobody asks for the old one again.
    assert_eq!(hub.asks("POST", "/api/chat/new", json!({ "conversation": "assistant" })).await.0, 200);
    let anew = go_on().await;
    assert!(anew.as_array().unwrap().len() == 1 && anew[0] != names[0], "{anew}");
    assert_eq!(hub.asks("GET", "/api/workspace/conversations", Value::Null).await.0, 403);
}

#[tokio::test]
async fn a_message_whose_chat_went_meanwhile_is_not_answered() {
    let (hub, mut runner) = world().await;
    opens(&hub, "todo").await;
    let going = hub.run("assistant", "One").await;
    hub.run("assistant:todo", "Two").await;
    let after = hub.run("assistant", "Three").await;
    runner.heard().await;
    hub.change(|_, own| Ok(own.delete::<TileChat>("todo")?)).await;
    hub.ends(&going, "Yes.").await;
    assert_eq!(runner.hears().await["run"], json!(after));
    let left = hub.change(|_, own| Ok(kept_messages(own, "assistant:todo")?.len())).await;
    assert_eq!(left, 0);
}

//! What people and their assistants say to each other away from the board.

use serde_json::{Value, json};
use tilee_channels::{Channel, Remark};
use tilee_chat::Standing;
use tilee_rules::say;
use tilee_stand_ins::TelegramStandIn;

use crate::hub::{Hub, PHONE, Page, routine, said, tile_chat};

/// What the bot says to Anna, once there are so many texts.
async fn told(hub: &Hub, telegram: &TelegramStandIn, all: usize) -> Vec<String> {
    let said = telegram.once(|telegram| Some(telegram.said_to(PHONE)).filter(|said| said.len() >= all)).await;
    hub.kit.work.settled().await;
    assert_eq!(telegram.said_to(PHONE).len(), all);
    said.into_iter().map(|said| said.text).collect()
}

/// The run that Anna's workspace gets next.
async fn goes(runner: &mut Page) -> (String, Value) {
    let trigger = runner.hears().await;
    (trigger["run"].as_str().unwrap_or_else(|| panic!("this is no run: {trigger}")).to_owned(), trigger)
}

impl Hub {
    /// A run of Anna's tells her something: the status, and the answer or the code of what was refused.
    async fn tells(&self, run: &Value, body: Value) -> (u16, Value) {
        let path = format!("/api/workspace/runs/{}/tell", run["run"].as_str().unwrap());
        let (status, answer) = self.posts(run["runToken"].as_str().unwrap(), &path, body).await;
        self.kit.work.settled().await;
        (status, if status == 200 { answer } else { answer["error"]["code"].clone() })
    }
}

#[tokio::test]
async fn what_comes_from_the_phone_is_answered_there() {
    let (hub, telegram) = Hub::with_bot().await;
    let mut runner = hub.runner().await;
    telegram.write(PHONE, "What is on today?");
    let (run, trigger) = goes(&mut runner).await;
    assert_eq!(trigger["prompt"], "What is on today?");
    hub.ends(&run, "**Two** things.").await;
    assert_eq!(told(&hub, &telegram, 1).await, ["Two things."]);
    let state = hub.reads("assistant").await;
    assert_eq!(said(&state), [("user", "What is on today?"), ("agent", "**Two** things.")]);
    assert_eq!((&state["messages"][0]["channel"], &state["messages"][1]["channel"]), (&json!("telegram"), &Value::Null));

    // Why there is no answer, too.
    telegram.write(PHONE, "And tomorrow?");
    let (run, _) = goes(&mut runner).await;
    hub.says(&run, json!([{ "type": "end", "ok": false, "text": "", "error": { "kind": "crash", "message": "The agent broke." } }])).await;
    assert_eq!(told(&hub, &telegram, 2).await[1], "The agent broke.");

    // What is asked on the board is answered there alone.
    let run = hub.run("assistant", "Hi").await;
    hub.ends(&run, "Hello").await;
    telegram.write(PHONE, "/new");
    assert_eq!(told(&hub, &telegram, 3).await[2], said(&hub.reads("assistant").await).last().unwrap().1);
}

#[tokio::test]
async fn a_routine_tells_its_person_where_they_let_it() {
    let (hub, telegram) = Hub::with_bot().await;
    let mut runner = hub.runner().await;
    let does = async |runner: &mut Page, answer: Value| {
        hub.starts(routine()).await.unwrap();
        let (run, _) = goes(runner).await;
        hub.says(&run, json!([answer])).await;
        hub.kit.work.settled().await;
        hub.ended().last().unwrap().told_on.clone()
    };
    let says = |text: &str| json!({ "type": "end", "ok": true, "text": text });
    assert_eq!(does(&mut runner, says("Nowhere")).await, []);
    let standing = Standing { tile: Some("todo".to_owned().try_into().unwrap()), tells: vec![Channel::Telegram], ..Standing::default() };
    hub.routines.lock().unwrap().insert("r1", standing);
    assert_eq!(does(&mut runner, says("The *ficus*.")).await, [Channel::Telegram]);
    // Why it has no answer stands where the routines are.
    does(&mut runner, json!({ "type": "end", "ok": false, "text": "", "error": { "kind": "crash", "message": "The agent broke." } })).await;
    // In the chat about its tile, that is said with it.
    hub.has("anna", tile_chat("todo")).await;
    assert_eq!(does(&mut runner, says("Dry again.")).await, [Channel::Telegram]);
    assert_eq!(told(&hub, &telegram, 2).await, ["Plants\n\nThe ficus.", "todo\nPlants\n\nDry again."]);

    // Its agent hears that what it suggests does not go along.
    hub.starts(routine()).await.unwrap();
    let (run, trigger) = goes(&mut runner).await;
    let next = hub.posts(trigger["runToken"].as_str().unwrap(), &format!("/api/workspace/runs/{run}/next"), json!({ "texts": ["Done"] })).await;
    assert_eq!(next, (200, json!({ "shown": true, "also": ["telegram"] })));
}

#[tokio::test]
async fn nothing_of_a_removed_chat_goes_to_the_phone() {
    let (hub, telegram) = Hub::with_bot().await;
    let mut runner = hub.runner().await;
    let mut chat = tile_chat("todo");
    chat.0["threadId"] = json!(7);
    hub.has("anna", chat).await;
    telegram.with_topics(true);
    telegram.message(PHONE, json!({ "text": "Milk", "message_thread_id": 7, "is_topic_message": true }));
    let (run, _) = goes(&mut runner).await;
    assert_eq!(said(&hub.reads("assistant:todo").await), [("user", "Milk")]);
    hub.asks("DELETE", "/api/chat/tiles/todo", Value::Null).await;
    assert_eq!(hub.says(&run, json!([{ "type": "end", "ok": true, "text": "Noted" }])).await.0, 404);
    hub.kit.work.settled().await;
    assert!(telegram.said_to(PHONE).is_empty());
}

#[tokio::test]
async fn a_file_comes_along_unless_the_workspace_cannot_take_it() {
    let (hub, telegram) = Hub::with_bot().await;
    let mut runner = hub.runner().await;
    let sends = |id: &str, caption: &str| {
        telegram.file(id, b"%PDF-1.7", 8);
        telegram.message(PHONE, json!({ "caption": caption, "document": { "file_id": id, "file_name": "bill.pdf", "file_size": 8 } }));
    };
    sends("one", "Read this");
    let refused = told(&hub, &telegram, 1).await;
    assert!(refused[0].contains("files cannot reach your workspace now"), "{refused:?}");
    sends("two", "/new");
    let refused = told(&hub, &telegram, 2).await;
    assert!(refused[1].contains("a command takes no files"), "{refused:?}");
    // Neither was fetched.
    assert!(telegram.asked("getFile").is_empty());

    hub.has_file_space().await;
    sends("three", "Read this");
    let (_, trigger) = goes(&mut runner).await;
    assert_eq!((&trigger["prompt"], &trigger["attachments"][0]["name"]), (&json!("Read this"), &json!("bill.pdf")));
    let state = hub.reads("assistant").await;
    let file = &state["messages"][0]["attachments"][0];
    assert_eq!((&file["name"], &file["type"], &file["size"]), (&json!("bill.pdf"), &json!("application/pdf"), &json!(8)));
}

#[tokio::test]
async fn an_assistant_tells_its_person_something_five_times_a_run() {
    let (hub, telegram) = Hub::with_bot().await;
    let mut runner = hub.runner().await;
    hub.run("assistant", "Remind me").await;
    let (id, run) = goes(&mut runner).await;
    for (body, code) in [
        (json!({ "text": " \n" }), "invalid_body"),
        (json!({ "text": "x".repeat(8001) }), "invalid_body"),
        (json!({ "text": "x", "files": ["a.png"] }), "invalid_body"),
        (json!({ "text": "x", "files": vec!["file:000000000000000000000000"; 5] }), "invalid_body"),
        (json!({ "text": "x", "files": ["file:000000000000000000000000"] }), "unknown_file"),
    ] {
        assert_eq!(hub.tells(&run, body).await.1, code);
    }
    let went = (200, json!({ "told": [{ "channel": "telegram", "sent": true }] }));
    for text in ["Leave *now*.", "2", "3", "4"] {
        assert_eq!(hub.tells(&run, json!({ "text": text })).await, went);
    }
    // Two at once, of which one is too many.
    let both = tokio::join!(hub.tells(&run, json!({ "text": "5" })), hub.tells(&run, json!({ "text": "6" })));
    let both = [both.0, both.1];
    assert!(both.contains(&went) && both.contains(&(429, json!("tell_limit"))), "{both:?}");
    assert_eq!(told(&hub, &telegram, 5).await[..4], ["Leave now.", "2", "3", "4"]);
    let state = hub.reads("assistant").await;
    assert_eq!(said(&state)[..2], [("user", "Remind me"), ("told", "Leave *now*.")]);
    let shown = &state["messages"][1];
    assert_eq!((&shown["channel"], &shown["run"]), (&json!("telegram"), &json!(id)));

    // Nobody else tells her anything for it, and nobody tells her anything where she does not want it.
    let path = format!("/api/workspace/runs/{id}/tell");
    assert_eq!(hub.posts("bw_anna", &path, json!({ "text": "x" })).await.1["error"]["code"], "run_token_required");
    let (_, other) = {
        hub.ends(&id, "Done").await;
        hub.run("assistant", "Once more").await;
        goes(&mut runner).await
    };
    assert_eq!(hub.posts(other["runToken"].as_str().unwrap(), &path, json!({ "text": "x" })).await.1["error"]["code"], "unknown_run");
    hub.kit.change_all(|everyone| Ok(everyone.db().execute("UPDATE channel_links SET assistant = 0", [])?)).await.unwrap();
    for _ in 0..6 {
        assert_eq!(hub.tells(&other, json!({ "text": "x" })).await, (409, json!("no_channel")));
    }
    // What the run says when it ends is no such text.
    assert_eq!(telegram.said_to(PHONE).len(), 5);
}

#[tokio::test]
async fn what_did_not_reach_the_person_stands_in_the_chat_that_it_concerns() {
    let hub = Hub::new().await;
    hub.has("anna", tile_chat("todo")).await;
    let _runner = hub.runner().await;
    let run = hub.starts(routine()).await.unwrap().id;
    for tile in [Some("todo"), Some("gone"), None] {
        let sentence = say!("channel.telegram.refused");
        hub.kit.tell(&Remark { account: "anna".into(), channel: Channel::Telegram, sentence, run: Some(run.as_str().into()), tile_chat: tile.map(Into::into) });
    }
    hub.kit.work.settled().await;
    let (about, board) = (hub.reads("assistant:todo").await, hub.reads("assistant").await);
    let kinds = |state: &Value| said(state).iter().map(|(kind, _)| (*kind).to_owned()).collect::<Vec<_>>();
    assert_eq!((kinds(&about), kinds(&board)), (vec!["channel".to_owned()], vec!["channel".to_owned(); 2]));
    let shown = &about["messages"][0];
    assert_eq!((&shown["channel"], &shown["run"], &shown["textSaid"]["code"]), (&json!("telegram"), &json!(run), &json!("channel.telegram.refused")));
}

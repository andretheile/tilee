//! What is asked of the agents while they are busy, or away.

mod support;

use serde_json::{Value, json};
use support::{Access, Agents, Chosen, Hub, NOW, TileChat};
use tilee_chat::{Conversation, NoAgent, Notice, Origin, Routine, Status};
use tilee_rules::agents::Agent;
use tilee_rules::say;

fn routine() -> Routine {
    Routine { id: "r1".into(), title: "Plants".into(), prompt: "Which plants need water?".into(), quiet: false, tile: None }
}

/// What each message says, with who says it or what it is about.
fn said(state: &Value) -> Vec<(&str, &str)> {
    let messages = state["messages"].as_array().unwrap();
    messages.iter().map(|message| (message["notice"].as_str().or(message["role"].as_str()).unwrap(), message["text"].as_str().unwrap())).collect()
}

#[tokio::test]
async fn a_message_waits_for_its_turn_and_every_page_sees_it() {
    let hub = Hub::new().await;
    let mut page = hub.page();
    let answer = hub.writes("builder", "  Add a clock ").await;
    let (message, run) = (&answer["message"], &answer["run"]);
    assert_eq!(*message, json!({ "id": message["id"], "conversation": "builder", "role": "user", "text": "Add a clock", "at": NOW, "run": run["id"] }));
    let waits = json!({ "id": run["id"], "conversation": "builder", "origin": "chat", "status": "queued", "agent": "claude", "startedAt": null, "endedAt": null, "error": null });
    assert_eq!(*run, waits);
    assert!(message["id"].as_str().unwrap().starts_with("msg_") && run["id"].as_str().unwrap().starts_with("run_"));

    let shown = json!({ "conversation": "builder", "run": run, "queued": 1, "queuedInMode": 1 });
    assert_eq!(page.heard().await, [json!({ "conversation": "builder", "message": message }), shown]);
    let state = json!({ "conversation": "builder", "messages": [message], "run": null, "queued": 1, "queuedInMode": 1 });
    assert_eq!(hub.reads("builder").await, state);
    assert_eq!(hub.asks("GET", "/api/chat", Value::Null).await.1["conversation"], "assistant");
}

#[tokio::test]
async fn a_message_that_is_sent_again_is_taken_once() {
    let hub = Hub::new().await;
    let body = json!({ "text": "Add a clock", "key": "k".repeat(24) });
    let first = hub.asks("POST", "/api/chat/messages", body.clone()).await;
    let mut page = hub.page();
    assert_eq!(hub.asks("POST", "/api/chat/messages", body.clone()).await, first);
    // It is the same answer when no agent could take one any more.
    hub.has("anna", Agents(json!({ "agents": {}, "at": NOW }))).await;
    assert_eq!(hub.asks("POST", "/api/chat/messages", body).await, first);
    assert!(page.heard().await.is_empty());
    assert_eq!(hub.reads("assistant").await["messages"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn five_wait_for_each_agent_at_the_most() {
    let hub = Hub::new().await;
    hub.has("anna", TileChat(json!({ "widget": "todo" }))).await;
    for text in ["1", "2", "3", "4"] {
        hub.writes("assistant", text).await;
    }
    hub.writes("assistant:todo", "5").await;
    for conversation in ["assistant", "assistant:todo"] {
        assert_eq!(hub.refused("POST", "/api/chat/messages", json!({ "text": "6", "conversation": conversation })).await, (429, "queue_full".into()));
    }
    let state = hub.reads("assistant:todo").await;
    assert_eq!((&state["queued"], &state["queuedInMode"]), (&json!(1), &json!(5)));
    // The builder has a queue of its own.
    hub.writes("builder", "1").await;
}

#[tokio::test]
async fn a_message_that_cannot_be_one_is_refused() {
    let hub = Hub::new().await;
    for (body, refusal) in [
        (json!({ "text": "   " }), "empty_message"),
        (json!({ "text": "é".repeat(8001) }), "message_too_long"),
        (json!({ "text": 42 }), "invalid_body"),
        (json!({ "text": "Hi", "conversation": "assistant:No Tile" }), "invalid_body"),
        (json!({ "text": "Hi", "key": "short" }), "invalid_body"),
    ] {
        assert_eq!(hub.refused("POST", "/api/chat/messages", body).await, (400, refusal.into()));
    }
    hub.writes("assistant", &"é".repeat(8000)).await;
    for (method, path) in [("GET", "/api/chat?conversation=assistant:todo"), ("POST", "/api/chat/new"), ("POST", "/api/chat/messages")] {
        assert_eq!(hub.refused(method, path, json!({ "text": "Hi", "conversation": "assistant:todo" })).await, (404, "unknown_tile_chat".into()));
    }
    assert_eq!(hub.refused("GET", "/api/chat?conversation=nobody", Value::Null).await, (400, "invalid_conversation".into()));
}

#[tokio::test]
async fn no_message_is_taken_that_no_agent_could_answer() {
    let hub = Hub::new().await;
    let claude = |installed: bool, signed_in: Value| Agents(json!({ "agents": { "claude": { "installed": installed, "signedIn": signed_in } }, "at": NOW }));
    let access = |until: Value, paused: bool, paused_until: Value| Access(json!({ "agent": "claude", "signedInUntil": until, "paused": paused, "pausedUntil": paused_until }));
    let refused = async || hub.refused("POST", "/api/chat/messages", json!({ "text": "Hi" })).await;
    let starts = async || hub.change(|chat, own| chat.start(own, routine())).await.map(|run| run.status);

    hub.has("anna", claude(true, json!(false))).await;
    assert_eq!((refused().await, starts().await), ((409, "not_signed_in".into()), Err(NoAgent::SignedOut(Agent::Claude))));
    // That its time is up says more than that it is signed out.
    hub.has("anna", access(json!(NOW), false, Value::Null)).await;
    assert_eq!((refused().await, starts().await), ((409, "agent_unavailable".into()), Err(NoAgent::TimeUp(Agent::Claude))));
    hub.has("anna", access(Value::Null, true, Value::Null)).await;
    assert_eq!((refused().await, starts().await), ((409, "agent_unavailable".into()), Err(NoAgent::Paused(Agent::Claude))));
    hub.has("anna", claude(false, Value::Null)).await;
    assert_eq!((refused().await, starts().await), ((409, "no_active_agent".into()), Err(NoAgent::NoneChosen)));

    // A pause ends by itself. An agent that cannot say whether it is signed in is tried.
    hub.has("anna", access(Value::Null, true, json!(NOW))).await;
    hub.has("anna", claude(true, Value::Null)).await;
    assert_eq!(starts().await, Ok(Status::Queued));
    // One that nobody chose answers the chat, but does no routine.
    hub.has("anna", Chosen(json!({ "agent": "claude", "by": "takeover" }))).await;
    assert_eq!(starts().await, Err(NoAgent::TookOver(Agent::Claude)));
    hub.writes("assistant", "Hi").await;
    // One that is offered no more is none.
    hub.has("anna", Chosen(json!({ "agent": "cursor", "by": "user" }))).await;
    assert_eq!(refused().await, (409, "no_active_agent".into()));
}

#[tokio::test]
async fn a_run_that_waits_can_be_stopped() {
    let hub = Hub::new().await;
    let run = hub.writes("assistant", "Never mind").await["run"]["id"].as_str().unwrap().to_owned();
    let cancel = format!("/api/chat/runs/{run}/cancel");
    let mut page = hub.page();
    let (status, answer) = hub.asks("POST", &cancel, Value::Null).await;
    let error = json!({ "kind": "cancelled", "message": "Cancelled before it started.", "messageSaid": { "code": "chat.cancelled_before" } });
    assert_eq!((status, &answer["stopping"], &answer["run"]["status"], &answer["run"]["endedAt"]), (200, &json!(false), &json!("cancelled"), &json!(NOW)));
    assert_eq!(answer["run"]["error"], error);

    let state = hub.reads("assistant").await;
    assert_eq!((said(&state), &state["queued"]), (vec![("user", "Never mind"), ("cancelled", "Cancelled before it started.")], &json!(0)));
    assert_eq!(state["messages"][1]["run"], json!(run));
    let heard = page.heard().await;
    assert_eq!((&heard[0]["message"], &heard[1]["run"], heard.len()), (&state["messages"][1], &answer["run"], 2));
    let ended = hub.ended();
    assert_eq!((&*ended[0].account, &ended[0].run.id, ended[0].run.status, ended.len()), ("anna", &run, Status::Cancelled, 1));

    assert_eq!(hub.refused("POST", &cancel, Value::Null).await, (409, "run_ended".into()));
    assert_eq!(hub.refused("POST", "/api/chat/runs/run_unknown0/cancel", Value::Null).await, (404, "unknown_run".into()));
    assert_eq!(hub.ended().len(), 1);
}

#[tokio::test]
async fn a_routine_waits_like_a_message() {
    let hub = Hub::new().await;
    hub.has("anna", TileChat(json!({ "widget": "plants" }))).await;
    let tile = |name: &str| Some(name.try_into().unwrap());
    let (board, plants) = (Routine { tile: tile("todo"), ..routine() }, Routine { tile: tile("plants"), quiet: true, ..routine() });
    let started = hub.change(move |chat, own| Ok([chat.start(own, board)?.unwrap(), chat.start(own, plants)?.unwrap()])).await;
    // It answers in the chat about its tile, if somebody opened one.
    assert_eq!(started.each_ref().map(|run| run.conversation.to_string()), ["assistant", "assistant:plants"]);
    assert!(started.iter().all(|run| run.origin == Origin::Routine && run.routine.as_ref().unwrap().title == "Plants"));
    assert_eq!(hub.change(|chat, own| chat.underway(own)).await, started);

    let [loud, quiet] = started.map(|run| run.id);
    hub.change(move |chat, own| Ok((chat.stop(own, &loud)?.unwrap(), chat.stop(own, &quiet)?.unwrap()))).await;
    let state = hub.reads("assistant").await;
    assert_eq!((said(&state), &state["messages"][0]["routine"]), (vec![("cancelled", "Cancelled before it started.")], &json!({ "id": "r1", "title": "Plants" })));
    // A quiet one does not say why it did nothing.
    assert!(said(&hub.reads("assistant:plants").await).is_empty());
    assert_eq!((hub.ended().len(), hub.change(|chat, own| chat.underway(own)).await.len()), (2, 0));
}

#[tokio::test]
async fn a_new_conversation_begins_once() {
    let hub = Hub::new().await;
    let new = async |body| hub.asks("POST", "/api/chat/new", body).await;
    let first = new(Value::Null).await;
    assert_eq!((first.0, &first.1["message"]["notice"], &first.1["message"]["text"]), (200, &json!("conversation"), &json!("New conversation")));
    let mut page = hub.page();
    assert_eq!(new(json!({ "conversation": "assistant" })).await, first);
    assert!(page.heard().await.is_empty());
    hub.change(|chat, own| chat.notice(own, Conversation::Assistant, Notice::Workspace, say!("chat.stopped"))).await;
    assert_ne!(new(json!({})).await, first);
    assert_eq!(said(&hub.reads("assistant").await), [("conversation", "New conversation"), ("workspace", "Stopped."), ("conversation", "New conversation")]);
    assert_eq!(page.heard().await.len(), 2);
}

#[tokio::test]
async fn whose_builder_is_switched_off_writes_to_the_assistant() {
    let hub = Hub::new().await;
    let off = hub.kit.change_all(|everyone| Ok(everyone.db().execute("UPDATE users SET builder_off_at = 'x' WHERE id = 'anna'", [])?));
    off.await.unwrap();
    let body = json!({ "text": "Hi", "conversation": "builder" });
    for path in ["/api/chat/messages", "/api/chat/new"] {
        assert_eq!(hub.refused("POST", path, body.clone()).await, (403, "builder_off".into()));
    }
    hub.writes("assistant", "Hi").await;
    // It is hers, whichever account she acts for.
    hub.kit.change_all(|everyone| Ok(everyone.db().execute("UPDATE sessions SET acting_as = 'club'", [])?)).await.unwrap();
    assert_eq!(hub.refused("POST", "/api/chat/messages", body).await, (403, "builder_off".into()));
    hub.writes("assistant", "Hi, club").await;
    assert_eq!(said(&hub.reads("assistant").await), [("user", "Hi, club")]);
}

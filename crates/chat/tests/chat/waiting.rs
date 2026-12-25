//! What is asked of the agents while they are busy, or away.

use serde_json::{Value, json};
use tilee_chat::{Conversation, NoAgent, Notice, Origin, Routine, Run, Standing, Status};
use tilee_rules::agents::Agent;
use tilee_rules::say;
use tilee_storage::Refusal;

use crate::hub::{Agents, Chosen, Hub, NOW, access, routine, said, tile_chat};

#[tokio::test]
async fn a_message_waits_for_its_turn_and_every_page_sees_it() {
    let (hub, _busy) = Hub::busy().await;
    let mut page = hub.page();
    let answer = hub.writes("assistant", "  Water the fern ").await;
    let (message, run) = (&answer["message"], &answer["run"]);
    assert_eq!(*message, json!({ "id": message["id"], "conversation": "assistant", "role": "user", "text": "Water the fern", "at": NOW, "run": run["id"] }));
    let waits = json!({ "id": run["id"], "conversation": "assistant", "origin": "chat", "status": "queued", "agent": "claude", "startedAt": null, "endedAt": null, "error": null });
    assert_eq!(*run, waits);
    assert!(message["id"].as_str().unwrap().starts_with("msg_") && run["id"].as_str().unwrap().starts_with("run_"));

    let shown = json!({ "conversation": "assistant", "run": run, "queued": 1, "queuedInMode": 1 });
    assert_eq!(page.heard().await, [json!({ "conversation": "assistant", "message": message }), shown]);
    let state = json!({ "conversation": "assistant", "messages": [message], "run": null, "queued": 1, "queuedInMode": 1 });
    assert_eq!(hub.reads("assistant").await, state);
    assert_eq!(hub.asks("GET", "/api/chat", Value::Null).await, (200, state));
}

#[tokio::test]
async fn a_message_that_is_sent_again_is_taken_once() {
    let (hub, _busy) = Hub::busy().await;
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
    let (hub, _busy) = Hub::busy().await;
    hub.has("anna", tile_chat("todo")).await;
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
    let (hub, _busy) = Hub::busy().await;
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
    let (hub, _busy) = Hub::busy().await;
    let claude = |installed: bool, signed_in: Value| Agents(json!({ "agents": { "claude": { "installed": installed, "signedIn": signed_in } }, "at": NOW }));
    let refused = async || hub.refused("POST", "/api/chat/messages", json!({ "text": "Hi" })).await;
    let starts = async || hub.starts(routine()).await.map(|run| run.status);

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
    let (hub, _busy) = Hub::busy().await;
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
    let (hub, _busy) = Hub::busy().await;
    hub.has("anna", tile_chat("plants")).await;
    let of = |tile: &str| Standing { tile: Some(tile.try_into().unwrap()), ..Standing::default() };
    hub.routines.lock().unwrap().extend([("r1", of("todo")), ("r2", of("plants"))]);
    let started = [hub.starts(routine()).await.unwrap(), hub.starts(Routine { id: "r2".into(), quiet: true, ..routine() }).await.unwrap()];
    // It answers in the chat about its tile, if somebody opened one.
    assert_eq!(started.each_ref().map(|run| run.conversation.to_string()), ["assistant", "assistant:plants"]);
    assert!(started.iter().all(|run| run.origin == Origin::Routine && run.routine.as_ref().unwrap().title == "Plants"));
    assert_eq!(hub.change(|chat, own| chat.underway(own)).await[1..], started);

    let [loud, quiet] = started.map(|run| run.id);
    hub.change(move |chat, own| Ok((chat.stop(own, &loud)?.unwrap(), chat.stop(own, &quiet)?.unwrap()))).await;
    let state = hub.reads("assistant").await;
    assert_eq!((said(&state), &state["messages"][0]["routine"]), (vec![("cancelled", "Cancelled before it started.")], &json!({ "id": "r1", "title": "Plants" })));
    // A quiet one does not say why it did nothing.
    assert!(said(&hub.reads("assistant:plants").await).is_empty());
    assert_eq!((hub.ended().len(), hub.change(|chat, own| chat.underway(own)).await.len()), (2, 1));
}

#[tokio::test]
async fn what_a_routine_may_no_longer_do_is_not_done() {
    let (hub, _busy) = Hub::busy().await;
    let run = hub.starts(routine()).await.unwrap();
    let stands = async |run: &Run| hub.chat.stands(&"anna".into(), run.id.clone()).await;
    assert_eq!(stands(&run).await.unwrap(), run);
    let of = run.clone();
    let withdraws = hub.change(move |chat, own| {
        chat.withdraw(own, &of.id, say!("chat.stopped"))?;
        chat.notice_of(own, &of, Notice::Routine, say!("chat.new_conversation"))
    });
    withdraws.await;
    let state = hub.reads("assistant").await;
    assert_eq!(said(&state), [("cancelled", "Stopped."), ("routine", "New conversation")]);
    assert_eq!((&state["messages"][1]["run"], &state["messages"][1]["routine"]["id"]), (&json!(run.id), &json!("r1")));
    assert_eq!((stands(&run).await.unwrap().status, hub.ended().len()), (Status::Cancelled, 1));

    // What goes already goes on.
    let going = hub.change(|chat, own| chat.underway(own)).await.remove(0);
    let id = going.id.clone();
    hub.change(move |chat, own| chat.withdraw(own, &id, say!("chat.stopped"))).await;
    assert_eq!(stands(&going).await.unwrap().status, Status::Running);
    assert_eq!(stands(&Run { id: "run_unknown0".into(), ..going }).await.unwrap_err().code(), "unknown_run");
}

#[tokio::test]
async fn a_new_conversation_begins_once() {
    let (hub, _busy) = Hub::busy().await;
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
    let (hub, _busy) = Hub::busy().await;
    assert_eq!(hub.lets_build("anna", false).await, Ok(true));
    let body = json!({ "text": "Hi", "conversation": "builder" });
    for path in ["/api/chat/messages", "/api/chat/new"] {
        assert_eq!(hub.refused("POST", path, body.clone()).await, (403, "builder_off".into()));
    }
    hub.writes("assistant", "Hi").await;
    // It is hers, whichever account she acts for.
    hub.acts_for("club").await;
    assert_eq!(hub.refused("POST", "/api/chat/messages", body).await, (403, "builder_off".into()));
    hub.writes("assistant", "Hi, club").await;
    assert_eq!(said(&hub.reads("assistant").await), [("user", "Hi, club")]);
}

#[tokio::test]
async fn what_the_builder_still_does_for_somebody_ends_when_it_is_switched_off() {
    let hub = Hub::new().await;
    let (mut annas, mut clubs) = (hub.runner().await, hub.runner_of("club").await);
    let builds = hub.run("builder", "one").await;
    annas.hears().await;
    hub.run("builder", "two").await;
    hub.run("assistant", "one").await;
    annas.hears().await;
    hub.acts_for("club").await;
    let clubs_build = hub.run("builder", "one").await;
    clubs.hears().await;
    // Another manager of the club builds there, too.
    hub.kit.change_all(|everyone| Ok(everyone.db().execute("UPDATE sessions SET user_id = 'ben'", [])?)).await.unwrap();
    let bens = hub.run("builder", "two").await;

    let mut page = hub.page_of("builder");
    assert_eq!(hub.lets_build("anna", false).await, Ok(true));
    for (runner, run) in [(&mut annas, &builds), (&mut clubs, &clubs_build)] {
        let stop = runner.hears().await;
        assert_eq!((&stop["type"], &stop["run"]), (&json!("run-cancel"), &json!(run)));
    }
    let left = |hub: &Hub, account: &str| {
        let chat = hub.chat.clone();
        hub.kit.look(account, move |own| Ok(chat.underway(own)?.into_iter().map(|run| (run.conversation, run.status)).collect::<Vec<_>>()))
    };
    assert_eq!(left(&hub, "anna").await.unwrap(), [(Conversation::Builder, Status::Running), (Conversation::Assistant, Status::Running)]);
    assert_eq!(hub.says_for("club", &clubs_build, json!([{ "type": "end", "ok": true, "text": "" }])).await.0, 200);
    assert_eq!(clubs.hears().await["run"], json!(bens));

    // The pages hear of it when it changes.
    assert_eq!(page.heard().await, [json!({})]);
    assert_eq!(hub.lets_build("anna", false).await, Ok(false));
    assert!(page.heard().await.is_empty());
    assert_eq!(hub.lets_build("anna", true).await, Ok(true));
    assert_eq!(page.heard().await, [json!({})]);
    assert_eq!((hub.lets_build("club", false).await, hub.lets_build("nobody", false).await), (Err(Refusal::NotAPerson), Err(Refusal::NotFound)));
}

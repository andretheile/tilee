//! The server's own AI: who it is there for, when it answers, with which of its models, and what a run of it may ask.

use axum::http::header::{AUTHORIZATION, HOST};
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tilee_chat::{ErrorKind, SignedIn, Status};
use tilee_model::RunWaits;
use tilee_rules::agents::Agent;
use tilee_stand_ins::{Reply, Web};

use crate::hub::{Hub, routine, said};

const ANSWER: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n\ndata: [DONE]\n\n";

/// A hub with a program that has a model.
async fn with_model() -> (Hub, Web) {
    let model = Web::start(None, |_| std::future::ready(Reply::Slowly(vec![(std::time::Duration::ZERO, ANSWER)]))).await;
    (Hub::with_model(model.address).await, model)
}

/// What the runner says of an agent. Of the server's AI it says whether the program for it is there.
fn agent(installed: bool, signed_in: bool) -> Value {
    json!({ "installed": installed, "signedIn": signed_in, "internetLevels": ["off", "open"], "separationRev": 1 })
}

/// Anna's workspace says how these stand, each with whether somebody is signed in to it.
async fn reports(hub: &Hub, agents: &[(&str, bool)]) {
    let states = agents.iter().map(|(name, signed_in)| ((*name).to_owned(), agent(true, *signed_in)));
    assert_eq!(hub.reports(Value::Object(states.collect())).await.0, 200);
    hub.kit.work.settled().await;
}

/// Which agent answers and how that was chosen, those that are there, and the server's AI.
async fn stands(hub: &Hub) -> (Value, Value, Vec<String>, Value) {
    let (_, mut all) = hub.asks("GET", "/api/agents", Value::Null).await;
    let agents = all["agents"].as_object().unwrap().keys().cloned().collect();
    (all["active"].take(), all["activeChosenBy"].take(), agents, all["serverAi"].take())
}

/// The operator decides something about who may use it, and the accounts hear of that.
async fn lets(hub: &Hub, for_chosen: bool, given: Option<bool>) {
    let models = hub.models.clone();
    let sets = hub.kit.change_all(move |everyone| {
        models.keeps_to_chosen(everyone, 1, for_chosen)?;
        given.map(|on| models.gives(everyone, 1, "anna", on)).transpose()
    });
    sets.await.unwrap();
    hub.kit.work.settled().await;
}

/// Asks the model with a key.
async fn asks_model(hub: &Hub, key: &str) -> (StatusCode, String) {
    let request = Request::post("/api/model/v1/chat/completions").header(HOST, "tilee.example").header(AUTHORIZATION, format!("Bearer {key}"));
    let body = json!({ "model": "server", "messages": [{ "role": "user", "content": "Hello" }], "stream": true });
    let answer = hub.answer(request.body(body.to_string().into()).unwrap()).await;
    (answer.status(), String::from_utf8(answer.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap())
}

#[tokio::test]
async fn a_page_sees_who_comes_before_a_run() {
    let (hub, _model) = with_model().await;
    reports(&hub, &[("server", true)]).await;
    let _runner = hub.runner().await;
    let run = hub.run("assistant", "Hello").await;
    let mut page = hub.page_of("chat");
    for before in [Some(2), None] {
        hub.kit.tell(&RunWaits { account: "anna".into(), run: run.as_str().into(), before });
        let waits = json!({ "conversation": "assistant", "run": run, "event": { "type": "waits", "before": before } });
        assert!(page.heard().await.contains(&waits));
        let (_, chat) = hub.asks("GET", "/api/chat?conversation=assistant", Value::Null).await;
        assert_eq!(chat["run"].get("before").cloned(), before.map(Value::from));
    }
    // One that it does not know changes nothing.
    hub.kit.tell(&RunWaits { account: "anna".into(), run: "other".into(), before: Some(1) });
}

#[tokio::test]
async fn it_answers_whoever_has_no_other() {
    let (hub, _model) = with_model().await;
    let (server, claude) = (json!("server"), json!("claude"));
    let offer = json!([{ "model": "org/glimmer:30b", "on": { "is": "server" }, "stands": "there" }]);
    // Anna's Claude was signed out.
    reports(&hub, &[("claude", false), ("server", true)]).await;
    assert_eq!(stands(&hub).await, (server.clone(), json!("takeover"), vec!["claude".into(), "server".into()], offer));
    let words = "Server AI answers the chat now, because Claude was signed out. Routines do not run with Server AI until you choose it.";
    assert_eq!(said(&hub.reads("assistant").await).last(), Some(&("agent", words)));
    // It gives way to one that she signs in to herself, without a word.
    reports(&hub, &[("claude", true), ("server", true)]).await;
    assert_eq!(stands(&hub).await.0, claude);
    assert_eq!(said(&hub.reads("assistant").await).last(), Some(&("agent", words)));
    // But not when she chose it.
    assert_eq!(hub.asks("PUT", "/api/agents/active", json!({ "agent": "server" })).await, (200, json!({ "active": "server" })));
    reports(&hub, &[("claude", true), ("codex", false), ("server", true)]).await;
    assert_eq!(stands(&hub).await.0, server);
    // The operator takes it back.
    lets(&hub, true, None).await;
    assert_eq!(stands(&hub).await, (claude, json!("takeover"), vec!["claude".into(), "codex".into()], json!([])));
    let words = "Claude answers the chat now, because the server's own AI is not there for you any longer. Routines do not run with Claude until you choose it.";
    assert_eq!(said(&hub.reads("assistant").await).last(), Some(&("agent", words)));
    // The conversation began anew when Claude was signed out, as somebody else may sign in. Nobody else has the server's AI.
    assert_eq!(said(&hub.reads("assistant").await).iter().filter(|(who, _)| *who == "conversation").count(), 1);
}

#[tokio::test]
async fn it_is_there_where_its_program_is_and_the_operator_lets_it() {
    let (hub, _model) = with_model().await;
    let news = std::sync::Arc::<std::sync::Mutex<Vec<SignedIn>>>::default();
    let hears = std::sync::Arc::clone(&news);
    hub.kit.on(move |one: &SignedIn| hears.lock().unwrap().push(one.clone()));
    lets(&hub, true, None).await;
    // The runner says that its program is there. Only the hub knows whether Anna may use it.
    reports(&hub, &[("claude", false), ("server", true)]).await;
    assert_eq!((stands(&hub).await.2, stands(&hub).await.3, news.lock().unwrap().len()), (vec!["claude".to_owned()], json!([]), 0));
    assert_eq!(hub.refused("PUT", "/api/agents/active", json!({ "agent": "server" })).await, (409, "not_signed_in".into()));
    lets(&hub, true, Some(true)).await;
    assert_eq!((stands(&hub).await.0, news.lock().unwrap().pop().unwrap().agent), (json!("server"), Agent::Server));
    lets(&hub, true, Some(false)).await;
    lets(&hub, false, None).await;
    assert_eq!(stands(&hub).await.2, ["claude", "server"]);
    // A workspace without the program for it.
    assert_eq!(hub.reports(json!({ "claude": agent(true, false), "server": agent(false, true) })).await.0, 200);
    assert_eq!((stands(&hub).await.2, stands(&hub).await.3), (vec!["claude".to_owned()], json!([{ "model": "org/glimmer:30b", "on": { "is": "server" }, "stands": "there" }])));
    // A server without a model says nothing of it, whatever the runner has.
    let hub = Hub::new().await;
    reports(&hub, &[("server", true)]).await;
    assert_eq!((stands(&hub).await.2, stands(&hub).await.3), (vec![], json!([])));
}

/// The model of a computer may take an hour to come. Its AI is one to choose by then, and says that it is not there yet.
#[tokio::test]
async fn it_can_be_chosen_while_its_model_still_comes() {
    let hub = Hub::with_waits(&[("computerLine", 10)]).await;
    let models = hub.models.clone();
    let code = hub.kit.change_all(move |everyone| models.expects(everyone, "anna")).await.unwrap().code;
    let comes = async |path: &str, token: &str, body: Value| {
        let request = Request::post(path).header(HOST, "tilee.example").header(AUTHORIZATION, format!("Bearer {token}")).header("content-type", "application/json");
        let answer = hub.answer(request.body(body.to_string().into()).unwrap()).await.into_body().collect().await.unwrap().to_bytes();
        hub.kit.work.settled().await;
        serde_json::from_slice::<Value>(&answer).unwrap()
    };
    let secret = code.rsplit('/').next().unwrap();
    let token = comes("/api/model/computer", "", json!({ "secret": secret, "name": "PC", "speaks": 1 })).await["token"].as_str().unwrap().to_owned();
    let line = async |does: Value| comes("/api/model/computer/line", &token, json!({ "does": does, "answers": [], "speaks": 1 })).await;
    reports(&hub, &[("claude", false), ("server", true)]).await;
    let on = json!({ "is": "computer", "name": "PC" });
    line(json!({ "is": "fetching", "model": "glimmer-30b", "percent": 3 })).await;
    assert_eq!((stands(&hub).await.0, stands(&hub).await.3), (json!("server"), json!([{ "model": "glimmer-30b", "on": on, "stands": "comes" }])));
    let mut runner = hub.runner().await;
    hub.writes("assistant", "Hello").await;
    hub.kit.work.settled().await;
    let words = "Not started: the server's own AI is still being set up. Send your message again once it is there.";
    assert!(said(&hub.reads("assistant").await).iter().any(|(_, text)| *text == words), "{:?}", said(&hub.reads("assistant").await));

    line(json!({ "is": "serving", "model": "glimmer-30b", "context": 32_768 })).await;
    assert_eq!(stands(&hub).await.3, json!([{ "model": "glimmer-30b", "on": on, "stands": "there" }]));
    hub.writes("assistant", "Hello again").await;
    assert!(runner.heard().await.iter().any(|trigger| trigger["type"] == "agent-run" && trigger["servedModel"]["name"] == "glimmer-30b"));
}

/// It is in every workspace, as the server's AI works through it. By itself it wants the key of a provider, which is pasted at
/// the page as a code is.
#[tokio::test]
async fn opencode_itself_is_there_for_everybody() {
    let hub = Hub::new().await;
    reports(&hub, &[("claude", false), ("opencode", false)]).await;
    assert_eq!(stands(&hub).await.2, ["claude", "opencode"]);
}

#[tokio::test]
async fn nobody_signs_in_to_it_or_chooses_a_model_that_it_has_not() {
    let (hub, _model) = with_model().await;
    let _runner = hub.runner().await;
    hub.is_protected().await;
    reports(&hub, &[("claude", false), ("server", true)]).await;
    for (method, path, body) in [("POST", "login", Value::Null), ("POST", "logout", Value::Null), ("PUT", "access", json!({ "staySignedIn": 4 }))] {
        assert_eq!(hub.refused(method, &format!("/api/agents/server/{path}"), body).await, (409, "nobody_signs_in".into()), "{path}");
    }
    assert_eq!(hub.refused("POST", "/api/agents/server/check", Value::Null).await, (409, "nothing_to_check".into()));
    let choose = |setting: Value| json!({ "agent": "server", "builder": setting });
    assert_eq!(hub.refused("PUT", "/api/agents/models", choose(json!({ "model": "opus" }))).await.1, "invalid_model");
    assert_eq!(hub.refused("PUT", "/api/agents/models", choose(json!({ "effort": "low" }))).await.1, "invalid_effort");
    for (command, words) in [
        ("/model opus", "“opus” is not one of the server's models that you may use. Choices: org/glimmer:30b."),
        ("/model", "The assistant uses “org/glimmer:30b” (the default). Choices: org/glimmer:30b."),
        ("/model Org/Glimmer:30b", "The assistant now uses “org/glimmer:30b”."),
        ("/effort", "Server AI has no thinking level to choose."),
    ] {
        hub.asks("POST", "/api/chat/messages", json!({ "text": command, "conversation": "assistant" })).await;
        assert_eq!(said(&hub.reads("assistant").await).last(), Some(&("command", words)));
    }
    // By what an administrator calls it, people know it, and choose it. Its own name goes as before.
    let models = hub.models.clone();
    hub.kit.change_all(move |everyone| models.calls(everyone, 1, "Family AI")).await.unwrap();
    hub.kit.work.settled().await;
    assert_eq!(stands(&hub).await.3[0]["title"], "Family AI");
    for (command, words) in [
        ("/model", "The assistant uses “Family AI”. Choices: Family AI."),
        ("/model default", "The assistant uses the default again: “Family AI”."),
        ("/model family ai", "The assistant now uses “Family AI”."),
        ("/model org/glimmer:30b", "The assistant now uses “Family AI”."),
        ("/model opus", "“opus” is not one of the server's models that you may use. Choices: Family AI."),
    ] {
        hub.asks("POST", "/api/chat/messages", json!({ "text": command, "conversation": "assistant" })).await;
        assert_eq!(said(&hub.reads("assistant").await).last(), Some(&("command", words)));
    }
    assert_eq!(hub.asks("GET", "/api/agents/models", Value::Null).await.1["settings"]["server"]["assistant"]["model"], "org/glimmer:30b");
    // Its person may pause it like any other.
    assert_eq!(hub.asks("POST", "/api/agents/server/pause", json!({ "hours": null })).await.1["access"]["paused"], true);
    assert_eq!(hub.refused("POST", "/api/chat/messages", json!({ "text": "Hello", "conversation": "assistant" })).await.1, "agent_unavailable");
}

#[tokio::test]
async fn a_run_has_a_key_to_the_model_for_as_long_as_it_goes() {
    let (hub, model) = with_model().await;
    let mut runner = hub.runner().await;
    reports(&hub, &[("claude", false), ("server", true)]).await;
    let run = hub.run("assistant", "Hello").await;
    let trigger = runner.heard().await.into_iter().find(|trigger| trigger["type"] == "agent-run").unwrap();
    let served = &trigger["servedModel"];
    assert_eq!(
        (&trigger["agent"], &trigger["model"], &served["name"], &served["context"], &served["answer"]),
        (&json!("server"), &Value::Null, &json!("org/glimmer:30b"), &json!(65_536), &json!(16_384))
    );
    let [key, token] = [&served["key"], &trigger["runToken"]].map(|secret| secret.as_str().unwrap());
    assert_eq!(asks_model(&hub, key).await, (StatusCode::OK, ANSWER.to_owned()));
    // The key opens nothing else, and the run's token is none.
    assert_eq!((hub.gets(key, "/api/board").await.0, asks_model(&hub, token).await.0), (401, StatusCode::FORBIDDEN));
    // Only the hash is kept, by which a hub that starts anew knows it.
    let kept = hub
        .kit
        .look("anna", {
            let run = run.clone();
            move |own| crate::hub::kept_run(own, &run)
        })
        .await
        .unwrap()
        .to_string();
    assert!(!kept.contains(key) && kept.contains(&tilee_kit::secrets::hash(key)));
    let hub = hub.again_with(model.address).await;
    assert_eq!(asks_model(&hub, key).await.0, StatusCode::OK);
    // The operator takes it back in the middle of the run.
    lets(&hub, true, None).await;
    assert_eq!(asks_model(&hub, key).await.0, StatusCode::FORBIDDEN);
    lets(&hub, false, None).await;
    hub.ends(&run, "Hi").await;
    let (status, why) = asks_model(&hub, key).await;
    assert!(status == StatusCode::UNAUTHORIZED && why.contains("its run has ended"), "{why}");
    let kept = hub.kit.look("anna", move |own| crate::hub::kept_run(own, &run)).await.unwrap();
    assert!(kept.get("model_key").is_none() && kept.get("token").is_none(), "{kept}");
    assert_eq!(model.asked().len(), 2);
}

#[tokio::test]
async fn a_run_that_waited_does_not_begin_once_it_is_gone() {
    let (hub, _model) = with_model().await;
    reports(&hub, &[("claude", false), ("server", true)]).await;
    // Nobody is there to do it.
    hub.asks("PUT", "/api/agents/active", json!({ "agent": "server" })).await;
    let run = hub.starts(routine()).await.unwrap();
    lets(&hub, true, None).await;
    let _runner = hub.runner().await;
    let ended = hub.ended().into_iter().find(|ended| ended.run.id == run.id).unwrap().run;
    let error = ended.error.unwrap();
    assert_eq!((ended.status, error.kind), (Status::Failed, ErrorKind::Unavailable));
    assert_eq!(error.message, "Not started: the server's own AI is not there for you any longer. Choose another AI in Settings, Your AI.");
}

/// Anna's builder works with another one than her assistant.
#[tokio::test]
async fn each_kind_of_run_has_the_model_that_was_chosen_for_it() {
    let (hub, model) = with_model().await;
    let changes = async |sql: &'static str| hub.kit.change_all(move |everyone| Ok(everyone.db().execute_batch(sql)?)).await.unwrap();
    changes(
        "INSERT INTO models (id, has, name, asks, context, for_chosen, added_at) VALUES (7, 'provider', 'large-5', 'acme/large-5', 200000, 0, '2026-12-24T08:00:00.000Z');
         INSERT INTO model_paid (model, maker, answer, at_once, reads, writes, dollars) VALUES (7, 'Acme', 64000, NULL, 2000, 10000, 5);",
    )
    .await;
    let mut runner = hub.runner().await;
    reports(&hub, &[("claude", false), ("server", true)]).await;
    let models = hub.asks("GET", "/api/agents/models", Value::Null).await.1;
    assert_eq!(models["choices"]["server"], json!({ "efforts": [], "models": ["org/glimmer:30b", "large-5"] }));
    hub.asks("PUT", "/api/agents/models", json!({ "agent": "server", "assistant": { "model": "large-5" } })).await;
    let mut served = async |conversation: &str| {
        let run = hub.run(conversation, "Hello").await;
        let trigger = runner.heard().await.into_iter().find(|trigger| trigger["type"] == "agent-run").unwrap();
        hub.ends(&run, "Hi").await;
        (trigger["servedModel"]["name"].clone(), trigger["servedModel"]["key"].as_str().unwrap().to_owned(), trigger["model"].clone())
    };
    assert_eq!(served("builder").await.0, "org/glimmer:30b");
    let (name, _, plain) = served("assistant").await;
    assert_eq!((name, plain), (json!("large-5"), Value::Null));
    // What a run asks goes to its own model, also when another one is chosen in the middle of it.
    let run = hub.run("assistant", "Hello").await;
    let trigger = runner.heard().await.into_iter().find(|trigger| trigger["type"] == "agent-run").unwrap();
    hub.asks("PUT", "/api/agents/models", json!({ "agent": "server", "assistant": null })).await;
    let (status, why) = asks_model(&hub, trigger["servedModel"]["key"].as_str().unwrap()).await;
    assert!(status == StatusCode::CONFLICT && why.contains("the key for this AI model"), "{status} {why}");
    assert_eq!(model.asked().len(), 0);
    hub.ends(&run, "Hi").await;

    // Its limit is reached, or it is there no longer: nothing begins, and nothing goes to another one.
    hub.asks("PUT", "/api/agents/models", json!({ "agent": "server", "assistant": { "model": "large-5" } })).await;
    let last = async || {
        hub.writes("assistant", "Hello").await;
        hub.kit.work.settled().await;
        let read = hub.reads("assistant").await;
        said(&read).last().unwrap().1.to_owned()
    };
    changes("INSERT INTO model_spent (model, account, month, spent) VALUES (7, 'anna', '2026-12', 5000000000); UPDATE models SET title = 'The good one' WHERE id = 7").await;
    assert_eq!(last().await, "Not started: your $5 for “The good one” this month are used up. Choose another model in Settings, Your AI, or wait until next month.");
    changes("UPDATE models SET for_chosen = 1 WHERE id = 7").await;
    assert_eq!(last().await, "Not started: the AI model that you chose is not there for you any longer. Choose another one in Settings, Your AI.");
}

#[tokio::test]
async fn it_is_no_sign_in_to_end_with_the_workspace() {
    let (hub, _model) = with_model().await;
    let mut runner = hub.runner().await;
    reports(&hub, &[("server", true)]).await;
    runner.heard().await;
    hub.chat.signs_out("anna").await.unwrap();
    assert!(runner.heard().await.is_empty());
}

/// An agent speaks of the server's models as its person knows them, and so does what it proposes.
#[tokio::test]
async fn an_agent_proposes_a_model_by_what_it_is_called() {
    let (hub, _model) = with_model().await;
    let mut runner = hub.runner().await;
    hub.is_protected().await;
    let sets = hub.kit.change_all(|everyone| {
        Ok(everyone.db().execute_batch(
            "UPDATE models SET title = 'Family AI' WHERE id = 1;
             INSERT INTO models (id, has, name, asks, context, for_chosen, added_at, title) VALUES (7, 'computer', 'large-5', 'large-5', 65536, 0, '2026-12-24T08:00:00.000Z', 'The good one');
             INSERT INTO model_computers (model, token, name, connected_at) VALUES (7, 'none', 'PC', '2026-12-24T08:00:00.000Z');",
        )?)
    });
    sets.await.unwrap();
    reports(&hub, &[("server", true)]).await;
    let run = hub.run("assistant", "Use the good one").await;
    let trigger = runner.heard().await.into_iter().find(|trigger| trigger["type"] == "agent-run").unwrap();
    let token = trigger["runToken"].as_str().unwrap();
    let settings = hub.gets(token, "/api/workspace/settings").await.1["settings"].take();
    let of = settings.as_array().unwrap().iter().find(|setting| setting["name"] == "model.assistant").unwrap();
    assert_eq!((&of["now"], &of["default"], &of["choices"]), (&json!("default"), &json!("Family AI"), &json!(["Family AI", "The good one"])));

    let path = format!("/api/workspace/runs/{run}/settings");
    let wants = async |model: &str| hub.posts(token, &path, json!({ "set": { "model.assistant": model } })).await;
    let (status, refused) = wants("opus").await;
    assert_eq!((status, &refused["error"]["message"]), (400, &json!("model.assistant is one of Family AI, The good one, default")));
    let change = |value: &str| json!([{ "name": "model.assistant", "value": value, "agent": "server", "now": "default" }]);
    assert_eq!(wants("the good one").await, (201, json!({ "shown": true, "changes": change("The good one") })));
    // The page sets it by its own name.
    assert_eq!(hub.asks("GET", "/api/chat/settings", Value::Null).await.1["proposals"][0]["changes"], change("large-5"));
}

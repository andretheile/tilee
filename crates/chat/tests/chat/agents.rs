//! Which agents there are, which of them answers, and for how long each may.

use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use tilee_chat::{Conversation, NoAgent, SignedIn, Status, Wrote};
use tilee_rules::agents::Agent;

use crate::hub::{Chosen, Hub, NOW, Page, routine, said, tile_chat};

const HOUR: i64 = 60 * 60_000;

/// An agent as a runner reports it.
fn agent(signed_in: impl Into<Value>) -> Value {
    json!({ "installed": true, "version": "1.0", "signedIn": signed_in.into(), "method": null, "expiresAt": null, "detail": "", "internetLevels": ["off", "search"], "separationRev": 1, "models": [] })
}

async fn reports(hub: &Hub, agents: Value) {
    assert_eq!(hub.reports(agents).await, (200, json!({ "ok": true })));
}

async fn agents(hub: &Hub) -> Value {
    hub.asks("GET", "/api/agents", Value::Null).await.1
}

/// What the workspace was told since, without the ids.
async fn told(runner: &mut Page) -> Vec<Value> {
    let without_id = |mut trigger: Value| trigger.as_object_mut().unwrap().remove("id").map(|_| trigger).unwrap();
    runner.heard().await.into_iter().map(without_id).collect()
}

fn set(agent: &str, stay: Value, until: Value) -> Value {
    json!({ "type": "access-set", "agent": agent, "staySignedIn": stay, "signedInUntil": until })
}

#[tokio::test]
async fn a_sign_in_that_ends_soon_is_among_the_notices() {
    let hub = Hub::new().await;
    // It is eight o’clock on the 24th.
    let ends = |at: &str, signed_in: Value| {
        let mut state = agent(true);
        (state["expiresAt"], state["signedIn"]) = (at.into(), signed_in);
        state
    };
    let states = [
        ("claude", ends("2026-12-27T09:00:00+01:00", json!(true))),
        ("codex", ends("2026-12-24T07:59:59Z", Value::Null)),
        ("copilot", ends("2026-12-27T08:00:00.001Z", json!(true))),
        ("opencode", ends("2026-12-24T07:00:00Z", json!(false))),
    ];
    reports(&hub, json!(std::collections::BTreeMap::from(states))).await;
    let (_, list) = hub.asks("GET", "/api/notices", Value::Null).await;
    let notices = list["notices"].as_array().unwrap().iter().map(|notice| ["key", "at", "expiresAt", "ended", "group"].map(|field| notice[field].clone()));
    assert_eq!(
        notices.collect::<Vec<_>>(),
        [
            [json!("signin:claude:2026-12-27T09:00:00+01:00"), json!("2026-12-27T08:00:00.000Z"), json!("2026-12-27T09:00:00+01:00"), json!(false), json!("waiting")],
            [json!("signin:codex:2026-12-24T07:59:59Z"), json!("2026-12-24T07:59:59.000Z"), json!("2026-12-24T07:59:59Z"), json!(true), json!("waiting")],
        ]
    );
}

#[tokio::test]
async fn a_report_is_shown_and_told_when_it_is_another() {
    let hub = Hub::new().await;
    // The workspace was there before.
    drop(hub.runner().await);
    hub.told(&mut hub.page()).await;
    let mut page = hub.page();
    let (claude, codex) = (agent(true), agent(false));
    let sent = json!({ "claude": claude, "codex": codex, "cursor": agent(true), "newer": agent(true) });
    reports(&hub, sent.clone()).await;
    assert_eq!(hub.told(&mut page).await, ["agents", "notices"]);
    let access = json!({ "staySignedIn": "always", "signedInUntil": null, "paused": false, "pausedUntil": null });
    let separation = json!({
        "commands": "unconfirmed", "tools": "unconfirmed", "network": "unconfirmed", "version": null, "separationRev": null, "checkedAt": null, "checking": null, "problem": null,
        "internet": "search", "incomplete": false, "unfinished": [], "keptFrom": {},
    });
    let shows = |mut state: Value| {
        (state["access"], state["separation"]) = (access.clone(), separation.clone());
        state
    };
    let shown = json!({
        "separateUsers": false, "agents": { "claude": shows(claude), "codex": shows(codex) }, "active": "claude", "activeChosenBy": "user", "serverAi": [],
        "workspace": { "online": false, "lastSeen": NOW }, "login": null
    });
    assert_eq!(agents(&hub).await, shown);
    reports(&hub, sent).await;
    assert!(hub.told(&mut page).await.is_empty());

    let mut listed = agent(true);
    listed["models"] = json!(["opus", "a b", "someone@example.org"]);
    reports(&hub, json!({ "claude": listed })).await;
    assert_eq!(hub.told(&mut page).await, ["agents", "notices", "models"]);
    assert_eq!(agents(&hub).await["agents"]["claude"]["models"], json!(["opus"]));
    assert_eq!(hub.reports(json!({ "Not An Agent": agent(true) })).await.1["error"]["code"], "invalid_body");
    let path = "/api/workspace/agents";
    assert_eq!((hub.refused("PUT", path, json!({ "agents": {} })).await.0, hub.posts("bw_anna", "/api/agents/claude/resume", Value::Null).await.0), (403, 403));
}

#[tokio::test]
async fn a_person_chooses_among_the_agents_that_are_there() {
    let hub = Hub::new().await;
    reports(&hub, json!({ "claude": agent(true), "codex": agent(false), "grok": agent(Value::Null), "copilot": { "installed": false, "signedIn": null, "internetLevels": [], "separationRev": 1 } })).await;
    let chooses = async |agent: &str| hub.asks("PUT", "/api/agents/active", json!({ "agent": agent })).await;
    for (agent, status, code) in [("cursor", 400, "invalid_agent"), ("opencode", 404, "unknown_agent"), ("copilot", 404, "unknown_agent"), ("codex", 409, "not_signed_in")] {
        let (is, body) = chooses(agent).await;
        assert_eq!((is, body["error"]["code"].as_str().unwrap()), (status, code), "{agent}");
    }
    let mut page = hub.page();
    // One that cannot say whether it is signed in may be chosen, and stays.
    assert_eq!(chooses("grok").await, (200, json!({ "active": "grok" })));
    assert_eq!(hub.told(&mut page).await, ["agents"]);
    reports(&hub, json!({ "claude": agent(true), "grok": agent(Value::Null) })).await;
    assert_eq!(agents(&hub).await["active"], "grok");
}

#[tokio::test]
async fn the_only_one_that_is_signed_in_answers() {
    let hub = Hub::new().await;
    hub.has("anna", tile_chat("todo")).await;
    // Nobody chose one that is offered here.
    hub.has("anna", Chosen(json!({ "agent": "cursor", "by": "user" }))).await;
    reports(&hub, json!({ "claude": agent(true), "codex": agent(true), "grok": agent(Value::Null) })).await;
    assert_eq!(agents(&hub).await["active"], Value::Null);
    reports(&hub, json!({ "claude": agent(true), "codex": agent(false) })).await;
    let state = agents(&hub).await;
    assert_eq!((&state["active"], &state["activeChosenBy"]), (&json!("claude"), &json!("only")));
    assert!(said(&hub.reads("assistant").await).is_empty());

    // It takes over from one that signed out, which every conversation says.
    reports(&hub, json!({ "claude": agent(false), "codex": agent(true) })).await;
    let state = agents(&hub).await;
    assert_eq!((&state["active"], &state["activeChosenBy"]), (&json!("codex"), &json!("takeover")));
    for conversation in ["assistant", "builder", "assistant:todo"] {
        let state = hub.reads(conversation).await;
        let last = state["messages"].as_array().unwrap().last().unwrap();
        assert_eq!((&last["notice"], &last["textSaid"]), (&json!("agent"), &json!({ "code": "chat.took_over", "values": { "agent": "ChatGPT", "from": "Claude" } })));
    }
    // Routines wait until a person chose it, which may be the same one.
    let starts = async || hub.starts(routine()).await.map(|run| run.status);
    assert_eq!(starts().await, Err(NoAgent::TookOver(Agent::Codex)));
    assert_eq!(hub.asks("PUT", "/api/agents/active", json!({ "agent": "codex" })).await.0, 200);
    assert_eq!(starts().await, Ok(Status::Queued));
}

#[tokio::test]
async fn an_agent_stays_signed_in_for_as_long_as_its_person_wants() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    let stays =
        async |agent: &str, stay: Value| hub.asks("PUT", &format!("/api/agents/{agent}/access"), json!({ "staySignedIn": stay })).await.1["access"]["signedInUntil"].clone();
    let there = async || hub.gets("bw_anna", "/api/workspace/agent-access").await.1["agents"]["claude"]["signedInUntil"].clone();
    reports(&hub, json!({ "claude": agent(false), "codex": agent(true), "grok": agent(Value::Null) })).await;
    assert_eq!(told(&mut runner).await, [set("claude", json!("always"), Value::Null), set("codex", json!("always"), Value::Null)]);
    // Nothing runs yet for one that is signed out, and its runner knows the choice.
    assert_eq!(stays("claude", json!(4)).await, Value::Null);
    assert_eq!(told(&mut runner).await, [set("claude", json!(4), Value::Null)]);

    hub.kit.clock.move_by(HOUR);
    reports(&hub, json!({ "claude": agent(true) })).await;
    let until = json!("2026-12-24T13:00:00.000Z");
    assert_eq!((told(&mut runner).await, there().await), (vec![set("claude", json!(4), until.clone())], until.clone()));
    hub.kit.clock.move_by(HOUR);
    reports(&hub, json!({ "claude": agent(true) })).await;
    assert!(told(&mut runner).await.is_empty(), "its time does not begin again");
    assert_eq!(stays("claude", json!(4)).await, json!("2026-12-24T14:00:00.000Z"), "it is extended");
    told(&mut runner).await;

    // Its end stays for the page once it is over, and is nowhere else.
    hub.kit.clock.move_by(5 * HOUR);
    assert_eq!(hub.refused("POST", "/api/chat/messages", json!({ "text": "Hi" })).await, (409, "agent_unavailable".into()));
    reports(&hub, json!({ "claude": agent(false) })).await;
    assert_eq!((told(&mut runner).await, there().await), (vec![set("claude", json!(4), Value::Null)], Value::Null));
    assert_eq!(agents(&hub).await["agents"]["claude"]["access"]["signedInUntil"], "2026-12-24T14:00:00.000Z");
    // One that signs out before takes it along.
    reports(&hub, json!({ "claude": agent(true) })).await;
    reports(&hub, json!({ "claude": agent(false) })).await;
    assert_eq!(agents(&hub).await["agents"]["claude"]["access"]["signedInUntil"], Value::Null);

    // One that cannot say whether it is signed in is, once its person chose.
    reports(&hub, json!({ "grok": agent(Value::Null) })).await;
    assert_eq!(stays("grok", json!(1)).await, json!("2026-12-24T16:00:00.000Z"));
}

#[tokio::test]
async fn who_signs_in_anew_begins_anew() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    reports(&hub, json!({ "claude": agent(true) })).await;
    let run = hub.run("assistant", "Remember this").await;
    hub.ends(&run, "I do.").await;
    reports(&hub, json!({ "claude": agent(false) })).await;
    for conversation in ["assistant", "builder"] {
        assert_eq!(hub.reads(conversation).await["messages"].as_array().unwrap().last().unwrap()["notice"], "conversation");
    }
    reports(&hub, json!({ "claude": agent(true) })).await;
    runner.heard().await;
    hub.run("assistant", "What was it?").await;
    assert_eq!(runner.hears().await["newConversation"], true);
}

#[tokio::test]
async fn an_agent_is_paused_and_resumed() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    let mut page = hub.page();
    let pauses = async |body: Value| hub.asks("POST", "/api/agents/claude/pause", body).await;
    let until = json!("2026-12-24T09:30:00.000Z");
    let paused = |until: &Value| json!({ "access": { "staySignedIn": "always", "signedInUntil": null, "paused": true, "pausedUntil": until } });
    assert_eq!(pauses(json!({ "hours": 1.5 })).await, (200, paused(&until)));
    assert_eq!((told(&mut runner).await, hub.told(&mut page).await), (vec![json!({ "type": "pause", "agent": "claude", "until": until })], vec!["agents".to_owned()]));
    let refused = async || hub.asks("POST", "/api/chat/messages", json!({ "text": "Hi" })).await.1["error"]["code"].clone();
    assert_eq!(refused().await, "agent_unavailable");
    // It ends by itself, and nobody is told.
    hub.kit.clock.move_by(2 * HOUR);
    assert_eq!(agents(&hub).await["agents"]["claude"]["access"]["paused"], false);
    assert_eq!((refused().await, told(&mut runner).await.len()), (Value::Null, 1));

    assert_eq!(pauses(json!({ "hours": null })).await, (200, paused(&Value::Null)));
    hub.kit.clock.move_by(500 * HOUR);
    assert_eq!(hub.gets("bw_anna", "/api/workspace/agent-access").await.1["agents"]["claude"]["paused"], true);
    assert_eq!(hub.asks("POST", "/api/agents/claude/resume", Value::Null).await.1["access"]["paused"], false);
    let last = told(&mut runner).await;
    assert_eq!(last, [json!({ "type": "pause", "agent": "claude", "until": null }), json!({ "type": "resume", "agent": "claude" })]);

    for (path, bodies, code) in [
        ("claude/pause", vec![json!({}), json!({ "hours": 0 }), json!({ "hours": "soon" }), json!({ "hours": 721 }), json!({ "hours": 1, "until": NOW })], "invalid_pause"),
        ("claude/access", vec![json!({}), json!({ "staySignedIn": 2 }), json!({ "staySignedIn": "4" }), json!({ "staySignedIn": 1, "more": true })], "invalid_access"),
        ("cursor/access", vec![json!({ "staySignedIn": 1 })], "invalid_agent"),
    ] {
        for body in bodies {
            let method = if path.ends_with("pause") { "POST" } else { "PUT" };
            assert_eq!(hub.refused(method, &format!("/api/agents/{path}"), body.clone()).await, (400, code.into()), "{body}");
        }
    }
    assert_eq!(hub.reads(&Conversation::Assistant.to_string()).await["queued"], 0);
}

#[tokio::test]
async fn what_a_runner_does_not_do_is_written_down() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    hub.asks("POST", "/api/agents/claude/pause", json!({ "hours": null })).await;
    hub.asks("POST", "/api/agents/claude/resume", Value::Null).await;
    let [pause, resume] = [runner.hears().await, runner.hears().await];
    hub.answers(&pause, false, "not\nnow").await;
    hub.answers(&resume, true, "").await;
    hub.kit.work.settled().await;
    let written = async || hub.log().into_iter().filter(|line| line.contains("agent=claude why=")).map(|line| line[25..].to_owned()).collect::<Vec<_>>();
    while written().await.is_empty() {
        tokio::task::yield_now().await;
    }
    assert_eq!(written().await, [r#"warn  pause account=@anna agent=claude why="not now""#]);
}

#[tokio::test]
async fn others_hear_who_signed_in_and_who_wrote() {
    let hub = Hub::new().await;
    let news = Arc::new(Mutex::new(Vec::new()));
    let (hears, too) = (Arc::clone(&news), Arc::clone(&news));
    hub.kit.on(move |SignedIn { account, agent, on_page }: &SignedIn| hears.lock().unwrap().push(format!("{account}: {agent}, {on_page}")));
    hub.kit.on(move |Wrote { account }: &Wrote| too.lock().unwrap().push(format!("{account} wrote")));
    let heard = || std::mem::take(&mut *news.lock().unwrap());
    // Of Claude it was known.
    for _ in 0..2 {
        reports(&hub, json!({ "claude": agent(true), "codex": agent(true), "grok": agent(false) })).await;
    }
    assert_eq!(heard(), ["anna: codex, false"]);

    let mut runner = hub.runner().await;
    let login = hub.asks("POST", "/api/agents/grok/login", Value::Null).await.1["login"].as_str().unwrap().to_owned();
    hub.answers(&runner.hears().await, true, "").await;
    assert_eq!(hub.posts("bw_anna", &format!("/api/workspace/logins/{login}/steps"), json!({ "step": "done", "ok": true, "message": "" })).await.0, 200);
    assert_eq!(heard(), ["anna: grok, true"]);

    hub.asks("POST", "/api/chat/messages", json!({ "text": "/help" })).await;
    hub.writes("builder", "Hi").await;
    hub.refused("POST", "/api/chat/messages", json!({ "text": "", "attachments": ["up_a"] })).await;
    assert_eq!(heard(), ["anna wrote", "anna wrote"]);
}

#[tokio::test]
async fn somebody_new_is_greeted_with_what_they_could_ask_for() {
    let hub = Hub::new().await;
    hub.change(|chat, own| chat.welcomes(own, Agent::Claude)).await;
    let greeting = &hub.reads("builder").await["messages"][0];
    assert_eq!((&greeting["notice"], &greeting["textSaid"]["code"]), (&json!("welcome"), &json!("welcome.greeting")));
    assert_eq!(greeting["text"], "Claude is connected and builds your board here. Tell it what you'd like to see, in your own words.");
    assert_eq!(greeting["suggestions"], json!(["Show the weather where I live", "A list of things to do this week", "Make the colours warmer"]));
    assert_eq!(greeting["suggestionsSaid"], json!([{ "code": "welcome.weather" }, { "code": "welcome.todo" }, { "code": "welcome.colours" }]));
}

#[tokio::test]
async fn all_agents_sign_out_before_a_workspace_goes() {
    let hub = Hub::new().await;
    // It is not there.
    hub.chat.signs_out("anna").await.unwrap();
    reports(&hub, json!({ "claude": agent(true), "codex": agent(false), "grok": agent(true) })).await;
    // Nothing of that is told a workspace that comes later.
    hub.kit.work.settled().await;
    let mut runner = hub.runner().await;
    let answers = async {
        for name in ["claude", "grok"] {
            let trigger = runner.hears().await;
            assert_eq!(trigger, json!({ "id": trigger["id"], "type": "logout", "agent": name }));
            hub.answers(&trigger, name == "claude", "").await;
        }
    };
    tokio::join!(hub.chat.signs_out("anna"), answers).0.unwrap();
    assert_eq!(hub.log().iter().filter(|line| line.contains("account.logout account=@anna agent=")).count(), 2, "{:?}", hub.log());
    let signs_out = hub.chat.signs_out("anna");
    drop(runner);
    signs_out.await.unwrap();
}

#[tokio::test]
async fn a_person_has_a_program_put_in_their_workspace_and_taken_out_again() {
    let hub = Hub::new().await;
    let left = |stands: &str, percent: Value, installed: bool, signed_in: Value| {
        let mut state = agent(signed_in);
        (state["installed"], state["version"]) = (installed.into(), Value::Null);
        state["program"] = json!({ "stands": stands, "percent": percent, "downloadMegabytes": 172, "diskMegabytes": 372 });
        state
    };
    let mut runner = hub.runner().await;
    told(&mut runner).await;
    reports(&hub, json!({ "claude": left("absent", Value::Null, false, Value::Null), "codex": agent(false) })).await;
    let program = |state: Value| state["agents"]["claude"]["program"].clone();
    assert_eq!(program(agents(&hub).await), json!({ "stands": "absent", "percent": null, "downloadMegabytes": 172, "diskMegabytes": 372 }));

    // Only one that the workspace offers.
    for method in ["POST", "DELETE"] {
        let (status, body) = hub.asks(method, "/api/agents/codex/program", Value::Null).await;
        assert_eq!((status, &body["error"]["code"]), (404, &json!("unknown_program")));
    }
    let path = "/api/agents/claude/program";
    assert_eq!(hub.asks("POST", path, Value::Null).await.0, 202);
    assert_eq!(told(&mut runner).await, [json!({ "type": "program-install", "agent": "claude" })]);
    reports(&hub, json!({ "claude": left("comes", json!(40), false, Value::Null) })).await;
    assert_eq!(program(agents(&hub).await)["percent"], 40);
    // There is nothing to sign in to yet.
    assert_eq!(hub.asks("POST", "/api/agents/claude/login", Value::Null).await.1["error"]["code"], "not_installed");

    reports(&hub, json!({ "claude": left("here", Value::Null, true, json!(true)) })).await;
    assert_eq!(agents(&hub).await["active"], "claude");
    // After an update of the workspace it is fetched again, and all is as it was meanwhile.
    let news = Arc::new(Mutex::new(0));
    let hears = Arc::clone(&news);
    hub.kit.on(move |_: &SignedIn| *hears.lock().unwrap() += 1);
    for state in [left("comes", json!(0), true, Value::Null), left("comes", json!(70), true, Value::Null)] {
        reports(&hub, json!({ "claude": state, "codex": agent(true) })).await;
        let now = agents(&hub).await;
        let claude = &now["agents"]["claude"];
        assert_eq!((&now["active"], &claude["installed"], &claude["signedIn"], &claude["program"]["stands"]), (&json!("claude"), &json!(true), &json!(true), &json!("comes")));
    }
    assert_eq!(hub.asks("DELETE", path, Value::Null).await.1["error"]["code"], "comes_again");
    reports(&hub, json!({ "claude": left("here", Value::Null, true, json!(true)), "codex": agent(true) })).await;
    assert_eq!(*news.lock().unwrap(), 1, "only the other one signed in");
    told(&mut runner).await;
    assert_eq!(hub.asks("DELETE", path, Value::Null).await.0, 202);
    assert_eq!(told(&mut runner).await, [json!({ "type": "program-remove", "agent": "claude" })]);
}

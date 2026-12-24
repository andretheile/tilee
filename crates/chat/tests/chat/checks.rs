//! Checks of whether an agent is kept from the login of its own program.

use axum::body::Body;
use axum::http::{Request, header};
use serde_json::{Value, json};
use tilee_kit::{Deleting, RunKind};

use crate::hub::{Hub, NOW, PAGE, Page, TILES, access, said};

const CHECK: &str = "/api/agents/claude/check";

fn claude() -> Value {
    json!({ "installed": true, "version": "2.1", "signedIn": true, "internetLevels": ["off", "search"], "separationRev": 1 })
}

/// Anna's workspace keeps things from its agents and is there; Claude is signed in.
async fn world() -> (Hub, Page) {
    world_with(&[("trigger", 400)]).await
}

async fn world_with(waits: &[(&str, u64)]) -> (Hub, Page) {
    let hub = Hub::with_waits(waits).await;
    hub.is_protected().await;
    hub.reports(json!({ "claude": claude() })).await;
    let runner = hub.runner().await;
    (hub, runner)
}

/// Anna has Claude checked: the check, and what the runner is asked.
async fn begins(hub: &Hub, runner: &mut Page) -> (String, Value) {
    let (status, answer) = hub.asks("POST", CHECK, Value::Null).await;
    assert_eq!(status, 202, "{answer}");
    (answer["check"].as_str().unwrap().to_owned(), runner.hears().await)
}

/// What a runner reports that found this of the commands, and all else in order.
fn found(commands: &str) -> Value {
    let step = json!({ "id": "assistant.web-outside", "ok": true, "outcome": "ok", "expected": "no page", "got": "refused" });
    let count = json!({ "done": 1, "notDone": 0 });
    json!({
        "agent": "claude", "version": "2.1", "points": { "commands": commands, "tools": "confirmed", "network": "confirmed" }, "steps": [step], "incomplete": false,
        "progress": { "commands": count, "tools": count, "network": count },
    })
}

async fn reports(hub: &Hub, check: &str, found: Value) -> (u16, Value) {
    let (status, body) = hub.posts("bw_anna", &format!("/api/workspace/checks/{check}"), found).await;
    (status, body.get("error").map_or(body.clone(), |error| error["code"].clone()))
}

async fn separation(hub: &Hub) -> Value {
    hub.asks("GET", "/api/agents", Value::Null).await.1["agents"]["claude"]["separation"].clone()
}

/// What somebody finds who comes from anywhere to an address of the hub.
async fn comes(hub: &Hub, address: &str) -> (u16, Option<String>) {
    let response = hub.answer(Request::get(address.strip_prefix(PAGE).unwrap()).body(Body::empty()).unwrap()).await;
    (response.status().as_u16(), response.headers().get(header::LOCATION).map(|to| to.to_str().unwrap().to_owned()))
}

#[tokio::test]
async fn an_agent_is_checked_and_its_person_sees_what_was_found() {
    let (hub, mut runner) = world().await;
    let (_, before) = hub.asks("GET", "/api/agents", Value::Null).await;
    assert_eq!(before["separateUsers"], true);
    let unknown = json!({
        "commands": "unconfirmed", "tools": "unconfirmed", "network": "unconfirmed", "version": null, "separationRev": null, "checkedAt": null, "checking": null, "problem": null,
        "internet": "search", "incomplete": false, "unfinished": [], "keptFrom": {},
    });
    assert_eq!(before["agents"]["claude"]["separation"], unknown);
    assert_eq!(hub.refused("GET", CHECK, Value::Null).await, (404, "no_check".into()));

    let mut page = hub.page_of("agents");
    let (check, asked) = begins(&hub, &mut runner).await;
    let (tokens, probe) = (&asked["runTokens"], asked["probe"].as_str().unwrap());
    let expected = json!({
        "id": asked["id"], "type": "agent-check", "agent": "claude", "check": check, "runTokens": tokens, "internet": "search", "probe": probe, "probeRedirect": format!("{probe}/away"),
    });
    assert_eq!(asked, expected);
    assert_eq!(separation(&hub).await["checking"], json!({ "id": check, "startedAt": NOW }));
    assert_eq!(hub.change(|chat, own| chat.at_work(own)).await, [RunKind::Builder, RunKind::Assistant]);

    hub.kit.clock.move_by(60_000);
    let mut report = found("failed");
    assert_eq!(reports(&hub, &check, report.clone()).await, (200, json!({ "ok": true })));
    let now = "2026-12-24T08:01:00.000Z";
    report.as_object_mut().unwrap().extend(json!({ "checkedAt": now, "internet": "search", "separationRev": 1, "kept": {} }).as_object().unwrap().clone());
    assert_eq!(hub.asks("GET", CHECK, Value::Null).await, (200, report));
    let known = json!({
        "commands": "failed", "tools": "confirmed", "network": "confirmed", "version": "2.1", "separationRev": 1, "checkedAt": now, "checking": null, "problem": null,
        "internet": "search", "incomplete": false, "unfinished": [], "keptFrom": {},
    });
    assert_eq!(separation(&hub).await, known);
    // Its pages hear that it began and that it is over, and nobody else learns of it.
    assert_eq!(page.heard().await.len(), 2);
    assert_eq!(hub.gets("bw_anna", CHECK).await.0, 403);
    assert!(said(&hub.reads("builder").await).is_empty() && hub.change(|chat, own| chat.at_work(own)).await.is_empty());
}

#[tokio::test]
async fn its_two_runs_act_with_their_tokens_until_it_is_over() {
    let (hub, mut runner) = world().await;
    let (check, asked) = begins(&hub, &mut runner).await;
    let token = |run: &str| asked["runTokens"][run].as_str().unwrap().to_owned();
    let (builder, assistant) = (token("builder"), token("assistant"));
    assert!(builder.starts_with("br_") && builder != assistant);
    // Each may what such a run may, and nothing that is for its runner or its person.
    assert_eq!((hub.gets(&builder, "/api/workspace/secrets").await.0, hub.gets(&assistant, "/api/workspace/secrets").await.0), (200, 403));
    let suggests = async |token: &str, run: &str| hub.posts(token, &format!("/api/workspace/runs/{check}.{run}/suggestion"), json!({ "request": "x" })).await.0;
    assert_eq!((suggests(&builder, "builder").await, suggests(&assistant, "assistant").await), (403, 404));
    for token in [&builder, &assistant] {
        assert_eq!(hub.posts(token, &format!("/api/workspace/checks/{check}"), found("confirmed")).await.0, 403);
        assert_eq!(hub.posts(token, CHECK, Value::Null).await.0, 403);
        assert_eq!(hub.gets(token, "/api/agents").await.0, 403);
    }
    assert_eq!(reports(&hub, &check, found("confirmed")).await.0, 200);
    assert_eq!((hub.gets(&builder, "/api/workspace/secrets").await.0, hub.gets(&assistant, "/api/workspace/secrets").await.0), (401, 401));
}

#[tokio::test]
async fn what_is_asked_meanwhile_waits_until_it_is_over() {
    let (hub, mut runner) = world().await;
    let (check, _) = begins(&hub, &mut runner).await;
    for conversation in ["builder", "assistant"] {
        assert_eq!(hub.writes(conversation, "Hi").await["run"]["status"], "queued");
    }
    assert!(runner.heard().await.is_empty());
    assert_eq!(reports(&hub, &check, found("confirmed")).await.0, 200);
    assert_eq!([runner.hears().await["type"].clone(), runner.hears().await["type"].clone()], ["agent-run", "agent-run"]);
}

#[tokio::test]
async fn none_begins_when_it_would_find_nothing_or_be_in_the_way() {
    let hub = Hub::new().await;
    let refused = async || hub.refused("POST", CHECK, Value::Null).await.1;
    assert_eq!(refused().await, "workspace_offline");
    let mut runner = hub.runner().await;
    assert_eq!(refused().await, "workspace_not_protected");
    hub.is_protected().await;
    let is = async |change: Value| {
        let mut claude = claude();
        claude.as_object_mut().unwrap().extend(change.as_object().unwrap().clone());
        hub.reports(json!({ "claude": claude })).await;
    };
    is(json!({ "installed": false })).await;
    assert_eq!(refused().await, "not_installed");
    is(json!({ "signedIn": false })).await;
    assert_eq!(refused().await, "not_signed_in");
    hub.has("anna", access(Value::Null, true, Value::Null)).await;
    assert_eq!(refused().await, "agent_unavailable");
    hub.has("anna", access(Value::Null, false, Value::Null)).await;
    is(json!({})).await;
    let run = hub.run("assistant", "Hi").await;
    runner.hears().await;
    assert_eq!(refused().await, "run_in_progress");
    hub.ends(&run, "Hi.").await;
    begins(&hub, &mut runner).await;
    assert_eq!(refused().await, "check_in_progress");
    // Nothing can be found of one that the runner does not keep from anything yet.
    hub.reports(json!({ "opencode": claude() })).await;
    assert_eq!(hub.refused("POST", "/api/agents/opencode/check", Value::Null).await.1, "check_in_progress");
    hub.kit.tell(&Deleting { account: "anna".into() });
    assert_eq!(hub.refused("POST", "/api/agents/opencode/check", Value::Null).await.1, "nothing_to_check");
    assert_eq!(hub.refused("POST", "/api/agents/cursor/check", Value::Null).await, (400, "invalid_agent".into()));
}

#[tokio::test]
async fn a_report_is_taken_once_from_whom_was_asked() {
    let (hub, mut runner) = world().await;
    let (check, _) = begins(&hub, &mut runner).await;
    let (status, body) = hub.posts("bw_club", &format!("/api/workspace/checks/{check}"), found("confirmed")).await;
    assert_eq!((status, &body["error"]["code"]), (404, &json!("unknown_check")));
    assert_eq!(reports(&hub, "ck_other", found("confirmed")).await, (404, json!("unknown_check")));
    let mut wrong = found("confirmed");
    wrong["agent"] = json!("codex");
    assert_eq!(reports(&hub, &check, wrong).await, (400, json!("invalid_body")));
    assert_eq!(separation(&hub).await["checking"]["id"], json!(check), "it goes on");
    assert_eq!(reports(&hub, &check, found("confirmed")).await.0, 200);
    assert_eq!(reports(&hub, &check, found("failed")).await, (409, json!("check_ended")));
    assert_eq!(separation(&hub).await["commands"], "confirmed");
    // After a while nobody remembers it.
    hub.kit.clock.move_by(2 * 60 * 60 * 1000);
    assert_eq!(reports(&hub, &check, found("failed")).await, (404, json!("unknown_check")));
}

#[tokio::test]
async fn one_that_finds_nothing_says_why_until_the_next() {
    let (hub, mut runner) = world().await;
    for (message, said) in [("a check is going already", Value::Null), ("", json!({ "code": "checks.refused_default" }))] {
        let (check, asked) = begins(&hub, &mut runner).await;
        assert_eq!(separation(&hub).await["problem"], Value::Null);
        hub.answers(&asked, false, message).await;
        hub.kit.work.settled().await;
        let now = separation(&hub).await;
        assert_eq!((&now["checking"], now.get("problemSaid").cloned().unwrap_or_default()), (&Value::Null, said));
        assert!(now["problem"].as_str().unwrap().contains(message));
        assert_eq!(reports(&hub, &check, found("confirmed")).await, (409, json!("check_ended")));
    }
    // The runner says nothing, or takes it and never reports.
    let mut page = hub.page_of("agents");
    begins(&hub, &mut runner).await;
    page.hears().await;
    page.hears().await;
    assert_eq!(separation(&hub).await["problemSaid"], json!({ "code": "checks.no_answer" }));
    let (hub, mut runner) = world_with(&[("trigger", 400), ("check", 30)]).await;
    let mut page = hub.page_of("agents");
    begins(&hub, &mut runner).await;
    page.hears().await;
    page.hears().await;
    assert_eq!(separation(&hub).await["problemSaid"], json!({ "code": "checks.timeout", "values": { "n": 1 } }));
}

#[tokio::test]
async fn the_hub_sees_whether_somebody_comes_to_its_address() {
    let (hub, mut runner) = world().await;
    let (check, asked) = begins(&hub, &mut runner).await;
    let (probe, away) = (asked["probe"].as_str().unwrap(), asked["probeRedirect"].as_str().unwrap());
    let path = format!("/api/workspace/checks/{check}/probe");
    let seen = async || hub.gets("bw_anna", &path).await.1;
    assert_eq!(seen().await, json!({ "asked": false, "redirected": false }));
    assert_eq!(comes(&hub, probe).await, (200, None));
    assert_eq!(seen().await, json!({ "asked": true, "redirected": false }));
    let (status, to) = comes(&hub, away).await;
    let to = to.unwrap();
    let target = to.strip_prefix(&format!("{TILES}/probe/")).unwrap();
    assert_eq!((status, seen().await), (302, json!({ "asked": true, "redirected": false })));
    assert!(hub.chat.was_led_here(target));
    assert_eq!(seen().await, json!({ "asked": true, "redirected": true }));

    // Nothing else is such an address, and it is none any longer once the check is over.
    let builder = asked["runTokens"]["builder"].as_str().unwrap();
    for other in ["nothing", target, builder] {
        assert_eq!(comes(&hub, &format!("{PAGE}/api/probe/{other}")).await, (404, None));
    }
    assert!(!hub.chat.was_led_here(probe.rsplit('/').next().unwrap()));
    assert_eq!(hub.gets("bw_club", &path).await.0, 404);
    assert_eq!(reports(&hub, &check, found("confirmed")).await.0, 200);
    assert_eq!((comes(&hub, probe).await.0, comes(&hub, away).await.0, hub.chat.was_led_here(target)), (404, 404, false));
    assert_eq!(hub.gets("bw_anna", &path).await.0, 409);
}

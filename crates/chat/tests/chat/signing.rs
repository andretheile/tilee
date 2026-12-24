//! Signing in to an agent from the page: its steps, its code, and every way in which it ends.

use serde_json::{Value, json};
use tilee_kit::live::{Event, Topic};

use crate::hub::{Hub, NOW, Page, said, tile_chat};

const LINK: &str = "https://claude.com/cai/oauth/authorize?code=true";
const MINUTE: i64 = 60_000;

/// Anna, her workspace, and a page of hers that hears of sign-ins.
async fn world() -> (Hub, Page, Page) {
    let hub = Hub::new().await;
    let runner = hub.runner().await;
    let page = hub.page_of("login");
    (hub, runner, page)
}

/// Anna begins to sign in to an agent, and her runner does what it is asked.
async fn begins(hub: &Hub, runner: &mut Page, agent: &str) -> String {
    let (status, body) = hub.asks("POST", &format!("/api/agents/{agent}/login"), Value::Null).await;
    assert_eq!(status, 202, "{body}");
    let asked = runner.hears().await;
    assert_eq!(asked, json!({ "id": asked["id"], "type": "login-start", "login": body["login"], "agent": agent }));
    hub.answers(&asked, true, "").await;
    body["login"].as_str().unwrap().to_owned()
}

/// Her runner says a step of it: the status, and the code of a refusal.
async fn step(hub: &Hub, login: &str, step: Value) -> (u16, Value) {
    let (status, body) = hub.posts("bw_anna", &format!("/api/workspace/logins/{login}/steps"), step).await;
    (status, body["error"]["code"].clone())
}

const TAKEN: (u16, Value) = (200, Value::Null);

fn key() -> Value {
    json!({ "kty": "EC", "crv": "P-256", "x": "x".repeat(43), "y": "y".repeat(43) })
}

fn code(letters: usize) -> Value {
    json!({ "ephemeralKey": key(), "iv": "i".repeat(16), "ciphertext": "s".repeat(letters) })
}

async fn now(hub: &Hub) -> Value {
    hub.asks("GET", "/api/agents", Value::Null).await.1
}

fn done(login: &str, agent: &str, ok: bool, message: &str, said: Value) -> Value {
    let mut done = json!({ "login": login, "agent": agent, "step": "done", "ok": ok, "message": message });
    if !said.is_null() {
        done["messageSaid"] = said;
    }
    done
}

#[tokio::test]
async fn a_person_opens_the_link_and_hands_the_code_back() {
    let (hub, mut runner, mut page) = world().await;
    let login = begins(&hub, &mut runner, "claude").await;
    assert_eq!(now(&hub).await["login"], json!({ "id": login, "agent": "claude", "startedAt": NOW, "step": null, "link": null }));
    let path = format!("/api/agents/logins/{login}/code");
    assert_eq!(hub.refused("POST", &path, code(40)).await, (409, "not_waiting_for_code".into()));

    // What the runner says more of a step is not passed on.
    let link = json!({ "step": "link", "url": LINK, "userCode": null });
    assert_eq!(step(&hub, &login, json!({ "step": "link", "url": LINK, "note": "psst" })).await, TAKEN);
    let ask = json!({ "step": "need-code", "publicKey": key() });
    assert_eq!(step(&hub, &login, ask.clone()).await, TAKEN);
    let told = |step: &Value| {
        let mut told = step.clone();
        told["login"] = json!(login);
        told["agent"] = json!("claude");
        told
    };
    assert_eq!(page.heard().await, [told(&link), told(&ask)]);
    // A page that opens now has the link still.
    assert_eq!(now(&hub).await["login"], json!({ "id": login, "agent": "claude", "startedAt": NOW, "step": ask, "link": link }));

    let (status, answer) = hub.asks("POST", &path, code(40)).await;
    let mut handed = code(40);
    for (name, value) in [("id", &answer["trigger"]), ("type", &json!("login-code")), ("login", &json!(login))] {
        handed[name] = value.clone();
    }
    assert_eq!((status, runner.hears().await), (202, handed.clone()));
    // One for each time that it is asked for, and of a wrong one it asks again.
    assert_eq!(hub.refused("POST", &path, code(40)).await, (409, "not_waiting_for_code".into()));
    let mut outcomes = hub.page_of("trigger");
    hub.answers(&handed, true, "").await;
    assert_eq!(outcomes.hears().await, json!({ "id": answer["trigger"], "type": "login-code", "ok": true, "message": "", "login": login }));
    assert_eq!(step(&hub, &login, ask).await, TAKEN);
    assert_eq!(hub.asks("POST", &path, code(40)).await.0, 202);
    page.heard().await;

    assert_eq!(step(&hub, &login, json!({ "step": "done", "ok": true, "message": "Signed\nin" })).await, TAKEN);
    let end = done(&login, "claude", true, "Signed in", Value::Null);
    assert_eq!(page.hears().await, end);
    let state = now(&hub).await;
    assert_eq!((&state["login"], &state["loginEnded"]), (&Value::Null, &end));
    assert_eq!(step(&hub, &login, json!({ "step": "done", "ok": false })).await, (409, "login_ended".into()));
    hub.kit.clock.move_by(10 * MINUTE);
    assert_eq!((now(&hub).await.get("loginEnded"), step(&hub, &login, json!({ "step": "done", "ok": true })).await), (None, (404, "unknown_login".into())));

    // The log has none of what was in it.
    let log = hub.log().join("\n");
    let lines: Vec<_> = log.lines().filter_map(|line| line.split_once(" sign-in ").map(|(_, line)| line)).collect();
    assert_eq!(lines, [format!("id={login} account=@anna agent=claude how=started"), format!("id={login} how=\"signed in\"")]);
    for content in ["oauth", &"s".repeat(40), &"x".repeat(43)] {
        assert!(!log.contains(content), "{log}");
    }
}

#[tokio::test]
async fn who_is_signed_in_goes_on() {
    let (hub, mut runner, _) = world().await;
    hub.has("anna", tile_chat("todo")).await;
    let agent = |signed_in: bool| json!({ "installed": true, "signedIn": signed_in, "internetLevels": ["off", "search"], "separationRev": 1 });
    hub.asks("PUT", "/api/agents/claude/access", json!({ "staySignedIn": 4 })).await;
    hub.reports(json!({ "claude": agent(true), "codex": agent(false) })).await;
    // Claude is signed out while it answers, which its conversation says, and then nobody is signed in.
    let run = hub.run("assistant", "Hi").await;
    assert_eq!(hub.says(&run, json!([{ "type": "end", "ok": false, "error": { "kind": "auth", "message": "Not logged in" } }])).await.0, 200);
    hub.reports(json!({ "claude": agent(false), "codex": agent(false) })).await;
    runner.heard().await;

    let mut page = hub.page();
    let login = begins(&hub, &mut runner, "codex").await;
    assert_eq!(step(&hub, &login, json!({ "step": "done", "ok": true })).await, TAKEN);
    let names = hub.told(&mut page).await;
    assert_eq!(names.first().map(String::as_str), Some("login"), "{names:?}");
    assert!(names.contains(&"agents".to_owned()), "{names:?}");
    // It is the only one that is signed in, before its runner reports that.
    let state = now(&hub).await;
    assert_eq!((&state["active"], &state["agents"]["codex"]["signedIn"]), (&json!("codex"), &json!(false)));
    let state = hub.reads("assistant").await;
    assert!(said(&state).contains(&("signed-in", "Signed in to Codex again. Send your message again to go on.")), "{state}");
    for conversation in ["builder", "assistant:todo"] {
        let state = hub.reads(conversation).await;
        assert!(!said(&state).iter().any(|(about, _)| *about == "signed-in"), "{state}");
    }

    // The time of an agent begins with it.
    runner.heard().await;
    let login = begins(&hub, &mut runner, "claude").await;
    assert_eq!(step(&hub, &login, json!({ "step": "done", "ok": true })).await, TAKEN);
    let set = runner.hears().await;
    assert_eq!((&set["type"], &set["signedInUntil"]), (&json!("access-set"), &json!("2026-12-24T12:00:00.000Z")));
    let notices = said(&hub.reads("assistant").await).iter().filter(|(about, _)| *about == "signed-in").count();
    assert_eq!(notices, 1, "it is said once");
}

#[tokio::test]
async fn a_link_that_is_not_the_vendors_is_shown_to_nobody() {
    let (hub, mut runner, mut page) = world().await;
    let login = begins(&hub, &mut runner, "claude").await;
    assert_eq!(step(&hub, &login, json!({ "step": "link", "url": "https://claude.com.example.net/oauth" })).await, (403, "link_host_not_allowed".into()));
    let stopped = runner.hears().await;
    assert_eq!(stopped, json!({ "id": stopped["id"], "type": "login-cancel", "login": login }));
    let end = page.hears().await;
    assert_eq!((&end["ok"], &end["messageSaid"]), (&json!(false), &json!({ "code": "login.link_not_allowed", "values": { "agent": "Claude Code" } })));
    assert!(!end.to_string().contains("example.net") && !hub.log().join("\n").contains("example.net"));
    assert_eq!(now(&hub).await["login"], Value::Null);
}

#[tokio::test]
async fn a_step_that_is_none_changes_nothing() {
    let (hub, mut runner, mut page) = world().await;
    let login = begins(&hub, &mut runner, "claude").await;
    let long = format!("https://claude.com/{}", "a".repeat(2048));
    for bad in [
        json!({}),
        json!([]),
        json!({ "step": "wait" }),
        json!({ "step": "link" }),
        json!({ "step": "link", "url": "http://claude.com/oauth" }),
        json!({ "step": "link", "url": "https://me:secret@claude.com/oauth" }),
        json!({ "step": "link", "url": "javascript:alert(1)" }),
        json!({ "step": "link", "url": long }),
        json!({ "step": "link", "url": LINK, "userCode": "" }),
        json!({ "step": "link", "url": LINK, "userCode": "A B" }),
        json!({ "step": "link", "url": LINK, "userCode": "A".repeat(21) }),
        json!({ "step": "need-code" }),
        json!({ "step": "need-code", "publicKey": "AAAA" }),
        json!({ "step": "done" }),
        json!({ "step": "done", "ok": "yes" }),
    ] {
        assert_eq!(step(&hub, &login, bad.clone()).await, (400, json!("invalid_body")), "{bad}");
    }
    assert!(page.heard().await.is_empty());
    assert_eq!(now(&hub).await["login"]["step"], Value::Null);
    // Neither does a step of somebody else's, or one from a page.
    let path = format!("/api/workspace/logins/{login}/steps");
    let end = json!({ "step": "done", "ok": true });
    assert_eq!(hub.posts("bw_club", &path, end.clone()).await.0, 404);
    assert_eq!(hub.refused("POST", &path, end).await.0, 403);

    assert_eq!(step(&hub, &login, json!({ "step": "need-code", "publicKey": key() })).await, TAKEN);
    let path = format!("/api/agents/logins/{login}/code");
    assert_eq!(hub.refused("POST", &path, code(3000)).await, (413, "code_too_large".into()));
    assert_eq!(hub.refused("POST", &path, json!({ "code": "in the open" })).await, (400, "invalid_code".into()));
    assert_eq!(hub.refused("POST", "/api/agents/logins/lg_other/code", code(40)).await, (404, "unknown_login".into()));
    assert_eq!(hub.asks("POST", &path, code(40)).await.0, 202, "it is asked for still");
}

#[tokio::test]
async fn one_goes_at_a_time_and_its_person_can_end_it() {
    let (hub, mut runner, mut page) = world().await;
    let first = begins(&hub, &mut runner, "claude").await;
    let starts = async |agent: &str| hub.asks("POST", &format!("/api/agents/{agent}/login"), Value::Null).await;
    assert_eq!(starts("codex").await.1["error"]["code"], "login_in_progress");
    let cancel = |login: &str| format!("/api/agents/logins/{login}/cancel");
    let (status, answer) = hub.asks("POST", &cancel(&first), Value::Null).await;
    assert_eq!((status, runner.hears().await), (202, json!({ "id": answer["trigger"], "type": "login-cancel", "login": first })));
    let end = page.hears().await;
    assert_eq!(end, done(&first, "claude", false, end["message"].as_str().unwrap(), json!({ "code": "login.cancelled" })));
    // Another may begin at once, and what is late of the first is told so.
    assert_eq!(step(&hub, &first, json!({ "step": "link", "url": LINK })).await, (409, "login_ended".into()));
    assert_eq!(hub.asks("POST", &cancel(&first), Value::Null).await, (200, json!({ "ok": true })));
    assert_eq!(hub.refused("POST", &cancel("lg_other"), Value::Null).await, (404, "unknown_login".into()));

    for _ in 2..=5 {
        let login = begins(&hub, &mut runner, "codex").await;
        hub.asks("POST", &cancel(&login), Value::Null).await;
        runner.hears().await;
    }
    let (status, body) = starts("codex").await;
    assert_eq!((status, &body["error"]["code"]), (429, &json!("too_many_logins")));
    hub.kit.clock.move_by(10 * MINUTE);
    begins(&hub, &mut runner, "codex").await;

    assert_eq!(starts("cursor").await.1["error"]["code"], "invalid_agent");
    assert_eq!(hub.posts("bw_anna", "/api/agents/claude/login", Value::Null).await.0, 403);
}

#[tokio::test]
async fn a_workspace_that_cannot_ends_it() {
    let hub = Hub::new().await;
    let starts = async || hub.asks("POST", "/api/agents/claude/login", Value::Null).await;
    assert_eq!(starts().await.1["error"]["code"], "workspace_offline");
    hub.reports(json!({ "claude": { "installed": false, "signedIn": null, "internetLevels": [], "separationRev": 1 } })).await;
    assert_eq!(starts().await.1["error"]["code"], "not_installed");
    hub.reports(json!({})).await;

    // It refuses, with its reason or without one.
    let mut runner = hub.runner().await;
    let mut page = hub.page_of("login");
    for (message, said) in [("Not now", Value::Null), ("", json!({ "code": "login.not_started" }))] {
        assert_eq!(starts().await.0, 202);
        hub.answers(&runner.hears().await, false, message).await;
        let end = page.hears().await;
        assert_eq!(end.get("messageSaid").cloned().unwrap_or_default(), said);
        assert!(said.is_object() || end["message"] == message, "{end}");
    }
    // It says nothing at all, which does not matter once a step came.
    let hub = Hub::with_waits(&[("trigger", 1000)]).await;
    let (mut runner, mut page) = (hub.runner().await, hub.page_of("login"));
    let starts = async || hub.asks("POST", "/api/agents/claude/login", Value::Null).await;
    assert_eq!(starts().await.0, 202);
    runner.hears().await;
    assert_eq!(page.hears().await["messageSaid"]["code"], "trigger.timeout");
    let (_, body) = starts().await;
    runner.hears().await;
    assert_eq!(step(&hub, body["login"].as_str().unwrap(), json!({ "step": "link", "url": LINK })).await, TAKEN);
    assert_eq!(page.hears().await["step"], "link");
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    assert_eq!(now(&hub).await["login"]["id"], body["login"]);
    // It goes away.
    drop(runner);
    assert_eq!(page.hears().await["messageSaid"]["code"], "login.offline");
}

#[tokio::test]
async fn one_that_nobody_ends_ends_by_itself() {
    let hub = Hub::with_waits(&[("login", 30), ("login-grace", 20)]).await;
    let (mut runner, mut page) = (hub.runner().await, hub.page_of("login"));
    let login = begins(&hub, &mut runner, "claude").await;
    let end = page.hears().await;
    assert_eq!((&end["login"], &end["messageSaid"]), (&json!(login), &json!({ "code": "login.timeout", "values": { "n": 1 } })));
    let stopped = runner.hears().await;
    assert_eq!((&stopped["type"], &stopped["login"]), (&json!("login-cancel"), &json!(login)));
}

#[tokio::test]
async fn a_person_signs_out() {
    let (hub, mut runner, _) = world().await;
    let (status, body) = hub.asks("POST", "/api/agents/codex/logout", Value::Null).await;
    let asked = runner.hears().await;
    assert_eq!((status, &asked), (202, &json!({ "id": body["trigger"], "type": "logout", "agent": "codex" })));
    let mut outcomes = hub.page_of("trigger");
    hub.answers(&asked, true, "").await;
    assert_eq!(outcomes.hears().await, json!({ "id": body["trigger"], "type": "logout", "ok": true, "message": "", "agent": "codex" }));
    assert_eq!(hub.refused("POST", "/api/agents/cursor/logout", Value::Null).await, (400, "invalid_agent".into()));
    drop(runner);
    hub.kit.live.tell(&Topic::Account("anna".into()), &Event::changed("agents"));
    while hub.asks("POST", "/api/agents/codex/logout", Value::Null).await.0 != 409 {
        tokio::task::yield_now().await;
    }
}

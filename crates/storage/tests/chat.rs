//! What the store promises about the chat. What the hub makes of it is asked from outside (`e2e/api/chat`).

mod support;

use serde_json::{Value, json};
use support::{Hub, NOW, wait};
use tilee_storage::{Person, Time};

fn at(second: i64) -> String {
    Time(NOW.0 + second * 1000).to_string()
}

/// A message `m<n>`, said in second `n`.
fn message(n: i64, conversation: &str, role: &str, more: Value) -> Value {
    let mut message = json!({ "id": format!("m{n}"), "conversation": conversation, "role": role, "text": format!("text {n}"), "at": at(n), "run": null });
    message.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    message
}

/// A run `run_<name>` of the conversation, which waits.
fn run(name: &str, conversation: &str, more: Value) -> Value {
    let mut run = json!({ "id": format!("run_{name}"), "conversation": conversation, "status": "queued", "agent": "claude", "raw": false, "message": null, "routine": null, "endedAt": null });
    run.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    run
}

fn ended(name: &str, conversation: &str, second: i64, more: Value) -> Value {
    let mut run = run(name, conversation, json!({ "status": "done", "startedAt": at(second), "endedAt": at(second) }));
    run.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    run
}

impl Hub {
    fn chat(&self, question: Value) -> Value {
        self.ask("anna", json!({ "chat": question }))
    }

    fn keep(&self, run: Value, messages: &[Value]) {
        self.chat(json!({ "keep": { "run": run, "messages": messages } }));
    }

    fn texts(&self, conversation: &str) -> Vec<String> {
        let messages = self.chat(json!({ "messages": { "conversation": conversation, "newest": 1000 } }));
        messages.as_array().unwrap().iter().map(|message| message["text"].as_str().unwrap().to_owned()).collect()
    }
}

fn post(message: &Value, key: Option<&str>, run: &Value, session: &str) -> Value {
    json!({ "post": { "message": message, "key": key, "run": run, "session": session } })
}

/// The ids of the messages in a list that says where each stands.
fn ids(placed: &Value) -> Vec<&str> {
    placed.as_array().unwrap().iter().map(|one| one["message"]["id"].as_str().unwrap()).collect()
}

#[test]
fn a_message_sent_twice_is_kept_and_answered_once() {
    let hub = Hub::new();
    let (first, asks) = (message(1, "assistant", "user", json!({ "run": "run_a" })), run("a", "assistant", json!({ "message": "m1" })));
    assert_eq!(hub.chat(post(&first, Some("k1"), &asks, "s1")), json!({ "kept": { "session": "s1", "fresh": true } }));

    let again = hub.chat(post(&message(2, "assistant", "user", json!({ "run": "run_b" })), Some("k1"), &run("b", "assistant", json!({})), "s2"));
    assert_eq!((&again["taken"]["message"], &again["taken"]["answer"]), (&first, &json!(null)));
    assert_eq!((&again["taken"]["run"]["id"], &again["taken"]["run"]["session"], &again["taken"]["run"]["startsSession"]), (&json!("run_a"), &json!("s1"), &json!(true)));
    assert_eq!(hub.texts("assistant"), ["text 1"]);

    // A command has no run: its answer is the notice after it.
    let command = message(3, "assistant", "user", json!({ "text": "/help" }));
    assert_eq!(hub.chat(post(&command, Some("k2"), &json!(null), "s3")), json!({ "kept": null }));
    let answer = message(4, "assistant", "notice", json!({ "notice": "command" }));
    hub.keep(json!(null), std::slice::from_ref(&answer));
    assert_eq!(hub.chat(json!({ "taken": { "key": "k2" } })), json!({ "message": command, "answer": answer, "run": null }));
    assert_eq!(hub.chat(json!({ "taken": { "key": "k3" } })), json!(null));
}

#[test]
fn a_conversation_goes_on_in_its_agent_session_until_a_new_one_is_asked_for() {
    let hub = Hub::new();
    let ask = |n: i64, conversation: &str| hub.chat(post(&message(n, conversation, "user", json!({})), None, &run(&n.to_string(), conversation, json!({})), &format!("s{n}")));
    assert_eq!(ask(1, "assistant"), json!({ "kept": { "session": "s1", "fresh": true } }));
    assert_eq!(ask(2, "assistant"), json!({ "kept": { "session": "s1", "fresh": false } }));
    assert_eq!(ask(3, "builder"), json!({ "kept": { "session": "s3", "fresh": true } }));

    let new = |n: i64| hub.chat(json!({ "newSession": { "session": format!("s{n}"), "divider": message(n, "assistant", "notice", json!({ "notice": "conversation" })) } }));
    assert_eq!(new(4)["id"], json!("m4"));
    // Pressed twice it gives one divider, and a session that nothing was said in.
    assert_eq!(new(5)["id"], json!("m4"));
    assert_eq!(ask(6, "assistant"), json!({ "kept": { "session": "s5", "fresh": true } }));
    assert_eq!(
        hub.chat(json!("sessions")),
        json!([{ "conversation": "assistant", "session": "s5", "fresh": false }, { "conversation": "builder", "session": "s3", "fresh": false }])
    );
}

#[test]
fn runs_that_wait_or_go_are_told_with_their_message_and_never_dropped() {
    let hub = Hub::with(json!({ "messagesPerConversation": 5 }));
    let first = message(0, "assistant", "user", json!({ "run": "run_waits", "text": "kept as it is" }));
    hub.chat(post(&first, None, &run("waits", "assistant", json!({ "message": "m0" })), "s1"));
    for n in 1..=20 {
        hub.keep(ended(&format!("over{n}"), "assistant", n, json!({})), &[message(n, "assistant", "agent", json!({ "run": format!("run_over{n}") }))]);
    }
    hub.keep(json!(null), &[message(21, "builder", "notice", json!({}))]);
    assert_eq!(hub.texts("assistant"), ["text 16", "text 17", "text 18", "text 19", "text 20"]);
    assert_eq!(hub.texts("builder"), ["text 21"]);
    let kept = hub.chat(json!({ "runs": { "ids": ["run_waits", "run_over15", "run_over16", "run_over20"] } }));
    assert_eq!(kept.as_array().unwrap().iter().map(|run| &run["id"]).collect::<Vec<_>>(), ["run_waits", "run_over16", "run_over20"]);

    let underway = wait(|done| hub.store.underway(NOW, done)).unwrap();
    let underway = serde_json::to_value(underway).unwrap();
    assert_eq!((&underway[0]["account"], &underway[0]["runs"][0]["run"]["id"], &underway[1]), (&json!("anna"), &json!("run_waits"), &json!(null)));
    assert_eq!(underway[0]["runs"][0]["message"], json!(null));
}

#[test]
fn a_store_that_starts_finds_the_runs_in_every_file_and_then_remembers_who_has_some() {
    let hub = Hub::new();
    let asks = |hub: &Hub, account: &str, n: i64, id: &str| {
        let message = message(n, "assistant", "user", json!({}));
        hub.ask(account, json!({ "chat": post(&message, None, &run(id, "assistant", json!({})), "s1") }));
    };
    let running = |hub: &Hub| -> Vec<_> { wait(|done| hub.store.underway(NOW, done)).unwrap().into_iter().map(|found| (found.account, found.runs.len())).collect() };
    asks(&hub, "berta", 1, "b");
    asks(&hub, "anna", 2, "a");
    hub.keep(ended("a", "assistant", 1, json!({})), &[]);
    hub.close();

    let hub = Hub::of(hub.folder, json!({}));
    std::fs::create_dir_all(hub.file("carla").parent().unwrap()).unwrap();
    std::fs::write(hub.file("carla"), "no database, and it holds up no other").unwrap();
    assert_eq!(running(&hub), [("berta".to_owned(), 1)]);
    asks(&hub, "anna", 3, "again");
    assert_eq!(running(&hub), [("anna".to_owned(), 1), ("berta".to_owned(), 1)]);
    hub.keep(ended("again", "assistant", 2, json!({})), &[]);
    hub.ask("berta", json!("forget"));
    assert_eq!(running(&hub), []);

    // Files that nothing happened to are not read again. What another process brings is known once the account is asked.
    let other = Hub::of(hub.folder.clone(), json!({}));
    asks(&other, "dora", 4, "d");
    assert_eq!(running(&hub), []);
    hub.ask("dora", json!({ "chat": "sessions" }));
    assert_eq!(running(&hub), [("dora".to_owned(), 1)]);
}

#[test]
fn a_conversation_that_ends_leaves_nothing_but_the_names_of_its_files() {
    let hub = Hub::new();
    let files = |ids: &[&str]| json!({ "attachments": ids.iter().map(|id| json!({ "id": id, "name": "photo.png" })).collect::<Vec<_>>() });
    hub.keep(ended("a", "assistant:todo", 1, json!({})), &[message(1, "assistant:todo", "user", files(&["f1", "f2"])), message(2, "assistant:todo", "user", files(&["f2"]))]);
    hub.keep(json!(null), &[message(3, "assistant", "user", files(&["f3"]))]);
    assert_eq!(hub.chat(json!({ "end": { "conversation": "assistant:todo" } })), json!(["f1", "f2"]));
    assert_eq!((hub.chat(json!("count")), hub.chat(json!({ "report": { "run": "run_a" } }))), (json!(1), json!(null)));
    hub.close();
    assert!(!hub.has_bytes("anna", "text 1") && hub.has_bytes("anna", "text 3"));
}

#[test]
fn a_run_is_reported_with_what_it_answered_or_why_it_did_not() {
    let hub = Hub::new();
    hub.chat(post(&message(1, "assistant", "user", json!({ "run": "run_a" })), Some("k1"), &run("a", "assistant", json!({ "message": "m1" })), "s1"));
    let messages = [
        message(2, "assistant", "notice", json!({ "run": "run_a", "notice": "told" })),
        message(3, "assistant", "agent", json!({ "run": "run_a" })),
        message(4, "assistant", "notice", json!({ "run": "run_a", "notice": "failed" })),
    ];
    hub.keep(ended("a", "assistant", 4, json!({ "status": "failed", "message": "m1" })), &messages);
    let report = hub.chat(json!({ "report": { "run": "run_a" } }));
    assert_eq!((&report["run"]["status"], &report["key"], &report["message"]["id"]), (&json!("failed"), &json!("k1"), &json!("m1")));
    assert_eq!((&report["answer"]["id"], &report["failure"]["id"]), (&json!("m3"), &json!("m4")));
    assert_eq!(hub.chat(json!({ "lastNotice": { "conversation": "assistant", "kinds": ["told", "auth"] } })), json!("told"));
    assert_eq!(hub.chat(json!({ "lastNotice": { "conversation": "assistant", "kinds": ["auth"] } })), json!(null));
}

#[test]
fn a_run_is_found_by_its_mark_and_a_routine_by_its_last_report() {
    let hub = Hub::with(json!({ "messagesPerConversation": 5 }));
    let reported = |name: &str, n: i64, routine: &str, status: &str| {
        let more = json!({ "routine": { "id": routine, "title": routine }, "status": status });
        hub.keep(ended(name, "assistant", n, more), &[message(n, "assistant", "agent", json!({ "run": format!("run_{name}") }))]);
    };
    reported("AAAAAAAA1", 1, "r1", "done");
    reported("BBBBBBBB1", 2, "r1", "done");
    reported("CCCCCCCC1", 3, "r1", "failed");
    reported("DDDDDDDD1", 4, "r2", "done");
    hub.keep(ended("EEEEEEEE1", "assistant", 5, json!({ "routine": { "id": "r1", "title": "r1" } })), &[]);

    let marked = hub.chat(json!({ "marked": { "marks": ["BBBBBBBB", "DDDDDDDD", "XXXXXXXX"], "newest": 2 } }));
    let found: Vec<_> = marked.as_array().unwrap().iter().map(|one| (one["run"]["id"].as_str().unwrap(), &one["answer"])).collect();
    assert_eq!(found, [("run_BBBBBBBB1", &json!(null)), ("run_DDDDDDDD1", &json!("m4"))]);

    let reports = |since: i64| hub.chat(json!({ "reports": { "routines": ["r2", "r1", "r3"], "since": at(since) } }));
    let of = |reports: Value| reports.as_array().unwrap().iter().map(|one| one["answer"]["id"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
    assert_eq!((of(reports(0)), of(reports(3))), (vec!["m4".to_owned(), "m2".to_owned()], vec!["m4".to_owned()]));
}

#[test]
fn a_session_hears_what_routines_wrote_since_its_last_answer() {
    let hub = Hub::new();
    let routine = json!({ "id": "r1", "title": "Morning" });
    let report = |n: i64, conversation: &str| {
        let run = format!("r{n}");
        let said = message(n, conversation, "agent", json!({ "run": format!("run_{run}"), "routine": routine }));
        hub.keep(ended(&run, conversation, n, json!({ "routine": routine, "origin": "routine" })), &[said]);
    };
    let answer = |n: i64, more: Value| {
        let run = format!("a{n}");
        let question = message(n, "assistant", "user", json!({ "run": format!("run_{run}"), "channel": more["channel"] }));
        hub.keep(json!(null), &[question]);
        let mut done = ended(&run, "assistant", n, json!({ "message": format!("m{n}") }));
        done.as_object_mut().unwrap().extend(more["run"].as_object().cloned().unwrap_or_default());
        hub.keep(done, &[message(n + 1, "assistant", "agent", json!({ "run": format!("run_{run}") }))]);
    };
    let unheard = |agent: &str, phone: &[&str]| {
        hub.chat(json!({ "unheard": { "conversation": "assistant", "agent": agent, "message": "m99", "phone": phone, "since": at(0), "newest": 10 } }))
    };
    let news = |agent: &str, of: Value| hub.chat(json!({ "newsSince": { "conversation": "assistant", "agent": agent, "routine": of, "run": "run_now" } }));

    assert_eq!((news("claude", json!(null)), news("claude", json!("r1"))), (json!(null), json!(null)));
    report(1, "assistant");
    report(2, "assistant:todo");
    assert_eq!(ids(&unheard("claude", &["assistant:todo"])["here"]), ["m1"]);
    assert_eq!(ids(&unheard("claude", &["assistant:todo"])["phone"][0]), ["m2"]);
    // An answer on the page hears what was said there, and only one on the phone what arrived there.
    answer(3, json!({ "channel": null }));
    assert_eq!((ids(&unheard("claude", &["assistant:todo"])["here"]).len(), ids(&unheard("claude", &["assistant:todo"])["phone"][0])), (0, vec!["m2"]));
    answer(5, json!({ "channel": "telegram" }));
    assert_eq!(ids(&unheard("claude", &["assistant:todo"])["phone"][0]).len(), 0);
    // Another agent's session heard nothing, nor did one whose message was sent as it is.
    assert_eq!(ids(&unheard("codex", &[])["here"]), ["m1"]);
    report(7, "assistant");
    answer(8, json!({ "channel": null, "run": { "raw": true } }));
    assert_eq!(ids(&unheard("claude", &[])["here"]), ["m7"]);
    assert_eq!((news("claude", json!(null)), news("codex", json!(null)), news("claude", json!("r1"))), (json!(at(5)), json!(null), json!(at(7))));
    // A new conversation begins with nothing of before.
    hub.chat(json!({ "newSession": { "session": "s2", "divider": message(10, "assistant", "notice", json!({ "notice": "conversation" })) } }));
    assert_eq!((ids(&unheard("codex", &[])["here"]).len(), news("codex", json!(null))), (0, json!(at(10))));
}

#[test]
fn a_routine_hears_what_was_said_since_its_run_and_while_it_went() {
    let hub = Hub::new();
    let routine = json!({ "id": "r1", "title": "Morning" });
    hub.keep(run("r", "assistant", json!({ "routine": routine, "status": "running" })), &[message(1, "assistant", "notice", json!({ "run": "run_r", "notice": "told" }))]);
    hub.chat(post(&message(2, "assistant", "user", json!({ "run": "run_a" })), None, &run("a", "assistant", json!({ "message": "m2" })), "s1"));
    hub.keep(ended("r", "assistant", 3, json!({ "routine": routine })), &[message(3, "assistant", "agent", json!({ "run": "run_r", "routine": routine }))]);
    hub.keep(
        ended("a", "assistant", 4, json!({ "message": "m2" })),
        &[message(4, "assistant", "agent", json!({ "run": "run_a" })), message(5, "assistant", "notice", json!({ "notice": "command" }))],
    );
    let own = hub.chat(json!({ "byRoutine": { "conversation": "assistant", "routine": "r1", "newest": 10 } }));
    assert_eq!((ids(&own), &own[0]["run"]["id"]), (vec!["m3", "m1"], &json!("run_r")));
    assert_eq!(ids(&hub.chat(json!({ "byRoutine": { "conversation": "assistant", "routine": "r2", "newest": 10 } }))).len(), 0);
    let since = |after: i64| hub.chat(json!({ "sinceRun": { "conversation": "assistant", "run": "run_r", "after": after, "newest": 10 } }));
    assert_eq!(ids(&since(own[0]["seq"].as_i64().unwrap())), ["m4", "m2"]);
}

#[test]
fn a_deleted_person_is_no_longer_named_as_a_sender() {
    let hub = Hub::new();
    hub.keep(ended("a", "builder", 1, json!({ "sentBy": "quentin" })), &[]);
    let person = Person { id: "quentin".into(), handle: "quentin".into() };
    assert_eq!(wait(|done| hub.store.forget_person(person, Vec::new(), true, NOW, done)).unwrap().changed, 1);
    assert!(!hub.has_bytes("anna", "quentin"));
}

#[test]
fn an_archive_replaces_the_chat_but_not_what_goes_on() {
    let hub = Hub::new();
    hub.chat(post(&message(1, "assistant", "user", json!({})), None, &run("goes", "assistant", json!({ "status": "running" })), "s1"));
    hub.keep(ended("over", "assistant", 2, json!({})), &[]);
    let archive = json!({ "messages": [message(3, "builder", "user", json!({}))], "sessions": [{ "conversation": "builder", "session": "s9", "fresh": false }] });
    hub.chat(json!({ "import": archive }));
    assert_eq!((hub.texts("assistant").len(), hub.texts("builder")), (0, vec!["text 3".to_owned()]));
    assert_eq!(hub.chat(json!("sessions")), archive["sessions"]);
    let runs = hub.chat(json!({ "runs": { "ids": ["run_goes", "run_over"] } }));
    assert_eq!((&runs[0]["id"], &runs[1]), (&json!("run_goes"), &json!(null)));
}

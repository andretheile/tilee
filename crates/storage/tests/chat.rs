//! What the store promises about the chat. What the hub makes of it is asked from outside (`e2e/api/chat`).

mod support;

use std::fs;

use serde_json::{Value, json};
use support::Hub;
use tilee_storage::{ArchivedChat, ArchivedSession, Json, Person, Placed, Posted, Session, Time};

fn at(second: i64) -> Time {
    support::at(second * 1000)
}

/// A message `m<n>`, said in second `n`.
fn message(n: i64, conversation: &str, role: &str, more: Value) -> Value {
    with(json!({ "id": format!("m{n}"), "conversation": conversation, "role": role, "text": format!("text {n}"), "at": at(n), "run": null }), more)
}

/// A run `run_<name>` of the conversation, which waits.
fn run(name: &str, conversation: &str, more: Value) -> Value {
    let run = json!({ "id": format!("run_{name}"), "conversation": conversation, "status": "queued", "agent": "claude", "raw": false, "message": null, "routine": null, "endedAt": null });
    with(run, more)
}

fn ended(name: &str, conversation: &str, second: i64, more: Value) -> Value {
    with(run(name, conversation, json!({ "status": "done", "startedAt": at(second), "endedAt": at(second) })), more)
}

fn with(mut record: Value, more: Value) -> Value {
    if let (Some(record), Value::Object(more)) = (record.as_object_mut(), more) {
        record.extend(more);
    }
    record
}

fn json_of(record: &Value) -> Json {
    Json::of(record).unwrap()
}

fn read(record: &Json) -> Value {
    record.read().unwrap()
}

/// What a message or a run is found by.
fn id(record: &Json) -> String {
    read(record)["id"].as_str().unwrap().to_owned()
}

fn ids(placed: &[Placed]) -> Vec<String> {
    placed.iter().map(|one| id(&one.message)).collect()
}

/// The run of a message is in this agent session, and starts it or not.
fn in_session(posted: Posted) -> (String, bool) {
    match posted {
        Posted::Kept(Some(Session { session, fresh })) => (session, fresh),
        other => panic!("{other:?}"),
    }
}

impl Hub {
    fn post(&self, message: &Value, key: Option<&'static str>, run: Option<&Value>, session: &str) -> Posted {
        self.post_to("anna", message, key, run, session)
    }

    fn post_to(&self, account: &str, message: &Value, key: Option<&'static str>, run: Option<&Value>, session: &str) -> Posted {
        let (message, run, session) = (json_of(message), run.map(json_of), session.to_owned());
        self.changes(account, move |own| own.post(&message, key, run.as_ref(), &session))
    }

    fn keep(&self, run: Option<Value>, messages: &[Value]) {
        let (run, messages) = (run.as_ref().map(json_of), messages.iter().map(json_of).collect::<Vec<_>>());
        self.changes("anna", move |own| own.keep_run(run.as_ref(), &messages));
    }

    fn texts(&self, conversation: &'static str) -> Vec<String> {
        let messages = self.looks("anna", move |account| account.messages(Some(conversation), 1000));
        messages.iter().map(|message| read(message)["text"].as_str().unwrap().to_owned()).collect()
    }

    /// The divider that stands at the end of the conversation once session `s<n>` is asked for.
    fn new_session(&self, n: i64) -> String {
        let divider = json_of(&message(n, "assistant", "notice", json!({ "notice": "conversation" })));
        id(&self.changes("anna", move |own| own.new_session(&format!("s{n}"), divider)))
    }

    /// The accounts with runs that wait or go, and how many.
    fn underway(&self) -> Vec<(String, usize)> {
        self.store.underway().wait().unwrap().into_iter().map(|found| (found.account, found.runs.len())).collect()
    }

    /// Which of these runs are kept.
    fn runs<const N: usize>(&self, ids: [&'static str; N]) -> Vec<&'static str> {
        ids.into_iter().filter(|&id| self.looks("anna", move |account| account.run(id)).is_some()).collect()
    }
}

#[test]
fn a_message_sent_twice_is_kept_and_answered_once() {
    let hub = Hub::new();
    let (first, asks) = (message(1, "assistant", "user", json!({ "run": "run_a" })), run("a", "assistant", json!({ "message": "m1" })));
    assert_eq!(in_session(hub.post(&first, Some("k1"), Some(&asks), "s1")), ("s1".into(), true));

    let again = message(2, "assistant", "user", json!({ "run": "run_b" }));
    let Posted::Taken(taken) = hub.post(&again, Some("k1"), Some(&run("b", "assistant", json!({}))), "s2") else { panic!("it was kept again") };
    assert_eq!((read(&taken.message), taken.answer.is_some()), (first, false));
    let of = read(&taken.run.unwrap());
    assert_eq!((&of["id"], &of["session"], &of["startsSession"]), (&json!("run_a"), &json!("s1"), &json!(true)));
    assert_eq!(hub.texts("assistant"), ["text 1"]);

    // A command has no run: its answer is the notice after it.
    let command = message(3, "assistant", "user", json!({ "text": "/help" }));
    assert!(matches!(hub.post(&command, Some("k2"), None, "s3"), Posted::Kept(None)));
    let answer = message(4, "assistant", "notice", json!({ "notice": "command" }));
    hub.keep(None, std::slice::from_ref(&answer));
    let taken = |key: &'static str| hub.looks("anna", move |account| account.taken(key));
    let came = taken("k2").unwrap();
    assert_eq!((read(&came.message), read(&came.answer.unwrap()), came.run.is_some()), (command, answer, false));
    assert!(taken("k3").is_none());
}

#[test]
fn a_conversation_goes_on_in_its_agent_session_until_a_new_one_is_asked_for() {
    let hub = Hub::new();
    let ask = |n: i64, conversation: &str| {
        let run = run(&n.to_string(), conversation, json!({}));
        in_session(hub.post(&message(n, conversation, "user", json!({})), None, Some(&run), &format!("s{n}")))
    };
    assert_eq!((ask(1, "assistant"), ask(2, "assistant")), (("s1".into(), true), ("s1".into(), false)));
    assert_eq!(ask(3, "builder"), ("s3".into(), true));

    // Pressed twice it gives one divider, and a session that nothing was said in.
    assert_eq!((hub.new_session(4), hub.new_session(5)), ("m4".into(), "m4".into()));
    assert_eq!(ask(6, "assistant"), ("s5".into(), true));
    let session = |conversation: &str, session: &str| ArchivedSession { conversation: conversation.into(), session: session.into(), fresh: false };
    assert_eq!(hub.looks("anna", |account| account.sessions()), [session("assistant", "s5"), session("builder", "s3")]);
}

#[test]
fn runs_that_wait_or_go_are_told_with_their_message_and_never_dropped() {
    let hub = Hub::with(|options| options.messages_per_conversation = 5);
    let first = message(0, "assistant", "user", json!({ "run": "run_waits" }));
    hub.post(&first, None, Some(&run("waits", "assistant", json!({ "message": "m0" }))), "s1");
    let underway = || {
        let mut all = hub.store.underway().wait().unwrap();
        let runs = all.pop().unwrap().runs;
        assert_eq!((all.len(), runs.len(), id(&runs[0].run)), (0, 1, "run_waits".into()));
        runs[0].message.as_ref().map(read)
    };
    assert_eq!(underway(), Some(first));
    for n in 1..=20 {
        hub.keep(Some(ended(&format!("over{n}"), "assistant", n, json!({}))), &[message(n, "assistant", "agent", json!({ "run": format!("run_over{n}") }))]);
    }
    hub.keep(None, &[message(21, "builder", "notice", json!({}))]);
    assert_eq!(hub.texts("assistant"), ["text 16", "text 17", "text 18", "text 19", "text 20"]);
    assert_eq!(hub.texts("builder"), ["text 21"]);
    assert_eq!(hub.runs(["run_waits", "run_over15", "run_over16", "run_over20"]), ["run_waits", "run_over16", "run_over20"]);
    assert_eq!(underway(), None);
}

#[test]
fn a_store_that_starts_finds_the_runs_in_every_file_and_then_remembers_who_has_some() {
    let hub = Hub::new();
    let asks =
        |hub: &Hub, account: &str, n: i64, id: &str| _ = hub.post_to(account, &message(n, "assistant", "user", json!({})), None, Some(&run(id, "assistant", json!({}))), "s1");
    asks(&hub, "berta", 1, "b");
    asks(&hub, "anna", 2, "a");
    hub.keep(Some(ended("a", "assistant", 1, json!({}))), &[]);
    hub.close();

    let hub = Hub::of(hub.folder, |_| {});
    fs::create_dir_all(hub.file("carla").parent().unwrap()).unwrap();
    fs::write(hub.file("carla"), "no database, and it holds up no other").unwrap();
    assert_eq!(hub.underway(), [("berta".into(), 1)]);
    asks(&hub, "anna", 3, "again");
    assert_eq!(hub.underway(), [("anna".into(), 1), ("berta".into(), 1)]);
    hub.keep(Some(ended("again", "assistant", 2, json!({}))), &[]);
    hub.store.delete("berta").wait().unwrap();
    assert_eq!(hub.underway(), []);

    // Files that nothing happened to are not read again. What another process brings is known once the account is asked.
    let other = Hub::of(hub.folder.clone(), |_| {});
    asks(&other, "dora", 4, "d");
    assert_eq!(hub.underway(), []);
    hub.looks("dora", |account| account.sessions());
    assert_eq!(hub.underway(), [("dora".into(), 1)]);
}

#[test]
fn a_conversation_that_ends_leaves_nothing_but_the_names_of_its_files() {
    let hub = Hub::new();
    let files = |ids: &[&str]| json!({ "attachments": ids.iter().map(|id| json!({ "id": id, "name": "photo.png" })).collect::<Vec<_>>() });
    hub.keep(Some(ended("a", "assistant:todo", 1, json!({}))), &[message(1, "assistant:todo", "user", files(&["f1", "f2"])), message(2, "assistant:todo", "user", files(&["f2"]))]);
    hub.keep(None, &[message(3, "assistant", "user", files(&["f3"]))]);
    assert_eq!(hub.changes("anna", |own| own.end_conversation("assistant:todo")), ["f1", "f2"]);
    assert_eq!((hub.texts("assistant:todo").len(), hub.texts("assistant").len(), hub.runs(["run_a"])), (0, 1, vec![]));
    assert!(!hub.has_bytes("anna", "text 1") && hub.has_bytes("anna", "text 3"));
}

#[test]
fn a_run_is_reported_with_what_it_answered_or_why_it_did_not() {
    let hub = Hub::new();
    hub.post(&message(1, "assistant", "user", json!({ "run": "run_a" })), Some("k1"), Some(&run("a", "assistant", json!({ "message": "m1" }))), "s1");
    let messages = [
        message(2, "assistant", "notice", json!({ "run": "run_a", "notice": "told" })),
        message(3, "assistant", "agent", json!({ "run": "run_a" })),
        message(4, "assistant", "notice", json!({ "run": "run_a", "notice": "failed" })),
    ];
    hub.keep(Some(ended("a", "assistant", 4, json!({ "status": "failed", "message": "m1" }))), &messages);
    let report = |id: &'static str| hub.looks("anna", move |account| account.report(id));
    let said = report("run_a").unwrap();
    assert_eq!((&read(&said.run)["status"], said.key.as_deref()), (&json!("failed"), Some("k1")));
    assert_eq!([said.message, said.answer, said.failure].map(|message| id(&message.unwrap())), ["m1", "m3", "m4"]);
    assert!(report("run_b").is_none());
    let last_notice = |kinds: &'static [&str]| hub.looks("anna", move |account| account.last_notice("assistant", kinds));
    assert_eq!((last_notice(&["told", "auth"]).as_deref(), last_notice(&["auth"])), (Some("told"), None));
}

#[test]
fn a_run_is_found_by_its_mark_and_a_routine_by_its_last_report() {
    let hub = Hub::with(|options| options.messages_per_conversation = 5);
    let reported = |name: &str, n: i64, routine: &str, status: &str| {
        let more = json!({ "routine": { "id": routine, "title": routine }, "status": status });
        hub.keep(Some(ended(name, "assistant", n, more)), &[message(n, "assistant", "agent", json!({ "run": format!("run_{name}") }))]);
    };
    reported("AAAAAAAA1", 1, "r1", "done");
    reported("BBBBBBBB1", 2, "r1", "done");
    reported("CCCCCCCC1", 3, "r1", "failed");
    reported("DDDDDDDD1", 4, "r2", "done");
    hub.keep(Some(ended("EEEEEEEE1", "assistant", 5, json!({ "routine": { "id": "r1", "title": "r1" } }))), &[]);

    let marked = hub.looks("anna", |account| account.marked(&["BBBBBBBB", "DDDDDDDD", "XXXXXXXX"], 2));
    let found: Vec<_> = marked.iter().map(|one| (id(&one.run), one.answer.as_deref())).collect();
    assert_eq!(found, [("run_BBBBBBBB1".into(), None), ("run_DDDDDDDD1".into(), Some("m4"))]);

    let reports = |since: i64| {
        let reports = hub.looks("anna", move |account| account.reports(&["r2", "r1", "r3"].map(String::from), at(since)));
        reports.iter().map(|one| id(&one.answer)).collect::<Vec<_>>()
    };
    assert_eq!((reports(0), reports(3)), (vec!["m4".into(), "m2".into()], vec!["m4".into()]));
}

#[test]
fn a_session_hears_what_routines_wrote_since_its_last_answer() {
    let hub = Hub::new();
    let routine = json!({ "id": "r1", "title": "Morning" });
    let report = |n: i64, conversation: &str| {
        let run = format!("r{n}");
        let said = message(n, conversation, "agent", json!({ "run": format!("run_{run}"), "routine": routine }));
        hub.keep(Some(ended(&run, conversation, n, json!({ "routine": routine, "origin": "routine" }))), &[said]);
    };
    let answer = |n: i64, channel: Option<&str>, raw: bool| {
        let run = format!("a{n}");
        hub.keep(None, &[message(n, "assistant", "user", json!({ "run": format!("run_{run}"), "channel": channel }))]);
        let done = ended(&run, "assistant", n, json!({ "message": format!("m{n}"), "raw": raw }));
        hub.keep(Some(done), &[message(n + 1, "assistant", "agent", json!({ "run": format!("run_{run}") }))]);
    };
    // What it hears on the page, and in this conversation that arrives on the phone too.
    let here = |agent: &'static str| ids(&hub.looks("anna", move |account| account.unheard("assistant", agent, "m99", &[], at(0), 10)).here);
    let phone = || ids(&hub.looks("anna", |account| account.unheard("assistant", "claude", "m99", &["assistant:todo".into()], at(0), 10)).phone[0]);
    let news = |agent: &'static str, routine: Option<&'static str>| hub.looks("anna", move |account| account.news_since("assistant", agent, routine, "run_now"));

    assert_eq!((news("claude", None), news("claude", Some("r1"))), (None, None));
    report(1, "assistant");
    report(2, "assistant:todo");
    assert_eq!((here("claude"), phone()), (vec!["m1".into()], vec!["m2".into()]));
    // An answer on the page hears what was said there, and only one on the phone what arrived there.
    answer(3, None, false);
    assert_eq!((here("claude"), phone()), (vec![], vec!["m2".into()]));
    answer(5, Some("telegram"), false);
    assert_eq!(phone().len(), 0);
    // Another agent's session heard nothing, nor did one whose message was sent as it is.
    assert_eq!(here("codex"), ["m1"]);
    report(7, "assistant");
    answer(8, None, true);
    assert_eq!(here("claude"), ["m7"]);
    assert_eq!((news("claude", None), news("codex", None), news("claude", Some("r1"))), (Some(at(5)), None, Some(at(7))));
    // A new conversation begins with nothing of before.
    hub.new_session(10);
    assert_eq!((here("codex").len(), news("codex", None)), (0, Some(at(10))));
}

#[test]
fn a_routine_hears_what_was_said_since_its_run_and_while_it_went() {
    let hub = Hub::new();
    let routine = json!({ "id": "r1", "title": "Morning" });
    let begins = run("r", "assistant", json!({ "routine": routine, "status": "running" }));
    hub.keep(Some(begins), &[message(1, "assistant", "notice", json!({ "run": "run_r", "notice": "told" }))]);
    hub.post(&message(2, "assistant", "user", json!({ "run": "run_a" })), None, Some(&run("a", "assistant", json!({ "message": "m2" }))), "s1");
    hub.keep(Some(ended("r", "assistant", 3, json!({ "routine": routine }))), &[message(3, "assistant", "agent", json!({ "run": "run_r", "routine": routine }))]);
    hub.keep(
        Some(ended("a", "assistant", 4, json!({ "message": "m2" }))),
        &[message(4, "assistant", "agent", json!({ "run": "run_a" })), message(5, "assistant", "notice", json!({ "notice": "command" }))],
    );
    let by_routine = |routine: &'static str| hub.looks("anna", move |account| account.by_routine("assistant", routine, 10));
    let own = by_routine("r1");
    assert_eq!((ids(&own), id(own[0].run.as_ref().unwrap())), (vec!["m3".into(), "m1".into()], "run_r".into()));
    assert_eq!(by_routine("r2").len(), 0);
    let last = own[0].seq;
    assert_eq!(ids(&hub.looks("anna", move |account| account.since_run("assistant", "run_r", last, 10))), ["m4", "m2"]);
}

#[test]
fn a_deleted_person_is_no_longer_named_as_a_sender() {
    let hub = Hub::new();
    hub.keep(Some(ended("a", "builder", 1, json!({ "sentBy": "quentin" }))), &[]);
    let person = Person { id: "quentin".into(), handle: "quentin".into() };
    assert_eq!(hub.store.forget_person(person, [], true).wait().unwrap().changed, 1);
    assert!(!hub.has_bytes("anna", "quentin"));
}

#[test]
fn an_archive_replaces_the_chat_but_not_what_goes_on() {
    let hub = Hub::new();
    hub.post(&message(1, "assistant", "user", json!({})), None, Some(&run("goes", "assistant", json!({ "status": "running" }))), "s1");
    hub.keep(Some(ended("over", "assistant", 2, json!({}))), &[]);
    let sessions = vec![ArchivedSession { conversation: "builder".into(), session: "s9".into(), fresh: false }];
    let archive = ArchivedChat { messages: vec![json_of(&message(3, "builder", "user", json!({})))], sessions: sessions.clone() };
    hub.changes("anna", move |own| own.import_chat(&archive));
    assert_eq!((hub.texts("assistant").len(), hub.texts("builder")), (0, vec!["text 3".into()]));
    assert_eq!(hub.looks("anna", |account| account.sessions()), sessions);
    assert_eq!(hub.runs(["run_goes", "run_over"]), ["run_goes"]);
}

//! What the chat keeps, in files of its own.

use std::fs;

use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_kit::{Account, Answer, Clock, Own, Time};
use tilee_storage::{Json, Options, Store};

use super::*;

/// What the clock shows.
const NOW: Time = Time(1_797_000_000_000);

struct Hub {
    store: Store,
    folder: TempDir,
}

fn at(second: i64) -> Time {
    Time(NOW.0 + second * 1000)
}

/// A message `m<n>`, said in second `n`.
fn message(n: i64, conversation: &str, role: &str, more: Value) -> Message {
    read(with(json!({ "id": format!("m{n}"), "conversation": conversation, "role": role, "text": format!("text {n}"), "at": at(n), "run": null }), more))
}

/// A run `run_<name>` of the conversation, which waits.
fn run(name: &str, conversation: &str, more: Value) -> Kept {
    let run = json!({
        "id": format!("run_{name}"), "conversation": conversation, "origin": "chat", "status": "queued", "agent": "claude", "startedAt": null, "endedAt": null, "error": null,
        "message": null, "session": "", "startsSession": false, "takenAt": NOW, "raw": false, "under": {}, "told": 0,
    });
    read(with(run, more))
}

fn ended(name: &str, conversation: &str, second: i64, more: Value) -> Kept {
    run(name, conversation, with(json!({ "status": "done", "startedAt": at(second), "endedAt": at(second) }), more))
}

fn with(mut record: Value, more: Value) -> Value {
    if let (Some(record), Value::Object(more)) = (record.as_object_mut(), more) {
        record.extend(more);
    }
    record
}

fn read<T: serde::de::DeserializeOwned>(record: Value) -> T {
    serde_json::from_value(record).unwrap()
}

fn conversation(name: &str) -> Conversation {
    name.to_owned().try_into().unwrap()
}

/// What a message or a run is found by.
fn id(record: &Json) -> String {
    record.read::<Value>().unwrap()["id"].as_str().unwrap().to_owned()
}

fn ids(placed: &[Placed]) -> Vec<&str> {
    placed.iter().map(|one| one.message.id.as_str()).collect()
}

impl Hub {
    fn new() -> Self {
        let (folder, clock) = (tempfile::tempdir().unwrap(), Clock::new());
        clock.set(Some(NOW));
        Self { store: Store::new(folder.path(), &Options::with(20_000_000), clock), folder }
    }

    fn looks<T: Send + 'static>(&self, work: impl FnOnce(&Account<'_>) -> Answer<T> + Send + 'static) -> T {
        self.store.look("anna", work).wait().unwrap()
    }

    fn changes<T: Send + 'static>(&self, work: impl FnOnce(&Own<'_>) -> Answer<T> + Send + 'static) -> T {
        self.store.change("anna", work).wait().unwrap()
    }

    /// The agent session that the run is in then, and whether it starts that.
    fn post(&self, message: Message, key: Option<&'static str>, run: Kept) -> (String, bool) {
        let id = run.run.id.clone();
        self.changes(move |own| post(own, &message, key, Some(run)));
        let kept: Kept = self.looks(move |own| super::run(own, &id)).unwrap().read().unwrap();
        (kept.session, kept.starts_session)
    }

    fn keep<const N: usize>(&self, run: Option<Kept>, messages: [Message; N]) {
        self.changes(move |own| {
            run.iter().try_for_each(|run| keep_run(own, run))?;
            messages.iter().try_for_each(|message| say(own, message))
        });
    }

    fn texts(&self, of: &str) -> Vec<String> {
        let of = conversation(of);
        let messages = self.looks(move |own| messages(own, Some(&of), 1000));
        messages.iter().map(|message| message.read::<Message>().unwrap().text).collect()
    }

    /// The divider that stands at the end of the conversation once a new agent session is asked for in second `n`.
    fn starts_anew(&self, n: i64) -> String {
        let divider = message(n, "assistant", "notice", json!({ "notice": "conversation" }));
        id(&self.changes(move |own| start_anew(own, &divider)))
    }

    /// The agent sessions by their conversations.
    fn sessions(&self) -> Vec<Session> {
        self.looks(sessions)
    }

    /// Which of these runs are kept.
    fn runs<const N: usize>(&self, ids: [&'static str; N]) -> Vec<&'static str> {
        ids.into_iter().filter(|&id| self.looks(move |own| super::run(own, id)).is_some()).collect()
    }

    /// Whether the account's folder has this text anywhere in its bytes.
    fn has_bytes(&self, text: &str) -> bool {
        let files = fs::read_dir(self.folder.path().join("users/anna")).unwrap();
        files.flatten().any(|file| fs::read(file.path()).unwrap().windows(text.len()).any(|bytes| bytes == text.as_bytes()))
    }
}

#[test]
fn a_message_sent_twice_is_known_with_what_came_of_it() {
    let hub = Hub::new();
    let taken = |key: &'static str| hub.looks(move |own| taken(own, key));
    let (session, starts) = hub.post(message(1, "assistant", "user", json!({ "run": "run_a" })), Some("k1"), run("a", "assistant", json!({ "message": "m1" })));
    assert!(starts);

    let came = taken("k1").unwrap();
    assert_eq!((id(&came.message), came.answer.is_some()), ("m1".into(), false));
    let of: Kept = came.run.unwrap().read().unwrap();
    assert_eq!((of.run.id, of.session, of.starts_session), ("run_a".into(), session, true));
    // Whoever does not ask first can keep it no second time.
    let again = message(2, "assistant", "user", json!({}));
    assert!(hub.store.change("anna", move |own| post(own, &again, Some("k1"), None)).wait().is_err());
    assert_eq!(hub.texts("assistant"), ["text 1"]);

    // A command has no run: its answer is the notice after it.
    let command = message(3, "assistant", "user", json!({ "text": "/help" }));
    hub.changes(move |own| post(own, &command, Some("k2"), None));
    hub.keep(None, [message(4, "assistant", "notice", json!({ "notice": "command" }))]);
    let came = taken("k2").unwrap();
    assert_eq!((id(&came.message), id(&came.answer.unwrap()), came.run.is_some()), ("m3".into(), "m4".into(), false));
    assert!(taken("k3").is_none());
}

#[test]
fn a_conversation_goes_on_in_its_agent_session_until_a_new_one_is_asked_for() {
    let hub = Hub::new();
    let ask = |n: i64, conversation: &str| hub.post(message(n, conversation, "user", json!({})), None, run(&n.to_string(), conversation, json!({})));
    let (first, starts) = ask(1, "assistant");
    assert_eq!((starts, ask(2, "assistant")), (true, (first.clone(), false)));
    let (builders, starts) = ask(3, "builder");
    assert!(starts && builders != first);

    // Pressed twice it gives one divider, and a session that nothing was said in.
    assert_eq!((hub.starts_anew(4), hub.starts_anew(5)), ("m4".into(), "m4".into()));
    let (second, starts) = ask(6, "assistant");
    assert!(starts && second != first);
    let session = |conversation: &str, session: String| Session { conversation: conversation.into(), session, fresh: false };
    assert_eq!(hub.sessions(), [session("assistant", second), session("builder", builders)]);
}

#[test]
fn of_a_conversation_the_newest_are_kept_and_every_run_that_waits_or_goes() {
    let hub = Hub::new();
    hub.post(message(0, "assistant", "user", json!({ "run": "run_waits" })), None, run("waits", "assistant", json!({ "message": "m0" })));
    let its_message = || {
        let waits = hub.looks(|own| Ok(underway(own)?));
        assert_eq!((waits.len(), id(&waits[0].run)), (1, "run_waits".into()));
        waits[0].message.as_ref().map(id)
    };
    assert_eq!(its_message(), Some("m0".into()));
    hub.changes(|own| {
        for n in 1..=KEPT + 15 {
            keep_run(own, &ended(&format!("over{n}"), "assistant", n, json!({})))?;
            say(own, &message(n, "assistant", "agent", json!({ "run": format!("run_over{n}") })))?;
        }
        Ok(())
    });
    hub.keep(None, [message(1000, "builder", "notice", json!({}))]);
    assert_eq!(hub.texts("assistant"), (16..=KEPT + 15).map(|n| format!("text {n}")).collect::<Vec<_>>());
    assert_eq!(hub.texts("builder"), ["text 1000"]);
    assert_eq!(hub.runs(["run_waits", "run_over15", "run_over16", "run_over515"]), ["run_waits", "run_over16", "run_over515"]);
    assert_eq!(its_message(), None);
}

#[test]
fn a_conversation_that_ends_leaves_nothing_but_the_names_of_its_files() {
    let hub = Hub::new();
    let files = |ids: &[&str]| json!({ "attachments": ids.iter().map(|id| json!({ "id": id, "name": "photo.png", "size": 1, "type": "image/png" })).collect::<Vec<_>>() });
    let (first, second) = (message(1, "assistant:todo", "user", files(&["f1", "f2"])), message(2, "assistant:todo", "user", files(&["f2"])));
    hub.keep(Some(ended("a", "assistant:todo", 1, json!({}))), [first, second]);
    hub.keep(None, [message(3, "assistant", "user", files(&["f3"]))]);
    assert_eq!(hub.changes(|own| end_conversation(own, &conversation("assistant:todo"))), ["f1", "f2"]);
    assert_eq!((hub.texts("assistant:todo").len(), hub.texts("assistant").len(), hub.runs(["run_a"])), (0, 1, vec![]));
    assert!(!hub.has_bytes("text 1") && hub.has_bytes("text 3"));
}

#[test]
fn a_run_is_reported_with_what_it_answered_or_why_it_did_not() {
    let hub = Hub::new();
    hub.post(message(1, "assistant", "user", json!({ "run": "run_a" })), Some("k1"), run("a", "assistant", json!({ "message": "m1" })));
    let messages = [
        message(2, "assistant", "notice", json!({ "run": "run_a", "notice": "told" })),
        message(3, "assistant", "agent", json!({ "run": "run_a" })),
        message(4, "assistant", "notice", json!({ "run": "run_a", "notice": "failed" })),
    ];
    hub.keep(Some(ended("a", "assistant", 4, json!({ "status": "failed", "message": "m1" }))), messages);
    let report = |id: &'static str| hub.looks(move |own| report(own, id));
    let said = report("run_a").unwrap();
    assert_eq!((said.run.run.status, said.key.as_deref()), (crate::run::Status::Failed, Some("k1")));
    assert_eq!([said.message, said.answer, said.failure].map(|message| message.unwrap().id), ["m1", "m3", "m4"]);
    assert!(report("run_b").is_none());
    let last_notice = |kinds: &'static [Notice]| hub.looks(move |own| last_notice(own, &Conversation::Assistant, kinds));
    assert_eq!((last_notice(&[Notice::Told, Notice::Auth]), last_notice(&[Notice::Auth])), (Some(Notice::Told), None));
}

#[test]
fn a_run_is_found_by_its_mark_and_a_routine_by_its_last_report() {
    let hub = Hub::new();
    let reported = |name: &str, n: i64, routine: &str, status: &str| {
        let more = json!({ "routine": { "id": routine, "title": routine }, "status": status });
        hub.keep(Some(ended(name, "assistant", n, more)), [message(n, "assistant", "agent", json!({ "run": format!("run_{name}") }))]);
    };
    reported("AAAAAAAA1", 1, "r1", "done");
    reported("BBBBBBBB1", 2, "r1", "done");
    reported("CCCCCCCC1", 3, "r1", "failed");
    reported("DDDDDDDD1", 4, "r2", "done");
    hub.keep(Some(ended("EEEEEEEE1", "assistant", 5, json!({ "routine": { "id": "r1", "title": "r1" } }))), []);

    let marked = hub.looks(|own| marked(own, &["BBBBBBBB", "DDDDDDDD", "XXXXXXXX"].map(String::from).into(), 2));
    let found: Vec<_> = marked.iter().map(|(kept, answer)| (kept.run.id.as_str(), answer.as_deref())).collect();
    assert_eq!(found, [("run_BBBBBBBB1", None), ("run_DDDDDDDD1", Some("m4"))]);

    let reports = |since: i64| {
        let reports = hub.looks(move |own| reports(own, &["r2", "r1", "r3"].map(String::from), at(since)));
        reports.into_iter().map(|(_, answer)| answer.id).collect::<Vec<_>>()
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
        hub.keep(Some(ended(&run, conversation, n, json!({ "routine": routine, "origin": "routine" }))), [said]);
    };
    let answer = |n: i64, channel: Option<&str>, raw: bool| {
        let run = format!("a{n}");
        hub.keep(None, [message(n, "assistant", "user", json!({ "run": format!("run_{run}"), "channel": channel }))]);
        let done = ended(&run, "assistant", n, json!({ "message": format!("m{n}"), "raw": raw }));
        hub.keep(Some(done), [message(n + 1, "assistant", "agent", json!({ "run": format!("run_{run}") }))]);
    };
    let now = |agent: &str, routine: Option<&str>| run("now", "assistant", json!({ "agent": agent, "routine": routine.map(|id| json!({ "id": id, "title": id })) }));
    // What it hears on the page, and in this conversation that arrives on the phone too.
    let hears = |agent: &str, phone: &'static [&str]| {
        let kept = now(agent, None);
        hub.looks(move |own| unheard(own, &kept, "m99", &phone.iter().map(|name| conversation(name)).collect::<Vec<_>>(), at(0), 10))
    };
    let here = |agent: &str| ids(&hears(agent, &[]).here).into_iter().map(str::to_owned).collect::<Vec<_>>();
    let phone = || ids(&hears("claude", &["assistant:todo"]).phone[0]).into_iter().map(str::to_owned).collect::<Vec<_>>();
    let news = |agent: &str, routine: Option<&str>| {
        let kept = now(agent, routine);
        hub.looks(move |own| news_since(own, &kept))
    };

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
    hub.starts_anew(10);
    assert_eq!((here("codex").len(), news("codex", None)), (0, Some(at(10))));
}

#[test]
fn a_routine_hears_what_was_said_since_its_run_and_while_it_went() {
    let hub = Hub::new();
    let routine = json!({ "id": "r1", "title": "Morning" });
    let begins = run("r", "assistant", json!({ "routine": routine, "status": "running" }));
    hub.keep(Some(begins), [message(1, "assistant", "notice", json!({ "run": "run_r", "notice": "told" }))]);
    hub.post(message(2, "assistant", "user", json!({ "run": "run_a" })), None, run("a", "assistant", json!({ "message": "m2" })));
    hub.keep(Some(ended("r", "assistant", 3, json!({ "routine": routine }))), [message(3, "assistant", "agent", json!({ "run": "run_r", "routine": routine }))]);
    hub.keep(
        Some(ended("a", "assistant", 4, json!({ "message": "m2" }))),
        [message(4, "assistant", "agent", json!({ "run": "run_a" })), message(5, "assistant", "notice", json!({ "notice": "command" }))],
    );
    let by_routine = |routine: &'static str| hub.looks(move |own| by_routine(own, &Conversation::Assistant, routine, 10));
    let own = by_routine("r1");
    assert_eq!((ids(&own), own[0].of.as_ref().map(|routine| routine.id.as_str())), (vec!["m3", "m1"], Some("r1")));
    assert_eq!(by_routine("r2").len(), 0);
    let last = own[0].seq;
    assert_eq!(ids(&hub.looks(move |own| since_run(own, &Conversation::Assistant, "run_r", last, 10))), ["m4", "m2"]);
}

#[test]
fn an_archive_replaces_the_chat_but_not_what_goes_on() {
    let hub = Hub::new();
    hub.post(message(1, "assistant", "user", json!({})), None, run("goes", "assistant", json!({ "status": "running" })));
    hub.keep(Some(ended("over", "assistant", 2, json!({}))), []);
    let sessions = vec![Session { conversation: "builder".into(), session: "s9".into(), fresh: false }];
    let brought = sessions.clone();
    hub.changes(move |own| replace(own, [message(3, "builder", "user", json!({}))], &brought));
    assert_eq!((hub.texts("assistant").len(), hub.texts("builder")), (0, vec!["text 3".into()]));
    assert_eq!(hub.sessions(), sessions);
    assert_eq!(hub.runs(["run_goes", "run_over"]), ["run_goes"]);
}

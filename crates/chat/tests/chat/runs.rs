//! What is asked of the agents goes to the workspace, and comes back as an answer.

use std::convert::Infallible;
use std::pin::pin;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, header};
use futures_util::future::{Either, select};
use futures_util::stream::once;
use serde_json::{Value, json};
use tilee_chat::{Conversation, FileShown, HasFiles, Notice, OfferCard, Routine, Standing, Status};
use tilee_kit::{Answer, By, Caller, Everyone, RunKind, secrets};
use tilee_rules::internet::Level;
use tilee_rules::say;
use tokio::sync::oneshot;
use tokio::time::timeout;

use crate::hub::{Agents, Chosen, Hub, Internet, NOW, Page, Settings, access, keep_run, kept_run, routine, said};

/// The next run that the workspace gets.
async fn next_run(runner: &mut Page) -> Value {
    let trigger = runner.hears().await;
    assert_eq!(trigger["type"], "agent-run", "{trigger}");
    trigger
}

fn done(text: &str) -> Value {
    json!([{ "type": "end", "ok": true, "text": text, "error": null, "commit": null }])
}

fn failed(kind: &str, message: &str) -> Value {
    json!([{ "type": "end", "ok": false, "text": "", "error": { "kind": kind, "message": message }, "commit": null }])
}

#[tokio::test]
async fn a_message_goes_to_the_workspace_at_once() {
    let hub = Hub::new().await;
    let (mut runner, mut page) = (hub.runner().await, hub.page());
    let answer = hub.writes("builder", "Add a clock").await;
    let run = &answer["run"];
    let mut goes = next_run(&mut runner).await;
    let taken = |goes: &mut Value, name: &str| goes.as_object_mut().unwrap().remove(name).unwrap().as_str().unwrap().to_owned();
    let [_id, session, token] = ["id", "conversation", "runToken"].map(|name| taken(&mut goes, name));
    assert!(session.starts_with("cv_") && token.starts_with("br_") && token.len() == 46);
    let sent = json!({
        "type": "agent-run", "run": run["id"], "agent": "claude", "prompt": "Add a clock", "newConversation": true, "mode": "builder", "origin": "chat",
        "model": "opus", "effort": null
    });
    assert_eq!(goes, sent);
    assert_eq!((&run["status"], &run["startedAt"]), (&json!("running"), &json!(NOW)));

    let shown = json!({ "conversation": "builder", "run": run, "queued": 0, "queuedInMode": 0 });
    assert_eq!(page.heard().await, [json!({ "conversation": "builder", "message": answer["message"] }), shown]);
    let state = hub.reads("builder").await;
    let so_far = json!({ "text": "", "activity": [], "activitySaid": [] });
    assert_eq!((&state["run"]["id"], &state["run"]["text"], &state["run"]["activity"]), (&run["id"], &so_far["text"], &so_far["activity"]));
    let line = format!("chat.dispatched run={} agent=claude mode=builder origin=chat ms=0", run["id"].as_str().unwrap());
    assert!(hub.log().iter().any(|written| written.ends_with(&line)), "{:?}", hub.log());
}

/// Has every file that is called `file:` and a letter.
struct Letters;

impl HasFiles for Letters {
    fn named(&self, _: &Everyone<'_>, account: &str, text: &str) -> Answer<Vec<FileShown>> {
        let file = |id: &str| FileShown { id: id.into(), name: format!("{account}'s {id}"), size: 1, is_picture: true, kind: "image/png".into(), is_over: id == "x" };
        Ok(text.split_whitespace().filter_map(|word| word.strip_prefix("file:")).map(file).collect())
    }

    fn address(&self, account: &Arc<str>, id: &str, session: &Arc<str>) -> String {
        format!("{account}/{id}/{session}")
    }
}

#[tokio::test]
async fn an_answer_is_shown_with_the_files_that_it_names_to_each_session_with_its_own_addresses() {
    let hub = Hub::new().await;
    hub.chat.shows_files(Arc::new(Letters));
    let _runner = hub.runner().await;
    let run = hub.run("assistant", "Plot file:a").await;
    let session = |name: &str| Caller::new("anna", By::Session { person: "anna".into(), session: name.into() }, |_| Ok(true));
    let mut pages = [hub.page_as(&session("phone")), hub.page_as(&session("laptop")), hub.page()];
    hub.ends(&run, "file:b and file:x").await;
    let file = |id: &str, url: Value| json!({ "id": id, "name": format!("anna's {id}"), "size": 1, "picture": true, "type": "image/png", "url": url });
    for (page, url) in pages.iter_mut().zip([json!("anna/b/phone"), json!("anna/b/laptop"), Value::Null]) {
        let mut over = file("x", Value::Null);
        over["expired"] = true.into();
        assert_eq!(page.hears().await["message"]["files"], json!([file("b", url), over]));
    }
    let messages = &hub.reads("assistant").await["messages"];
    assert_eq!((messages[0].get("files"), &messages[1]["files"][0]), (None, &file("b", format!("anna/b/{}", secrets::hash("annas")).into())));
}

#[tokio::test]
async fn what_a_run_says_is_shown_as_it_comes_and_its_answer_stays() {
    let hub = Hub::new().await;
    let _runner = hub.runner().await;
    let run = hub.run("assistant", "What is on today?").await;
    let mut page = hub.page();
    let long = format!("Reading  {}", "é".repeat(200));
    let events = json!([
        { "type": "start" },
        { "type": "activity", "label": "Reading the calendar", "labelSaid": { "code": "run.reads" } },
        { "type": "activity", "label": "Reading the calendar" },
        { "type": "text", "text": "You have " },
        { "type": "activity", "label": long, "labelSaid": { "code": "run.reads" } },
        { "type": "text", "text": "" }
    ]);
    assert_eq!(hub.says(&run, events).await, (200, json!({ "ok": true })));
    let event = |event: Value| json!({ "conversation": "assistant", "run": run, "event": event });
    let cut = format!("Reading {}", "é".repeat(112));
    let shown = [
        event(json!({ "type": "activity", "label": "Reading the calendar", "labelSaid": { "code": "run.reads" } })),
        event(json!({ "type": "text", "text": "You have " })),
        event(json!({ "type": "activity", "label": cut })),
    ];
    assert_eq!(page.heard().await, shown);
    let state = hub.reads("assistant").await;
    assert_eq!((&state["run"]["text"], &state["run"]["activity"]), (&json!("You have "), &json!(["Reading the calendar", cut])));
    assert_eq!(state["run"]["activitySaid"], json!([{ "code": "run.reads" }, null]));

    let end = json!([{ "type": "end", "ok": true, "text": " You have two meetings. ", "model": "claude-opus-5\n" }, { "type": "text", "text": "late" }]);
    assert_eq!(hub.says(&run, end).await.0, 200);
    let state = hub.reads("assistant").await;
    assert_eq!((said(&state), &state["run"]), (vec![("user", "What is on today?"), ("agent", "You have two meetings.")], &Value::Null));
    let answer = &state["messages"][1];
    assert_eq!((&answer["run"], &answer["model"]), (&json!(run), &json!("claude-opus-5")));
    let heard = page.heard().await;
    assert_eq!((&heard[0]["message"], &heard[1]["run"]["status"], heard.len()), (answer, &json!("done"), 2));
    let ended = hub.ended();
    assert_eq!((ended[0].run.status, ended[0].answer.as_deref(), ended[0].failure.as_deref()), (Status::Done, Some("You have two meetings."), None));
    assert_eq!(hub.says(&run, done("again")).await.1["error"]["code"], "run_ended");
}

#[tokio::test]
async fn what_a_workspace_says_is_checked_and_is_of_its_own_runs() {
    let hub = Hub::new().await;
    let _runner = hub.runner().await;
    let run = hub.run("builder", "Hi").await;
    let too_many = vec![json!({ "type": "text", "text": "" }); 1001];
    for (events, place) in [
        (json!("nope"), "events"),
        (json!([{ "type": "shout", "text": "x" }]), "events.0"),
        (json!([null]), "events.0"),
        (json!([{ "type": "text", "text": 3 }]), "events.0.text"),
        (json!([{ "type": "end" }]), "events.0.ok"),
        (json!([{ "type": "end", "ok": false, "error": { "kind": "oops" } }]), "events.0.error.kind"),
        (json!([{ "type": "end", "ok": true, "stray": "../elsewhere" }]), "events.0.stray"),
        (json!([{ "type": "end", "ok": true, "commit": "HEAD" }]), "events.0.commit"),
        (json!([{ "type": "end", "ok": true, "playbooks": ["No Tile"] }]), "events.0.playbooks.0"),
        // Nothing of what is refused is taken.
        (json!([{ "type": "text", "text": "Hello" }, { "type": "start", "internet": { "asked": "off", "given": "all" } }]), "events.1.internet.given"),
        (json!(too_many), "events"),
    ] {
        let (status, body) = hub.says(&run, events).await;
        assert_eq!((status, &body["error"]["code"]), (400, &json!("invalid_body")), "{body}");
        assert_eq!(body["error"]["message"].as_str().unwrap().split_once(": ").unwrap().0, place, "{body}");
    }
    let path = format!("/api/workspace/runs/{run}/events");
    assert_eq!(hub.posts("bw_club", &path, json!({ "events": done("hijacked") })).await.1["error"]["code"], "unknown_run");
    assert_eq!(hub.says("run_unknown0", json!([])).await.1["error"]["code"], "unknown_run");
    assert_eq!(hub.refused("POST", &path, json!({ "events": [] })).await.0, 403);
    let state = hub.reads("builder").await;
    assert_eq!((&state["run"]["status"], &state["run"]["text"]), (&json!("running"), &json!("")));
}

#[tokio::test]
async fn one_goes_after_the_other_and_the_builder_beside_the_assistant() {
    let hub = Hub::new().await;
    hub.chat.keeps_from("https://tilee.example/api/mcp".into());
    let mut runner = hub.runner().await;
    let first = hub.run("assistant", "one").await;
    let builds = hub.run("builder", "a clock").await;
    assert_eq!([next_run(&mut runner).await, next_run(&mut runner).await].map(|goes| goes["run"].clone()), [json!(first), json!(builds)]);
    let second = hub.writes("assistant", "two").await["run"].clone();
    let does = hub.starts(routine()).await.unwrap();
    assert_eq!((&second["status"], hub.reads("assistant").await["queued"].clone()), (&json!("queued"), json!(2)));
    assert!(runner.heard().await.is_empty());

    hub.ends(&first, "Fine.").await;
    let goes = next_run(&mut runner).await;
    assert_eq!((&goes["run"], &goes["prompt"], &goes["newConversation"]), (&second["id"], &json!("two"), &json!(false)));
    hub.ends(second["id"].as_str().unwrap(), "Fine.").await;
    let goes = next_run(&mut runner).await;
    // A routine has a session of its own every time, a smaller model and no internet, unless its person chose otherwise.
    let is = json!({
        "id": goes["id"], "runToken": goes["runToken"], "type": "agent-run", "run": does.id, "agent": "claude", "prompt": "Which plants need water?",
        "conversation": "routine:r1", "newConversation": true, "mode": "assistant", "origin": "routine", "model": "haiku", "effort": null, "internet": "off",
        "ownMcp": "https://tilee.example/api/mcp",
        "notes": { "own": null, "read": "all", "make": [] }, "routine": { "id": "r1", "title": "Plants", "quiet": false }
    });
    assert_eq!(goes, is);
    assert_eq!(hub.reads("builder").await["run"]["id"], json!(builds));
}

#[tokio::test]
async fn a_run_is_started_as_its_person_chose() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    let own = json!({ "model": null, "effort": null });
    hub.has("anna", Settings(json!({ "agent": "claude", "settings": { "builder": own, "assistant": { "model": "sonnet", "effort": "high" }, "routine": own } }))).await;
    hub.has("anna", Internet(json!({ "assistant": "sites", "routine": "search", "sites": ["example.org"] }))).await;
    hub.kit.change_all(|everyone| Ok(everyone.db().execute("UPDATE users SET language = 'de' WHERE id = 'anna'", [])?)).await.unwrap();
    let run = hub.run("assistant", "/compact").await;
    let goes = next_run(&mut runner).await;
    assert_eq!([&goes["model"], &goes["effort"], &goes["internet"]], ["sonnet", "high", "sites"]);
    assert_eq!((&goes["sites"], &goes["raw"], &goes["language"]), (&json!(["example.org"]), &json!(true), &json!("de")));
    hub.ends(&run, "").await;

    hub.starts(routine()).await.unwrap();
    let goes = next_run(&mut runner).await;
    assert_eq!((&goes["model"], &goes["internet"], goes.get("sites")), (&json!("haiku"), &json!("search"), None));
    hub.ends(goes["run"].as_str().unwrap(), "").await;
    // This one has a level of its own.
    hub.routines.lock().unwrap().insert("r1", Standing { internet: Some(Level::Sites), ..Standing::default() });
    hub.starts(routine()).await.unwrap();
    let goes = next_run(&mut runner).await;
    assert_eq!((&goes["internet"], &goes["sites"]), (&json!("sites"), &json!(["example.org"])));
}

#[tokio::test]
async fn what_waits_goes_when_the_workspace_is_back() {
    let hub = Hub::new().await;
    assert_eq!(hub.refused("POST", "/api/chat/messages", json!({ "text": "Hi" })).await, (409, "workspace_offline".into()));
    let runner = hub.runner().await;
    let (first, second) = (hub.run("assistant", "one").await, hub.run("assistant", "two").await);
    drop(runner);
    // What went still reports, and ends.
    hub.ends(&first, "one is done").await;
    let state = hub.reads("assistant").await;
    assert_eq!((&state["run"], &state["queued"]), (&Value::Null, &json!(1)));
    let mut runner = hub.runner().await;
    assert_eq!(next_run(&mut runner).await["run"], json!(second));
    assert_eq!(hub.reads("assistant").await["run"]["id"], json!(second));
}

#[tokio::test]
async fn a_run_may_do_something_for_as_long_as_it_goes() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    let run = hub.run("assistant", "Hi").await;
    let token = next_run(&mut runner).await["runToken"].as_str().unwrap().to_owned();
    let path = |run: &str, what: &str| format!("/api/workspace/runs/{run}/{what}");
    let code = async |token: &str, path: &str, body: Value| hub.posts(token, path, body).await.1["error"]["code"].as_str().unwrap_or("taken").to_owned();

    let steps = json!({ "texts": ["And tomorrow?", "Thanks"] });
    assert_eq!(hub.posts(&token, &path(&run, "next"), steps.clone()).await, (200, json!({ "shown": true })));
    assert_eq!(code("bw_anna", &path(&run, "next"), steps.clone()).await, "run_token_required");
    assert_eq!(code(&token, &path("run_unknown0", "next"), steps.clone()).await, "unknown_run");
    for texts in [json!([" a"]), json!([""]), json!(["a\nb"]), json!(["x".repeat(81)]), json!(["a", "a"])] {
        assert_eq!(code(&token, &path(&run, "next"), json!({ "texts": texts })).await, "invalid_suggestion");
    }
    for texts in [json!([]), json!(["a", "b", "c", "d"])] {
        assert_eq!(code(&token, &path(&run, "next"), json!({ "texts": texts })).await, "invalid_body");
    }
    assert_eq!(code(&token, &path(&run, "suggestion"), json!({ "request": " " })).await, "invalid_body");
    assert_eq!(code(&token, &path(&run, "suggestion"), json!({ "request": " A clock " })).await, "taken");
    // It is no workspace, and tells nothing of itself or another run.
    assert_eq!(code(&token, &path(&run, "events"), json!({ "events": [] })).await, "token_not_allowed");

    hub.ends(&run, "").await;
    let state = hub.reads("assistant").await;
    let answer = &state["messages"][1];
    assert_eq!((&answer["text"], &answer["textSaid"]["code"]), (&json!("I have a suggestion for the builder."), &json!("chat.suggestion_only")));
    assert_eq!((&answer["suggestion"], &answer["next"]), (&json!({ "request": "A clock" }), &json!(["And tomorrow?", "Thanks"])));
    assert_eq!(hub.posts(&token, &path(&run, "next"), steps).await.0, 401);
}

#[tokio::test]
async fn the_builder_may_offer_ideas_of_the_gallery_instead_of_building() {
    let hub = Hub::new().await;
    let _runner = hub.runner().await;
    let run = hub.run("builder", "I want to see my week").await;
    let by = |id: &str, kind| Caller::new("anna", By::Run(tilee_kit::Run { id: id.into(), kind }), |_| Ok(true));
    let offers = async |caller: Caller, run: &str, sentences: &[&str]| {
        let cards = sentences.iter().map(|&sentence| OfferCard { entry: "gi_product_week".into(), sentence: sentence.into() }).collect();
        hub.chat.offers(&caller, run, cards).await.map_err(|refusal| refusal.code().to_owned())
    };

    assert_eq!(offers(by(&run, RunKind::Assistant), &run, &["It fits."]).await, Err("token_not_allowed".into()));
    assert_eq!(offers(by("run_other", RunKind::Builder), &run, &["It fits."]).await, Err("unknown_run".into()));
    // What it says last is what it offers.
    for sentences in [["It nearly fits."], ["It fits."]] {
        assert_eq!(offers(by(&run, RunKind::Builder), &run, &sentences).await, Ok(()));
    }
    hub.ends(&run, "").await;
    let state = hub.reads("builder").await;
    let answer = state["messages"].as_array().unwrap().last().unwrap();
    assert_eq!(answer["text"], "I found something in the gallery that may help.");
    assert_eq!(answer["offers"], json!([{ "entry": "gi_product_week", "sentence": "It fits." }]));
    assert_eq!(offers(by(&run, RunKind::Builder), &run, &["It fits."]).await, Err("run_ended".into()));
}

#[tokio::test]
async fn an_answer_says_which_changed_tiles_are_in_the_gallery() {
    let hub = Hub::new().await;
    let _runner = hub.runner().await;
    hub.chat.asks_offered(|_, account, tile| Ok(account == "anna" && tile != "notes"));
    let ends = |tiles: &[&str]| json!([{ "type": "end", "ok": true, "text": "Done.", "widgets": tiles, "offers": ["todo"], "updates": ["clock"] }]);
    let run = hub.run("builder", "Larger letters").await;
    assert_eq!(hub.says(&run, ends(&["todo", "notes", "a", "b", "c", "d"])).await.0, 200);
    let state = hub.reads("builder").await;
    let answer = state["messages"].as_array().unwrap().last().unwrap();
    // Not the tile whose copy for others was made anew.
    assert_eq!((&answer["prepared"], &answer["changedOffered"], &answer["merged"]), (&json!(["todo"]), &json!(["a", "b", "c"]), &json!(["clock"])));
}

#[tokio::test]
async fn a_builders_answer_says_when_its_conversation_has_grown_long() {
    let hub = Hub::new().await;
    let _runner = hub.runner().await;
    let long = async |conversation: &str, tokens: Option<u64>| {
        let run = hub.run(conversation, "Larger letters").await;
        assert_eq!(hub.says(&run, json!([{ "type": "end", "ok": true, "text": "Done.", "contextTokens": tokens }])).await.0, 200);
        hub.reads(conversation).await["messages"].as_array().unwrap().last().unwrap().get("long").cloned()
    };
    assert_eq!([long("builder", None).await, long("builder", Some(199_999)).await, long("builder", Some(200_000)).await], [None, None, Some(json!(true))]);
    assert_eq!(long("assistant", Some(200_000)).await, None);
}

#[tokio::test]
async fn a_builders_answer_names_the_looks_it_made_and_an_assistants_does_not() {
    let hub = Hub::new().await;
    let _runner = hub.runner().await;
    let last = async |conversation: &str| hub.reads(conversation).await["messages"].as_array().unwrap().last().unwrap().clone();
    let ends = |text: &str| json!([{ "type": "end", "ok": true, "text": text, "looks": ["cookbook", "harbour", "kiosk", "night"] }]);
    for (text, said) in [("Warm, with a serif.", "Warm, with a serif."), ("", "The look is ready to try.")] {
        let run = hub.run("builder", "A look like an old cookbook").await;
        assert_eq!(hub.says(&run, ends(text)).await.0, 200);
        let answer = last("builder").await;
        assert_eq!((answer["text"].as_str().unwrap(), &answer["looks"]), (said, &json!(["cookbook", "harbour", "kiosk"])));
    }
    let run = hub.run("assistant", "A look like an old cookbook").await;
    assert_eq!(hub.says(&run, ends("Ask the builder.")).await.0, 200);
    assert_eq!(last("assistant").await.get("looks"), None);
}

#[tokio::test]
async fn what_a_workspace_says_is_taken_in_its_order_also_when_it_arrives_slowly() {
    let hub = Hub::new().await;
    let _runner = hub.runner().await;
    let run = hub.run("assistant", "Hi").await;
    let ((begins, begun), (arrives, arrived)) = (oneshot::channel(), oneshot::channel::<()>());
    let slow = async move {
        // What it holds is read once it has its turn, and not before.
        begins.send(()).unwrap();
        arrived.await.unwrap();
        Ok::<_, Infallible>(json!({ "events": [{ "type": "text", "text": "One, " }] }).to_string())
    };
    let slow = Request::post(format!("/api/workspace/runs/{run}/events")).header(header::AUTHORIZATION, "Bearer bw_anna").body(Body::from_stream(once(slow)));
    let mut first = pin!(hub.call(slow.unwrap()));
    assert!(matches!(select(&mut first, begun).await, Either::Right((Ok(()), _))));
    let mut second = pin!(hub.says(&run, json!([{ "type": "text", "text": "two." }])));
    // The second is here in whole, and waits for the first.
    assert!(timeout(Duration::from_millis(100), select(&mut first, &mut second)).await.is_err());
    arrives.send(()).unwrap();
    assert_eq!((first.await.0, second.await.0), (200, 200));
    assert_eq!(hub.reads("assistant").await["run"]["text"], "One, two.");
}

#[tokio::test]
async fn a_run_that_goes_is_stopped_in_the_workspace() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    let run = hub.run("assistant", "one").await;
    next_run(&mut runner).await;
    let (status, answer) = hub.asks("POST", &format!("/api/chat/runs/{run}/cancel"), Value::Null).await;
    assert_eq!((status, &answer["stopping"], &answer["run"]["status"]), (202, &json!(true), &json!("running")));
    let stop = runner.hears().await;
    assert_eq!(stop, json!({ "id": stop["id"], "type": "run-cancel", "run": run }));
    hub.answers(&stop, true, "").await;
    assert_eq!(hub.says(&run, failed("cancelled", "The run was stopped.")).await.0, 200);
    assert_eq!(said(&hub.reads("assistant").await), [("user", "one"), ("cancelled", "The run was stopped.")]);

    // Nobody can stop it when the workspace is away, and the person wants it gone.
    let run = hub.run("assistant", "two").await;
    next_run(&mut runner).await;
    drop(runner);
    let (status, answer) = hub.asks("POST", &format!("/api/chat/runs/{run}/cancel"), Value::Null).await;
    assert_eq!((status, &answer["run"]["status"]), (200, &json!("cancelled")));
    assert_eq!(hub.reads("assistant").await["messages"][3]["textSaid"]["code"], "chat.stopped_offline");
}

#[tokio::test]
async fn a_run_that_the_workspace_does_not_take_fails() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    let last = async |hub: &Hub| {
        hub.kit.work.settled().await;
        let state = hub.reads("assistant").await;
        let (about, text) = said(&state).last().map(|(about, text)| ((*about).to_owned(), (*text).to_owned())).unwrap();
        (state["run"].is_null(), about, text)
    };
    let fails = |why: &str| (true, "failed".to_owned(), why.to_owned());
    for (says, shows) in [("Claude is not installed", "Claude is not installed"), ("", "The run didn’t start.")] {
        hub.run("assistant", "one").await;
        hub.answers(&next_run(&mut runner).await, false, says).await;
        assert_eq!(last(&hub).await, fails(shows));
    }
    // Nor may it say nothing at all, which does not matter once it said something of the run.
    let hub = Hub::with_waits(&[("trigger", 1000)]).await;
    let _runner = hub.runner().await;
    let (speaks, silent) = (hub.run("builder", "three").await, hub.run("assistant", "two").await);
    assert_eq!(hub.says(&speaks, json!([])).await.0, 200);
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    assert_eq!(last(&hub).await, fails("Your AI didn’t answer."));
    assert_eq!(hub.ended().last().unwrap().run.id, silent);
    assert_eq!(hub.reads("builder").await["run"]["id"], json!(speaks));
}

#[tokio::test]
async fn a_run_of_which_nothing_is_heard_is_given_up() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    let run = hub.run("assistant", "one").await;
    next_run(&mut runner).await;
    hub.kit.clock.move_by(299_000);
    assert_eq!(hub.says(&run, json!([{ "type": "activity", "label": "Thinking" }])).await.0, 200);
    hub.kit.clock.move_by(299_000);
    assert!(hub.kit.work.round("runs").await);
    assert_eq!(hub.reads("assistant").await["run"]["id"], json!(run));
    hub.kit.clock.move_by(2_000);
    hub.kit.work.round("runs").await;
    let stop = runner.hears().await;
    assert_eq!(stop, json!({ "id": stop["id"], "type": "run-cancel", "run": run }));
    let state = hub.reads("assistant").await;
    assert_eq!(said(&state)[1], ("failed", "Your AI didn’t respond for 5 minutes, so the run was stopped."));
    assert_eq!(hub.ended()[0].run.error.as_ref().unwrap().message_said.as_ref().unwrap().code, "chat.stale");
}

#[tokio::test]
async fn runs_go_on_while_the_hub_starts_anew() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    let (going, waiting) = (hub.run("assistant", "one").await, hub.run("assistant", "two").await);
    let token = next_run(&mut runner).await["runToken"].as_str().unwrap().to_owned();
    let hub = hub.again().await;
    assert_eq!(hub.posts(&token, &format!("/api/workspace/runs/{going}/next"), json!({ "texts": ["Thanks"] })).await.0, 200);
    let mut runner = hub.runner().await;
    assert!(runner.heard().await.is_empty(), "it is not sent twice");
    hub.ends(&going, "Fine.").await;
    assert_eq!(next_run(&mut runner).await["run"], json!(waiting));
    assert_eq!(said(&hub.reads("assistant").await), [("user", "one"), ("user", "two"), ("agent", "Fine.")]);
}

#[tokio::test]
async fn why_a_run_did_not_end_well_is_said() {
    let hub = Hub::new().await;
    let _runner = hub.runner().await;
    let mut shown = Vec::new();
    let long = "x".repeat(600);
    for end in [
        failed("rate_limit", "Usage limit reached."),
        failed("auth", "Not logged in"),
        failed("auth", "Access denied by policy settings"),
        failed("unavailable", ""),
        json!([{ "type": "end", "ok": false }]),
        failed("crash", &long),
        failed("crash", "No model named Opus."),
    ] {
        let run = hub.run("assistant", "Hi").await;
        assert_eq!(hub.says(&run, end).await.0, 200);
        let state = hub.reads("assistant").await;
        shown.push(said(&state).into_iter().rev().take_while(|(who, _)| *who != "user").map(|(about, text)| format!("{about}: {text}")).collect::<Vec<_>>());
    }
    let auth = "auth: Your sign-in to Claude has ended. Sign in again, then send your message again.";
    assert_eq!(shown[0], ["failed: Usage limit reached."]);
    assert_eq!(shown[1], [auth]);
    assert!(shown[2][0].starts_with("failed: The organisation that pays for your subscription has switched Claude off"));
    assert_eq!((&shown[3], &shown[4]), (&vec!["unavailable: Not started: your AI isn’t available.".to_owned()], &vec!["failed: The run failed.".to_owned()]));
    assert_eq!(shown[5], [format!("failed: {}", "x".repeat(500))]);
    assert!(shown[6][0] == "failed: No model named Opus." && shown[6][1].starts_with("model: Claude refused the assistant’s model “opus”"));

    // A quiet routine that fails says so where the routines are, unless its person has to sign in.
    let quiet = async |end: Value| {
        let run = hub.starts(Routine { quiet: true, ..routine() }).await.unwrap();
        hub.kit.work.settled().await;
        let before = hub.reads("assistant").await["messages"].as_array().unwrap().len();
        assert_eq!(hub.says(&run.id, end).await.0, 200);
        hub.reads("assistant").await["messages"].as_array().unwrap()[before..].iter().map(|message| message["text"].as_str().unwrap().to_owned()).collect::<Vec<_>>()
    };
    assert!(quiet(failed("crash", "It broke.")).await.is_empty());
    assert_eq!(hub.ended().last().unwrap().run.error.as_ref().unwrap().message, "It broke.");
    assert_eq!(quiet(failed("auth", "")).await, [auth.strip_prefix("auth: ").unwrap()]);
    assert!(quiet(done("**NOTHING**.")).await.is_empty());
    assert_eq!(quiet(done("Water the fern.")).await, ["Water the fern."]);
}

#[tokio::test]
async fn a_run_never_has_more_internet_than_its_person_chose() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    let start = |given: &str, note: &str| json!([{ "type": "start", "internet": { "asked": "search", "given": given, "note": note }, "noteSaid": { "code": "run.level" } }]);
    let run = hub.run("assistant", "one").await;
    next_run(&mut runner).await;
    assert_eq!(hub.says(&run, start("off", "this agent has no search.")).await.0, 200);
    let internet = json!({ "asked": "search", "given": "off", "note": "this agent has no search.", "noteSaid": { "code": "run.level" } });
    assert_eq!(hub.reads("assistant").await["run"]["internet"], internet);
    // It is said once, whatever comes after it.
    assert_eq!(hub.says(&run, start("open", "")).await.0, 200);
    hub.ends(&run, "Fine.").await;
    assert_eq!(said(&hub.reads("assistant").await)[2], ("internet", "This agent has no search. This run had no internet."));

    let run = hub.run("assistant", "two").await;
    let token = next_run(&mut runner).await["runToken"].as_str().unwrap().to_owned();
    let more = json!([start("open", "")[0], { "type": "text", "text": "I found it all" }]);
    assert_eq!(hub.says(&run, more).await.0, 200);
    let stop = runner.hears().await;
    assert_eq!(stop, json!({ "id": stop["id"], "type": "run-cancel", "run": run }));
    let state = hub.reads("assistant").await;
    assert_eq!((said(&state).len(), state["messages"][4]["textSaid"]["code"].as_str().unwrap(), &state["run"]), (5, "chat.internet.more.open", &Value::Null));
    assert_eq!(hub.posts(&token, &format!("/api/workspace/runs/{run}/next"), json!({ "texts": ["Hm"] })).await.0, 401);
}

#[tokio::test]
async fn a_chat_says_once_that_its_agent_cannot_search() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    let mut has_notice = async |conversation: &str, note: &str| {
        let run = hub.run(conversation, "What is new?").await;
        next_run(&mut runner).await;
        let start = json!([{ "type": "start", "internet": { "asked": "search", "given": "off", "note": note } }]);
        assert_eq!(hub.says(&run, start).await.0, 200);
        hub.ends(&run, "Nothing.").await;
        said(&hub.reads(conversation).await).last().unwrap().0 == "internet"
    };
    assert!(has_notice("assistant", "This agent has no search.").await);
    assert!(!has_notice("assistant", "This agent has no search.").await);
    // Another agent, or another reason.
    assert!(has_notice("assistant", "The search is broken.").await);
    assert!(has_notice("assistant", "This agent has no search.").await);
    assert_eq!(hub.asks("POST", "/api/chat/new", json!({ "conversation": "assistant" })).await.0, 200);
    assert!(has_notice("assistant", "This agent has no search.").await);
}

#[tokio::test]
async fn what_changed_while_a_run_waited_is_asked_again() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    let (first, builds) = (hub.run("assistant", "one").await, hub.run("builder", "one").await);
    for conversation in ["assistant", "builder"] {
        hub.run(conversation, "two").await;
    }
    hub.kit.change_all(|everyone| Ok(everyone.db().execute("UPDATE users SET builder_off_at = 'x' WHERE id = 'anna'", [])?)).await.unwrap();
    hub.ends(&builds, "Fine.").await;
    assert_eq!(said(&hub.reads("builder").await)[3], ("cancelled", "Cancelled before it started."));
    hub.has("anna", access(Value::Null, true, Value::Null)).await;
    hub.ends(&first, "Fine.").await;
    let state = hub.reads("assistant").await;
    let (about, text) = said(&state)[3];
    assert!(about == "unavailable" && text.starts_with("Not started. Claude is paused"), "{text}");

    // An assistant without a builder beside it does not offer one.
    hub.has("anna", access(Value::Null, false, Value::Null)).await;
    runner.heard().await;
    hub.writes("assistant", "three").await;
    let prompt = next_run(&mut runner).await["prompt"].as_str().unwrap().to_owned();
    assert!(prompt.starts_with("This person works without a builder") && prompt.ends_with("\n\nthree"));
}

#[tokio::test]
async fn an_agent_that_is_offered_no_more_does_nothing_nor_another_in_its_place() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    let first = hub.run("assistant", "one").await;
    next_run(&mut runner).await;
    let waits = hub.run("assistant", "two").await;
    let of_cursor = hub.change(move |_, own| {
        let mut run: Value = kept_run(own, &waits)?;
        run["agent"] = json!("cursor");
        keep_run(own, &run)
    });
    of_cursor.await;
    hub.has("anna", Agents(json!({ "agents": { "codex": { "installed": true, "signedIn": true } }, "at": NOW }))).await;
    hub.has("anna", Chosen(json!({ "agent": "codex", "by": "user" }))).await;
    hub.ends(&first, "Fine.").await;
    assert!(runner.heard().await.is_empty());
    assert_eq!(hub.reads("assistant").await["messages"][3]["textSaid"], json!({ "code": "chat.agent_not_offered", "values": { "agent": "Cursor" } }));
}

#[tokio::test]
async fn a_run_that_cannot_be_read_holds_up_no_other() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    let run = hub.run("assistant", "one").await;
    let token = next_run(&mut runner).await["runToken"].as_str().unwrap().to_owned();
    let of = run.clone();
    let strange = hub.change(move |_, own| {
        let mut other: Value = kept_run(own, &of)?;
        (other["id"], other["conversation"]) = (json!("run_strange"), json!("something"));
        keep_run(own, &other)
    });
    strange.await;
    // The hub starts with it.
    let hub = hub.again().await;
    let _runner = hub.runner().await;
    let next = hub.posts(&token, &format!("/api/workspace/runs/{run}/next"), json!({ "texts": ["Go on"] })).await;
    assert_eq!(next, (200, json!({ "shown": true })));
    hub.ends(&run, "Fine.").await;
    assert_eq!(said(&hub.reads("assistant").await), [("user", "one"), ("agent", "Fine.")]);
    assert_eq!(hub.log().iter().filter(|line| line.contains("runs-unread") && line.contains("count=1")).count(), 1, "{:?}", hub.log());
}

#[tokio::test]
async fn a_page_hears_everything_in_the_order_in_which_it_is_kept() {
    let hub = Hub::new().await;
    let _runner = hub.runner().await;
    let mut page = hub.page();
    let first = hub.run("assistant", "one").await;
    let broke = failed("crash", "It broke.");
    let notices = hub.change(|chat, own| chat.notice(own, Conversation::Assistant, Notice::Workspace, say!("chat.stopped")));
    tokio::join!(hub.writes("assistant", "two"), hub.says(&first, broke), hub.writes("assistant", "three"), notices, hub.writes("assistant", "four"));
    hub.kit.work.settled().await;
    let state = hub.reads("assistant").await;
    let kept: Vec<_> = state["messages"].as_array().unwrap().iter().map(|message| message["id"].clone()).collect();
    let heard: Vec<_> = page.heard().await.iter().filter_map(|event| event.get("message").map(|message| message["id"].clone())).collect();
    assert_eq!((heard, kept.len()), (kept.clone(), 6));
}

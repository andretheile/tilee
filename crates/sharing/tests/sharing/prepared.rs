//! What an assistant or a routine prepares to ask, and questions in a person's chat in Telegram.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use serde_json::{Value, json};
use tilee_kit::Time;
use tilee_sharing::{Message, Pressed};

use crate::asks::{DAY, answers, asked, asks, give, question, waits, with_rides};
use crate::hub::{Hub, page};

const NOTHING: Value = Value::Null;
const GONE: &str = "This question is no longer there.";

/// Anna's `rides`, shared with Ben, Carl and Dora. Her clock is Berlin's.
async fn shared() -> Hub {
    let hub = with_rides().await;
    for who in ["ben", "carl", "dora"] {
        give(&hub, who, "view").await;
    }
    hub.sql("UPDATE users SET timezone = 'Europe/Berlin'").await;
    hub.told();
    hub
}

/// What the run `br_anna_<run>` asks to have prepared, with something else in it.
fn wish(more: Value) -> Value {
    let mut wish = json!({ "widget": "rides", "text": "Who can drive on Thursday?", "to": ["Ben", "Carl"] });
    wish.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    wish
}

async fn prepared(hub: &Hub, run: &str, more: Value) -> Value {
    hub.does(&format!("br_anna_{run}"), "POST", &format!("/api/workspace/runs/{run}/asks"), wish(more)).await
}

async fn refused(hub: &Hub, run: &str, more: Value) -> String {
    hub.refuses(&format!("br_anna_{run}"), "POST", &format!("/api/workspace/runs/{run}/asks"), wish(more)).await
}

fn id(prepared: &Value) -> &str {
    prepared["id"].as_str().unwrap()
}

async fn all(hub: &Hub) -> Vec<Value> {
    hub.does("anna", "GET", "/api/asks", NOTHING).await["prepared"].as_array().unwrap().clone()
}

async fn send(hub: &Hub, who: &str, id: &str, people: &[&str]) -> String {
    hub.refuses(who, "POST", &format!("/api/asks/prepared/{id}/send"), json!({ "people": people })).await
}

fn names(prepared: &Value) -> Vec<&str> {
    prepared["people"].as_array().unwrap().iter().map(|one| one["name"].as_str().unwrap()).collect()
}

fn enters() -> Value {
    json!({ "list": "days", "id": "thu", "set": { "who": "$name" } })
}

// --- preparing

#[tokio::test]
async fn what_a_run_prepares_is_seen_by_its_person_alone() {
    let hub = shared().await;
    let question = prepared(&hub, "chat", json!({ "need": 2, "until": "2027-01-06T18:00", "change": enters() })).await;
    assert_eq!(
        question,
        json!({
            "id": id(&question), "ref": "rides", "title": "Rides", "text": "Who can drive on Thursday?", "answers": ["Yes", "No"], "need": 2, "until": "2027-01-06T17:00:00.000Z",
            "people": [{ "id": "ben", "name": "Ben" }, { "id": "carl", "name": "Carl" }],
            "change": { "list": "days", "id": "thu", "item": "Thursday", "values": [["who", "$name"]] },
            "run": "chat", "routine": null, "at": "2027-01-04T11:00:00.000Z", "ask": null,
        })
    );
    assert_eq!(hub.told(), ["anna: asks"]);
    assert_eq!(all(&hub).await, std::slice::from_ref(&question));
    for who in ["ben", "carl", "dora"] {
        assert_eq!(hub.does(who, "GET", "/api/asks", NOTHING).await, json!({ "asks": [], "prepared": [] }));
        assert_eq!(send(&hub, who, id(&question), &["carl"]).await, "404 not_found");
        assert_eq!(hub.refuses(who, "DELETE", &format!("/api/asks/prepared/{}", id(&question)), NOTHING).await, "404 not_found");
    }
    // What a chat prepares stands there, and only what a routine does waits with what else waits.
    assert!(waits(&hub, "anna").await.is_empty() && hub.phones().is_empty());
    let of_routine = prepared(&hub, "routine", json!({ "until": "2027-01-05" })).await;
    assert_eq!((&of_routine["routine"], &of_routine["until"]), (&json!("The week"), &json!("2027-01-05T22:59:00.000Z")));
    assert_eq!(hub.told(), ["anna: asks", "anna: notices"]);
    assert_eq!(waits(&hub, "anna").await, [format!("ask-prepared:{}", id(&of_routine))]);
    hub.later(DAY * 2);
    assert!(waits(&hub, "anna").await.is_empty(), "its time is over");
    assert_eq!(send(&hub, "anna", id(&of_routine), &["ben"]).await, "400 ask_until");
}

#[tokio::test]
async fn no_run_sends_anything() {
    let hub = shared().await;
    let question_id = id(&prepared(&hub, "chat", json!({ "to": "everyone" })).await).to_owned();
    for (method, path, body) in [
        ("POST", "/api/asks".to_owned(), question(&["ben"], json!({ "prepared": question_id }))),
        ("POST", format!("/api/asks/prepared/{question_id}/send"), json!({ "people": ["ben"] })),
        ("DELETE", format!("/api/asks/prepared/{question_id}"), NOTHING),
        ("PUT", format!("/api/asks/{question_id}/answer"), json!({ "answer": 0 })),
        ("POST", format!("/api/asks/{question_id}/again"), NOTHING),
        ("POST", format!("/api/asks/{question_id}/stop"), json!({ "from": "tile" })),
    ] {
        for who in ["br_anna_chat", "br_anna_routine", "bw_anna"] {
            assert_eq!(hub.refuses(who, method, &path, body.clone()).await, "403 token_not_allowed", "{who} {method} {path}");
        }
    }
    let prepare = async |who: &str, run: &str| hub.refuses(who, "POST", &format!("/api/workspace/runs/{run}/asks"), wish(json!({}))).await;
    assert_eq!(prepare("br_anna_chat", "other").await, "404 unknown_run");
    assert_eq!(prepare("bw_anna", "chat").await, "403 run_token_required");
    assert_eq!(prepare("br_anna_builder", "builder").await, "403 token_not_allowed");
    assert_eq!(hub.refuses("br_anna_builder", "GET", "/api/workspace/asks", NOTHING).await, "403 token_not_allowed");
    assert_eq!(hub.count("SELECT COUNT(*) FROM asks").await, 0);
}

#[tokio::test]
async fn a_run_reads_what_its_person_sees() {
    let hub = shared().await;
    let id = asked(&hub, "anna", &["ben", "carl"], json!({ "need": 0 })).await;
    answers(&hub, "ben", &id, 0).await;
    let read = hub.does("br_anna_chat", "GET", "/api/workspace/asks", NOTHING).await;
    assert_eq!(read, hub.does("anna", "GET", "/api/asks", NOTHING).await);
    assert_eq!(names(&read["asks"][0]), ["Ben", "Carl"]);
    let own = hub.does("br_anna_chat", "GET", "/api/workspace/asks/people/rides", NOTHING).await;
    assert_eq!(own, hub.does("anna", "GET", "/api/asks/anna/rides/people", NOTHING).await);
    assert_eq!(hub.does("br_anna_chat", "GET", "/api/workspace/asks/people/anna/rides", NOTHING).await, own);
    assert_eq!(hub.refuses("br_anna_chat", "GET", "/api/workspace/asks/people/ghost", NOTHING).await, "404 not_found");
    assert_eq!(hub.refuses("br_ben_chat", "GET", "/api/workspace/asks/people/anna/rides", NOTHING).await, "404 not_found", "Ben may only look");
}

#[tokio::test]
async fn people_are_meant_by_their_names_or_ids() {
    let hub = shared().await;
    hub.has_person("ben2", "ben").await;
    give(&hub, "ben2", "view").await;
    assert_eq!(refused(&hub, "chat", json!({ "to": ["Ben"] })).await, "409 ambiguous_person");
    // Somebody here with whom the tile is not shared is nobody.
    hub.has_person("erin", "Erin").await;
    let (status, answer) = hub.asks("br_anna_chat", "POST", "/api/workspace/runs/chat/asks", wish(json!({ "to": ["Erin"] }))).await;
    assert_eq!((status, &answer["error"]), (400, &json!({ "code": "unknown_person", "message": "nobody called \"Erin\" can be asked about this tile" })));
    assert_eq!(names(&prepared(&hub, "chat", json!({ "to": ["ben", "@ben2", " CARL ", "carl"] })).await), ["Ben", "ben", "Carl"]);
    // Whoever wants no more questions cannot be asked, and is left out where everybody is meant.
    let id = asked(&hub, "anna", &["dora"], json!({})).await;
    hub.does("dora", "POST", &format!("/api/asks/{id}/stop"), json!({ "from": "person" })).await;
    let (status, answer) = hub.asks("br_anna_chat", "POST", "/api/workspace/runs/chat/asks", wish(json!({ "to": ["Dora"] }))).await;
    assert_eq!((status, &answer["error"]), (409, &json!({ "code": "cannot_ask", "message": "\"Dora\" cannot be asked" })));
    assert_eq!(names(&prepared(&hub, "chat", json!({ "to": "everyone" })).await), ["Ben", "ben", "Carl"]);
}

#[tokio::test]
async fn what_could_not_be_sent_is_not_prepared() {
    let hub = shared().await;
    for (more, refusal) in [
        (json!({ "text": " " }), "400 ask_text"),
        (json!({ "text": "See evil.example" }), "400 ask_link"),
        (json!({ "answers": ["Yes"] }), "400 ask_answers"),
        (json!({ "need": 3 }), "400 ask_need"),
        (json!({ "until": "Friday" }), "400 ask_until"),
        (json!({ "until": "2027-01-03" }), "400 ask_until"),
        (json!({ "to": [] }), "400 nobody_asked"),
        (json!({ "to": "all" }), "400 invalid_ask"),
        (json!({ "change": { "list": "days", "id": "sun", "set": { "who": "$name" } } }), "409 ask_place"),
        (json!({ "change": { "list": "days" } }), "400 ask_change"),
        (json!({ "widget": "ghost" }), "404 not_found"),
        (json!({ "widget": "../rides" }), "404 not_found"),
        (json!({ "widget": "@ben/rides" }), "404 not_found"),
        (json!({ "widget": "@nobody/rides" }), "404 not_found"),
        (json!({ "surprise": true }), "400 invalid_ask"),
    ] {
        assert_eq!(refused(&hub, "chat", more.clone()).await, refusal, "{more}");
    }
    let of_ben = hub.refuses("br_ben_chat", "POST", "/api/workspace/runs/chat/asks", wish(json!({ "widget": "@anna/rides" }))).await;
    assert_eq!(of_ben, "403 may_not_ask");
    assert_eq!(hub.count("SELECT COUNT(*) FROM ask_prepared").await, 0);
    // In the language of the person whose words they become.
    hub.sql("UPDATE users SET language = 'de' WHERE id = 'anna'").await;
    let question = prepared(&hub, "chat", json!({})).await;
    assert_eq!((&question["answers"], &question["title"]), (&json!(["Ja", "Nein"]), &json!("Fahrten")));
}

#[tokio::test]
async fn prepared_questions_do_not_pile_up() {
    let hub = shared().await;
    let first = prepared(&hub, "routine", json!({})).await;
    let again = prepared(&hub, "chat", json!({})).await;
    assert_eq!(all(&hub).await.iter().map(id).collect::<Vec<_>>(), [id(&again)], "the same takes the place of the first");
    assert_eq!(send(&hub, "anna", id(&first), &["ben"]).await, "404 not_found");
    for n in [2, 3] {
        prepared(&hub, "chat", json!({ "text": format!("Question {n}?") })).await;
    }
    assert_eq!(refused(&hub, "chat", json!({ "text": "Question 4?" })).await, "429 too_many_prepared");
    let third = prepared(&hub, "chat", json!({ "text": "Question 3?" })).await;
    let of_run = hub.sharing.prepared_by("anna", "chat").await.unwrap();
    assert_eq!((of_run.len(), of_run.last().unwrap().as_str()), (3, id(&third)));
    hub.sql(
        "WITH RECURSIVE n (i) AS (SELECT 4 UNION ALL SELECT i + 1 FROM n WHERE i < 10)
         INSERT INTO ask_prepared (id, asker_id, owner_id, widget, text, answers, need, run, made_at) SELECT 'pa_' || i, 'anna', 'anna', 'rides', i, '[]', 1, 'r', '2027-01-04T11:00:00.000Z' FROM n",
    )
    .await;
    assert_eq!(refused(&hub, "routine", json!({ "text": "One more?" })).await, "429 too_many_prepared");
    // What nobody wants goes after two weeks.
    hub.later(DAY * 14);
    hub.looks().await;
    assert_eq!(hub.count("SELECT COUNT(*) FROM ask_prepared").await, 0);
}

// --- the press

#[tokio::test]
async fn a_press_sends_it_once_to_whom_it_was_shown_for() {
    let hub = shared().await;
    let question = prepared(&hub, "chat", json!({ "change": enters() })).await;
    assert_eq!(send(&hub, "anna", id(&question), &["ben", "dora"]).await, "409 cannot_ask");
    assert_eq!(send(&hub, "anna", id(&question), &[]).await, "400 nobody_asked");
    let path = format!("/api/asks/prepared/{}/send", id(&question));
    let press = || hub.does("anna", "POST", &path, json!({ "people": ["ben", "carl"] }));
    let (one, two) = tokio::join!(press(), press());
    assert_eq!((&one["id"], hub.count("SELECT COUNT(*) FROM asks").await), (&two["id"], 1));
    assert_eq!((&one["text"], &one["asked"], &one["change"]["item"]), (&question["text"], &json!(2), &json!("Thursday")));
    let sent = all(&hub).await.remove(0);
    assert_eq!((&sent["ask"], &sent["people"]), (&one["id"], &json!([])));
    assert_eq!((waits(&hub, "ben").await.len(), waits(&hub, "dora").await.len()), (1, 0));
    // Sent, it cannot be dropped as if nobody had been asked. It goes with the question.
    assert_eq!(hub.refuses("anna", "DELETE", &format!("/api/asks/prepared/{}", id(&question)), NOTHING).await, "404 not_found");
    hub.does("anna", "DELETE", &format!("/api/asks/{}", one["id"].as_str().unwrap()), NOTHING).await;
    assert!(all(&hub).await.is_empty());
}

#[tokio::test]
async fn another_question_takes_the_place_of_the_prepared_one() {
    let hub = shared().await;
    let first = prepared(&hub, "routine", json!({ "change": enters() })).await;
    let other = |more: Value| {
        let mut body = question(&["ben", "dora"], json!({ "text": "Who drives, please?", "answers": ["I do", "No"], "prepared": id(&first) }));
        body.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        body
    };
    assert_eq!(hub.refuses("anna", "POST", "/api/asks", other(json!({ "widget": "plain" }))).await, "404 not_found");
    // It carries the change that it was prepared with, whatever the page sends.
    let sent = hub.does("anna", "POST", "/api/asks", other(json!({ "change": { "list": "days", "id": "fri", "set": { "who": "x" } } }))).await;
    assert_eq!((names(&sent), &sent["change"]["item"]), (vec!["Ben", "Dora"], &json!("Thursday")));
    assert_eq!(all(&hub).await[0]["ask"], sent["id"]);
    assert_eq!(hub.refuses("anna", "POST", "/api/asks", other(json!({}))).await, "404 not_found");
    assert!(waits(&hub, "anna").await.is_empty());
}

#[tokio::test]
async fn whoever_lost_the_tile_meanwhile_is_left_out() {
    let hub = shared().await;
    let question = prepared(&hub, "chat", json!({ "to": "everyone" })).await;
    let take = async |who: &str| hub.does("anna", "DELETE", &format!("/api/shares/rides/people/{who}"), NOTHING).await;
    take("ben").await;
    assert_eq!(names(&all(&hub).await[0]), ["Carl", "Dora"]);
    assert_eq!(send(&hub, "anna", id(&question), &["ben", "carl"]).await, "409 cannot_ask");
    take("carl").await;
    take("dora").await;
    assert!(names(&all(&hub).await[0]).is_empty());
    assert_eq!(send(&hub, "anna", id(&question), &[]).await, "400 nobody_asked");
    hub.publishes("anna", [("plain", page("Plain"))]).await;
    assert_eq!((all(&hub).await.len(), hub.count("SELECT COUNT(*) FROM ask_prepared").await), (0, 0));
}

#[tokio::test]
async fn an_assistant_is_told_what_came_of_questions() {
    let hub = shared().await;
    let started = hub.kit.clock.now();
    let settle = async |text: &str, tile: &str| {
        let id = asked(&hub, "anna", &["ben"], json!({ "text": text, "widget": tile })).await;
        hub.later(DAY / 24);
        answers(&hub, "ben", &id, 0).await;
        id
    };
    hub.does("anna", "PUT", "/api/shares/plain/people/ben", json!({ "access": "view" })).await;
    let (first, second) = (settle("First?", "rides").await, settle("Second?", "plain").await);
    let closed = asked(&hub, "anna", &["ben"], json!({})).await;
    hub.does("anna", "POST", &format!("/api/asks/{closed}/close"), NOTHING).await;
    let since = async |since: Time, tiles: Option<&[String]>, most: usize| {
        let told = hub.sharing.outcomes_since("anna", since, tiles, most).await.unwrap();
        told.into_iter().map(|one| (one.id, one.tile, one.said)).collect::<Vec<_>>()
    };
    let (first, second) = ((first, "Rides".to_owned(), "Ben said yes: First?".to_owned()), (second, "Plain".to_owned(), "Ben said yes: Second?".to_owned()));
    assert_eq!(since(started, None, 9).await, [second.clone(), first.clone()], "the newest first");
    assert_eq!(since(started + DAY / 24, None, 9).await, std::slice::from_ref(&second), "and none twice");
    assert_eq!(since(started, Some(&["rides".to_owned()]), 9).await, [first]);
    assert_eq!(since(started, None, 1).await, [second]);
    assert!(hub.sharing.outcomes_since("ben", started, None, 9).await.unwrap().is_empty(), "it is news to who asked");
}

// --- in Telegram

/// What a person's chat shows of a question.
async fn message(hub: &Hub, who: &str, question: &str) -> Option<Message> {
    hub.sharing.in_telegram(who, question).await.unwrap()
}

async fn text(hub: &Hub, who: &str, question: &str) -> String {
    message(hub, who, question).await.unwrap().text
}

fn buttons(message: &Message) -> Vec<Vec<&str>> {
    message.buttons.iter().map(|row| row.iter().map(|button| button.text.as_str()).collect()).collect()
}

async fn press(hub: &Hub, who: &str, data: &str) -> Option<Pressed> {
    hub.sharing.pressed(who, data, |_| Ok(true)).await.unwrap()
}

#[tokio::test]
async fn a_question_comes_with_a_button_for_each_answer() {
    let hub = shared().await;
    let id = asked(&hub, "anna", &["ben", "carl"], json!({ "need": 0 })).await;
    let got = message(&hub, "ben", &id).await.unwrap();
    assert_eq!(got.text, "Anna asks: Who can drive on Thursday?\n\nTile “Rides” of Anna. Anna sees your answer.");
    assert_eq!(json!(got.buttons), json!([[{ "text": "Yes", "callback_data": format!("ask:{id}:0") }, { "text": "No", "callback_data": format!("ask:{id}:1") }]]));
    // Whoever was not asked, its asker included, gets nothing.
    assert_eq!((message(&hub, "dora", &id).await, message(&hub, "anna", &id).await), (None, None));

    let Pressed { said, message: now } = press(&hub, "ben", &format!("ask:{id}:1")).await.unwrap();
    let now = now.unwrap();
    assert_eq!((said.as_str(), buttons(&now)), ("Your answer: No.", vec![vec!["Yes", "✓ No"]]));
    assert!(now.text.ends_with("Your answer: No. You can change it until this is settled."));
    assert_eq!(press(&hub, "ben", &format!("ask:{id}:0")).await.unwrap().said, "Your answer: Yes.");
    answers(&hub, "carl", &id, 1).await;
    let Pressed { said, message: now } = press(&hub, "ben", &format!("ask:{id}:1")).await.unwrap();
    let now = now.unwrap();
    assert_eq!((said.as_str(), now.buttons.len()), ("This is settled.", 0));
    assert!(now.text.ends_with("Your answer: Yes. This is settled."));
    assert_eq!(asks(&hub, "anna").await[0]["counts"], json!([1, 1]));
    assert_eq!(message(&hub, "ben", &id).await, None, "nothing goes to a phone any more");
}

#[tokio::test]
async fn a_press_counts_for_whose_chat_it_is() {
    let hub = shared().await;
    let id = asked(&hub, "anna", &["ben", "carl"], json!({})).await;
    let gone = Pressed { said: GONE.to_owned(), message: Some(Message { text: GONE.to_owned(), buttons: Vec::new() }) };
    let yes = format!("ask:{id}:0");
    assert_eq!(press(&hub, "dora", &yes).await, Some(gone.clone()), "Dora has the tile and was not asked");
    assert_eq!(press(&hub, "ben", &format!("ask:{id}:9")).await, Some(Pressed { message: None, ..gone.clone() }));
    for none in [format!("ask:{id}:00"), format!("ask:{id}:-1"), format!("ask:{id}"), "ask:as_x:0".into(), format!("ask:{id}:0 "), String::new()] {
        assert_eq!(press(&hub, "ben", &none).await, None, "{none:?}");
    }
    // The chat is another's by the time the press counts.
    let holds = Arc::new(AtomicBool::new(false));
    let asks_it = Arc::clone(&holds);
    let late = hub.sharing.pressed("ben", &yes, move |_| {
        asks_it.store(true, Ordering::Relaxed);
        Ok(false)
    });
    assert_eq!((late.await.unwrap(), holds.load(Ordering::Relaxed)), (Some(gone.clone()), true));
    assert_eq!(asks(&hub, "anna").await[0]["counts"], json!([0, 0]));

    // Settled by somebody else, it says so and no more.
    answers(&hub, "carl", &id, 0).await;
    let settled = "This is settled.".to_owned();
    assert_eq!(press(&hub, "ben", &yes).await, Some(Pressed { said: settled.clone(), message: Some(Message { text: settled, buttons: Vec::new() }) }));
    let other = asked(&hub, "anna", &["ben", "carl"], json!({})).await;
    hub.does("anna", "DELETE", "/api/shares/rides/people/ben", NOTHING).await;
    assert_eq!(press(&hub, "ben", &format!("ask:{other}:0")).await, Some(gone));
}

#[tokio::test]
async fn it_says_when_it_is_one_more_time() {
    let hub = shared().await;
    let id = asked(&hub, "anna", &["ben", "carl"], json!({ "need": 0 })).await;
    hub.later(DAY + DAY / 4);
    hub.looks().await;
    assert!(text(&hub, "ben", &id).await.starts_with("Reminder. Anna asks: Who can drive on Thursday?"));
    hub.later(DAY);
    hub.does("anna", "POST", &format!("/api/asks/{id}/again"), NOTHING).await;
    assert!(text(&hub, "ben", &id).await.starts_with("Anna asks again: "));
    hub.sql("UPDATE users SET language = 'de' WHERE id = 'ben'").await;
    assert_eq!(text(&hub, "ben", &id).await, "Anna fragt noch einmal: Who can drive on Thursday?\n\nKachel „Fahrten“ von Anna. Anna sieht deine Antwort.");
}

#[tokio::test]
async fn a_prepared_question_says_all_that_it_would_send() {
    let hub = shared().await;
    let question = prepared(&hub, "chat", json!({ "until": "2027-01-06T18:00", "change": enters() })).await;
    let got = message(&hub, "anna", id(&question)).await.unwrap();
    assert_eq!(
        got.text,
        "Ready to send. Nobody has been asked yet.\n\n“Who can drive on Thursday?”\n\nTo: Ben, Carl.\nAnswers: Yes, No.\nSettled when: One says yes. Ends Wed 6 Jan, 18:00.\n\
         The first yes is entered: Thursday, who = their name.\nTile “Rides”.\n\nTo change it, open your board."
    );
    assert_eq!(buttons(&got), [["Ask 2 people", "No"]]);
    let (yes, no) = (got.buttons[0][0].data.clone(), got.buttons[0][1].data.clone());
    assert_eq!(press(&hub, "ben", &yes).await.unwrap().said, GONE, "whoever knows its id presses for nothing");
    // Pressed twice it goes once.
    for _ in 0..2 {
        let Pressed { said, message } = press(&hub, "anna", &yes).await.unwrap();
        assert_eq!((said.as_str(), message.unwrap().text.as_str()), ("", "Asked Ben, Carl: “Who can drive on Thursday?”"));
    }
    assert_eq!((asks(&hub, "ben").await.len(), message(&hub, "anna", id(&question)).await), (1, None));
    assert_eq!(press(&hub, "anna", &no).await.unwrap().message.unwrap().text, "Asked Ben, Carl: “Who can drive on Thursday?”", "it is too late for a no");

    let other = prepared(&hub, "chat", json!({ "text": "Another?" })).await;
    let button = |value: u8| format!("ask:{}:{value}", id(&other));
    assert_eq!(press(&hub, "anna", &button(0)).await.unwrap().message.unwrap().text, "Not asked: “Another?”");
    assert_eq!(press(&hub, "anna", &button(1)).await.unwrap().said, GONE);
}

#[tokio::test]
async fn one_that_cannot_go_says_why_and_stays() {
    let hub = shared().await;
    let question = prepared(&hub, "chat", json!({ "until": "2027-01-04T18:00" })).await;
    let send = format!("ask:{}:1", id(&question));
    for tile in 0..10 {
        asked(&hub, "anna", &[["ben", "carl", "dora"][tile % 3]], json!({})).await;
    }
    assert_eq!(press(&hub, "anna", &send).await, Some(Pressed { said: "It could not be sent from here. Look at it on your board.".into(), message: None }));
    hub.later(DAY / 3);
    assert_eq!(press(&hub, "anna", &send).await, Some(Pressed { said: "Its time is over. Change it on your board.".into(), message: None }));
    assert_eq!(all(&hub).await.len(), 1);
}

//! What an assistant or a routine prepares to ask, and questions in a person's chat in Telegram.

use serde_json::{Value, json};

use tilee_channels::Channel::{Device, Mail, Telegram};

use crate::asks::{DAY, answers, asked, asks, give, question, waits, with_rides};
use crate::hub::{Hub, page};
use crate::phones::labels;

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
    let week = json!({ "title": "The week", "prompt": "Ask who drives.", "schedule": { "kind": "daily", "times": ["18:00"] }, "quiet": false });
    let week = hub.does("anna", "POST", "/api/routines", week).await;
    hub.told();
    let of_routine = prepared(&hub, id(&week), json!({ "until": "2027-01-05" })).await;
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
    assert_eq!(names(&prepared(&hub, "chat", json!({ "to": ["ben", "@ben2", " CARL ", "carl"] })).await), ["ben", "Ben", "Carl"]);
    // Whoever wants no more questions cannot be asked, and is left out where everybody is meant.
    let id = asked(&hub, "anna", &["dora"], json!({})).await;
    hub.does("dora", "POST", &format!("/api/asks/{id}/stop"), json!({ "from": "person" })).await;
    let (status, answer) = hub.asks("br_anna_chat", "POST", "/api/workspace/runs/chat/asks", wish(json!({ "to": ["Dora"] }))).await;
    assert_eq!((status, &answer["error"]), (409, &json!({ "code": "cannot_ask", "message": "\"Dora\" cannot be asked" })));
    assert_eq!(names(&prepared(&hub, "chat", json!({ "to": "everyone" })).await), ["ben", "Ben", "Carl"]);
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
    assert_eq!(all(&hub).await.iter().filter(|one| id(one) == id(&third)).count(), 1);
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

// --- in Telegram

fn one_row(labels: [&str; 2]) -> Vec<Vec<String>> {
    vec![labels.map(str::to_owned).to_vec()]
}

#[tokio::test]
async fn a_question_comes_with_a_button_for_each_answer() {
    let hub = shared().await;
    let id = asked(&hub, "anna", &["ben", "carl"], json!({ "need": 0 })).await;
    assert_eq!(hub.phones(), [format!("ben is asked {id}"), format!("carl is asked {id}")]);
    let got = hub.message("ben");
    assert_eq!(got.text, "Anna asks: Who can drive on Thursday?\n\nTile “Rides” of Anna. Anna sees your answer.");
    assert_eq!(got.buttons, [[("Yes".to_owned(), format!("ask:{id}:0")), ("No".to_owned(), format!("ask:{id}:1"))]]);

    let (word, text, buttons) = hub.press("ben", &format!("ask:{id}:1")).await;
    assert_eq!((word.as_str(), buttons), ("Your answer: No.", one_row(["Yes", "✓ No"])));
    assert!(text.ends_with("Your answer: No. You can change it until this is settled."), "{text}");
    assert_eq!(hub.press("ben", &format!("ask:{id}:0")).await.0, "Your answer: Yes.");
    answers(&hub, "carl", &id, 1).await;
    let (word, text, buttons) = hub.press("ben", &format!("ask:{id}:1")).await;
    assert_eq!((word.as_str(), buttons.len()), ("This is settled.", 0));
    assert!(text.ends_with("Your answer: Yes. This is settled."), "{text}");
    assert_eq!(asks(&hub, "anna").await[0]["counts"], json!([1, 1]));
}

#[tokio::test]
async fn a_press_counts_for_whose_chat_it_is() {
    let hub = shared().await;
    let id = asked(&hub, "anna", &["ben", "carl"], json!({})).await;
    asked(&hub, "anna", &["dora"], json!({})).await;
    let (yes, gone) = (format!("ask:{id}:0"), (GONE.to_owned(), GONE.to_owned(), Vec::new()));
    assert_eq!(hub.press("dora", &yes).await, gone, "Dora has the tile and was not asked");
    let (word, text, _) = hub.press("ben", &format!("ask:{id}:9")).await;
    assert_eq!((word.as_str(), text.starts_with("Anna asks: ")), (GONE, true));
    let answered = hub.answered();
    for none in [format!("ask:{id}:00"), format!("ask:{id}:-1"), format!("ask:{id}"), "ask:as_x:0".into(), format!("ask:{id}:0 "), "x".into()] {
        hub.send_press("ben", &none);
    }
    assert_eq!(asks(&hub, "anna").await.iter().find(|ask| ask["id"] == *id).unwrap()["counts"], json!([0, 0]));

    // Settled by somebody else, it says so and no more.
    answers(&hub, "carl", &id, 0).await;
    let settled = "This is settled.".to_owned();
    assert_eq!(hub.press("ben", &yes).await, (settled.clone(), settled, Vec::new()));
    assert_eq!(hub.answered(), answered + 1, "what is no button of a question is answered nothing");
    let other = asked(&hub, "anna", &["ben", "carl"], json!({})).await;
    hub.does("anna", "DELETE", "/api/shares/rides/people/ben", NOTHING).await;
    assert_eq!(hub.press("ben", &format!("ask:{other}:0")).await, gone);
}

#[tokio::test]
async fn it_says_when_it_is_one_more_time() {
    let hub = shared().await;
    let id = asked(&hub, "anna", &["ben", "carl"], json!({ "need": 0 })).await;
    hub.later(DAY + DAY / 4);
    hub.looks().await;
    assert!(hub.message("ben").text.starts_with("Reminder. Anna asks: Who can drive on Thursday?"));
    hub.later(DAY);
    hub.does("anna", "POST", &format!("/api/asks/{id}/again"), NOTHING).await;
    assert!(hub.message("ben").text.starts_with("Anna asks again: "));
    hub.sql("UPDATE users SET language = 'de' WHERE id = 'ben'").await;
    hub.later(DAY);
    hub.does("anna", "POST", &format!("/api/asks/{id}/again"), NOTHING).await;
    assert_eq!(hub.message("ben").text, "Anna fragt noch einmal: Who can drive on Thursday?\n\nKachel „Fahrten“ von Anna. Anna sieht deine Antwort.");
    // What is settled before it goes does not go any more.
    hub.phones();
    answers(&hub, "ben", &id, 0).await;
    answers(&hub, "carl", &id, 0).await;
    hub.puts("ben", &id).await;
    assert_eq!(hub.phones(), ["anna: Tile \"Rides\": Everyone has answered: 2 said yes. “Who can drive on Thursday?”"]);
}

#[tokio::test]
async fn a_prepared_question_says_all_that_it_would_send() {
    let hub = shared().await;
    let question = prepared(&hub, "chat", json!({ "until": "2027-01-06T18:00", "change": enters() })).await;
    // It is Anna's alone.
    hub.puts("ben", id(&question)).await;
    assert!(hub.phones().is_empty());
    hub.run_ends("chat", &[Telegram]).await;
    let got = hub.message("anna");
    assert_eq!(
        got.text,
        "Ready to send. Nobody has been asked yet.\n\n“Who can drive on Thursday?”\n\nTo: Ben, Carl.\nAnswers: Yes, No.\nWhen is it decided? As soon as one person says yes. Ends Wed 6 Jan, 18:00.\n\
         The first “yes” goes into the tile: Thursday, who = their name.\nTile “Rides”.\n\nTo change it, open your board."
    );
    assert_eq!(labels(&got), one_row(["Ask 2 people", "No"]));
    let (yes, no) = (got.buttons[0][0].1.clone(), got.buttons[0][1].1.clone());
    asked(&hub, "anna", &["ben"], json!({ "text": "Another?" })).await;
    assert_eq!(hub.press("ben", &yes).await.0, GONE, "whoever knows its id presses for nothing");
    // Pressed twice it goes once.
    for _ in 0..2 {
        assert_eq!(hub.press("anna", &yes).await, (String::new(), "Asked Ben, Carl: “Who can drive on Thursday?”".into(), Vec::new()));
    }
    assert_eq!(asks(&hub, "carl").await.len(), 1);
    assert_eq!(hub.press("anna", &no).await.1, "Asked Ben, Carl: “Who can drive on Thursday?”", "it is too late for a no");

    let other = prepared(&hub, "chat", json!({ "text": "One more?" })).await;
    hub.run_ends("chat", &[Telegram]).await;
    let button = |value: u8| format!("ask:{}:{value}", id(&other));
    assert_eq!(hub.press("anna", &button(0)).await.1, "Not asked: “One more?”");
    assert_eq!(hub.press("anna", &button(1)).await.0, GONE);
}

#[tokio::test]
async fn it_goes_where_its_person_hears_of_the_run() {
    let hub = shared().await;
    let mut of_chat = Vec::new();
    for text in ["First?", "Second?", "Sent before?"] {
        of_chat.push(prepared(&hub, "chat", json!({ "text": text })).await);
    }
    let of_routine = prepared(&hub, "routine", json!({ "text": "Every week?" })).await;
    hub.does("anna", "POST", &format!("/api/asks/prepared/{}/send", id(&of_chat[2])), json!({ "people": ["ben"] })).await;
    hub.phones();
    // Of these ends she hears on her board alone, or elsewhere.
    hub.run_ends("chat", &[]).await;
    hub.run_ends("routine", &[Mail, Device]).await;
    assert!(hub.phones().is_empty());
    hub.run_ends("chat", &[Mail, Telegram]).await;
    assert_eq!(hub.phones(), [&of_chat[0], &of_chat[1]].map(|one| format!("anna is asked {}", id(one))), "in the order in which they were written");
    hub.run_ends("routine", &[Telegram]).await;
    assert_eq!(hub.phones(), [format!("anna is asked {}", id(&of_routine))]);
}

#[tokio::test]
async fn one_that_cannot_go_says_why_and_stays() {
    let hub = shared().await;
    let question = prepared(&hub, "chat", json!({ "until": "2027-01-04T18:00" })).await;
    hub.run_ends("chat", &[Telegram]).await;
    let (send, before) = (format!("ask:{}:1", id(&question)), hub.message("anna"));
    for tile in 0..10 {
        asked(&hub, "anna", &[["ben", "carl", "dora"][tile % 3]], json!({})).await;
    }
    assert_eq!(hub.press("anna", &send).await, ("It could not be sent from here. Look at it on your board.".into(), before.text.clone(), labels(&before)));
    hub.later(DAY / 3);
    assert_eq!(hub.press("anna", &send).await.0, "Its time is over. Change it on your board.");
    assert_eq!(all(&hub).await.len(), 1);
}

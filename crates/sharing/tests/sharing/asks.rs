//! Questions to the people who have a tile: who may ask whom, who learns what of it, and what a yes enters.

use std::time::Duration;

use serde_json::{Value, json};
use tilee_kit::Time;

use crate::hub::{Hub, page};

const NOTHING: Value = Value::Null;
pub const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// Anna's `rides`, which was made to know its people, and `plain`. It is noon in Berlin on Monday the 4th of January.
pub async fn with_rides() -> Hub {
    let hub = Hub::with_phones().await;
    hub.clock.set(Some(Time(tilee_rules::clock::moment("2027-01-04T11:00:00Z").unwrap())));
    publish_rides(&hub).await;
    write(&hub, rides()).await;
    hub.told();
    hub
}

async fn publish_rides(hub: &Hub) {
    let rides = json!({ "version": 1, "title": "Rides", "de": { "title": "Fahrten" }, "people": true });
    hub.publishes("anna", [("rides", rides), ("plain", page("Plain"))]).await;
}

pub async fn give(hub: &Hub, who: &str, access: &str) {
    hub.does("anna", "PUT", &format!("/api/shares/rides/people/{who}"), json!({ "access": access })).await;
}

async fn take(hub: &Hub, who: &str) {
    hub.does("anna", "DELETE", &format!("/api/shares/rides/people/{who}"), NOTHING).await;
}

fn rides() -> Value {
    json!({ "days": [{ "id": "thu", "name": "Thursday" }, { "id": "fri", "name": "Friday", "who": "Mum" }], "other": 1 })
}

async fn write(hub: &Hub, value: Value) {
    hub.does("anna", "PUT", "/api/data/rides", value).await;
}

async fn holds(hub: &Hub) -> Value {
    hub.does("anna", "GET", "/api/data/rides", NOTHING).await["data"].clone()
}

/// Has the tile name its people, and these say yes to it.
async fn knows(hub: &Hub, yes: &[&str]) {
    hub.does("anna", "PUT", "/api/shares/rides", json!({ "lists": [], "instance": false, "people": true })).await;
    for who in yes {
        named(hub, who, "yes").await;
    }
}

async fn named(hub: &Hub, who: &str, answer: &str) {
    hub.does(who, "PUT", "/api/people/anna/rides/answer", json!({ "answer": answer })).await;
}

/// A question about `rides` to these people, with something else in it.
pub fn question(people: &[&str], more: Value) -> Value {
    let mut question = json!({ "owner": "anna", "widget": "rides", "text": "Who can drive on Thursday?", "answers": ["Yes", "No"], "need": 1, "until": null, "people": people });
    question.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    question
}

pub async fn asked(hub: &Hub, who: &str, people: &[&str], more: Value) -> String {
    hub.does(who, "POST", "/api/asks", question(people, more)).await["id"].as_str().unwrap().to_owned()
}

async fn refused(hub: &Hub, who: &str, people: &[&str], more: Value) -> String {
    hub.refuses(who, "POST", "/api/asks", question(people, more)).await
}

pub async fn answers(hub: &Hub, who: &str, id: &str, answer: i64) -> String {
    hub.refuses(who, "PUT", &format!("/api/asks/{id}/answer"), json!({ "answer": answer })).await
}

async fn presses(hub: &Hub, who: &str, id: &str, what: &str) -> String {
    hub.refuses(who, "POST", &format!("/api/asks/{id}/{what}"), NOTHING).await
}

/// All questions as somebody sees them.
pub async fn asks(hub: &Hub, who: &str) -> Vec<Value> {
    hub.does(who, "GET", "/api/asks", NOTHING).await["asks"].as_array().unwrap().clone()
}

async fn seen(hub: &Hub, who: &str, id: &str) -> Value {
    asks(hub, who).await.into_iter().find(|ask| ask["id"] == id).unwrap_or_default()
}

/// Whom somebody may ask about `rides`, by name, and by `=` why not.
async fn whom(hub: &Hub, who: &str) -> Vec<String> {
    let whom = hub.does(who, "GET", "/api/asks/anna/rides/people", NOTHING).await;
    let one = |one: &Value| format!("{}{}", one["name"].as_str().unwrap(), one["not"].as_str().map(|not| format!(" = {not}")).unwrap_or_default());
    whom["people"].as_array().unwrap().iter().map(one).collect()
}

/// The keys of what waits for somebody or is new to them.
pub async fn waits(hub: &Hub, who: &str) -> Vec<String> {
    let notices = hub.does(who, "GET", "/api/notices", NOTHING).await["notices"].as_array().unwrap().clone();
    notices.iter().map(|notice| notice["key"].as_str().unwrap().to_owned()).filter(|key| key.starts_with("ask")).collect()
}

fn names(people: &Value) -> Vec<&str> {
    people.as_array().unwrap().iter().map(|one| one["name"].as_str().unwrap()).collect()
}

/// Only these fields.
fn of(value: &Value, fields: &[&str]) -> Value {
    fields.iter().map(|field| ((*field).to_owned(), value[*field].clone())).collect::<serde_json::Map<_, _>>().into()
}

fn with_change() -> Value {
    json!({ "change": { "list": "days", "id": "thu", "set": { "who": "$name" } } })
}

// --- who may ask whom

#[tokio::test]
async fn the_owner_asks_whom_the_tile_is_shared_with_by_name() {
    let hub = with_rides().await;
    assert_eq!(hub.does("anna", "GET", "/api/asks/anna/rides/people", NOTHING).await, json!({ "people": [], "knows": false }));
    let family = hub.list("Family", &["carl"]).await;
    hub.does("anna", "PUT", "/api/shares/rides", json!({ "lists": [{ "id": family }], "instance": "view" })).await;
    give(&hub, "ben", "view").await;
    // Dora has it as everybody here does, which names nobody.
    let people = json!([{ "id": "ben", "name": "Ben" }, { "id": "carl", "name": "Carl" }]);
    assert_eq!(hub.does("anna", "GET", "/api/asks/anna/rides/people", NOTHING).await["people"], people);
    for id in ["dora", "anna", "nobody"] {
        assert_eq!(refused(&hub, "anna", &["ben", id], json!({})).await, "409 cannot_ask", "{id}");
    }
    assert!(asks(&hub, "ben").await.is_empty());
    asked(&hub, "anna", &["ben", "carl"], json!({})).await;
}

#[tokio::test]
async fn whoever_may_change_it_asks_the_owner_and_whom_the_tile_names_to_them() {
    let hub = with_rides().await;
    for (who, access) in [("ben", "edit"), ("carl", "view"), ("dora", "view")] {
        give(&hub, who, access).await;
    }
    assert_eq!(hub.does("ben", "GET", "/api/asks/anna/rides/people", NOTHING).await, json!({ "people": [{ "id": "anna", "name": "Anna", "owner": true }], "knows": false }));
    // Each says yes for themselves, and nobody hears of a no.
    knows(&hub, &["carl"]).await;
    named(&hub, "dora", "no").await;
    let whom = hub.does("ben", "GET", "/api/asks/anna/rides/people", NOTHING).await;
    assert_eq!((names(&whom["people"]), &whom["knows"]), (vec!["Anna", "Carl"], &json!(true)));
    let carl = whom["people"][1]["id"].as_str().unwrap();
    assert!(carl.starts_with("pp_"), "the tile's own id, and never a handle: {carl}");
    for id in ["carl", "dora"] {
        assert_eq!(refused(&hub, "ben", &[id], json!({})).await, "409 cannot_ask", "{id}");
    }
    asked(&hub, "ben", &["anna", carl], json!({})).await;
}

#[tokio::test]
async fn nobody_else_asks() {
    let hub = with_rides().await;
    give(&hub, "ben", "view").await;
    assert_eq!(hub.refuses("ben", "GET", "/api/asks/anna/rides/people", NOTHING).await, "404 not_found");
    assert_eq!(refused(&hub, "ben", &["anna"], json!({})).await, "403 may_not_ask");
    assert_eq!(hub.refuses("dora", "GET", "/api/asks/anna/rides/people", NOTHING).await, "404 not_found");
    let none = hub.asks("dora", "POST", "/api/asks", question(&["anna"], json!({}))).await;
    for tile in ["ghost", "../rides"] {
        assert_eq!(hub.asks("dora", "POST", "/api/asks", question(&["anna"], json!({ "widget": tile }))).await, none);
    }
    assert_eq!(none.0, 404);
    for (method, path) in [("GET", "/api/asks"), ("POST", "/api/asks"), ("GET", "/api/asks/anna/rides/people"), ("PUT", "/api/asks/as_x/answer"), ("GET", "/api/me/ask-stops")] {
        for token in ["bw_anna", "br_anna_chat"] {
            assert_eq!(hub.refuses(token, method, path, NOTHING).await, "403 token_not_allowed", "{token} {path}");
        }
    }
    // Whoever may change it as everybody here may asks its owner alone, and the owner nobody.
    take(&hub, "ben").await;
    hub.does("anna", "PUT", "/api/shares/rides", json!({ "lists": [], "instance": "edit" })).await;
    assert!(whom(&hub, "anna").await.is_empty());
    assert_eq!(whom(&hub, "dora").await, ["Anna"]);
}

// --- who sees what

#[tokio::test]
async fn names_are_for_the_asker_and_the_owner_and_the_others_see_numbers() {
    let hub = with_rides().await;
    for who in ["ben", "carl", "dora"] {
        give(&hub, who, "view").await;
    }
    let id = asked(&hub, "anna", &["ben", "carl"], json!({ "need": 0 })).await;
    answers(&hub, "carl", &id, 1).await;
    let mine = seen(&hub, "anna", &id).await;
    assert_eq!(
        mine,
        json!({
            "id": id, "ref": "rides", "title": "Rides", "owner": "Anna", "asker": "Anna", "byMe": true, "byOwner": true, "text": "Who can drive on Thursday?", "answers": ["Yes", "No"],
            "need": 0, "at": "2027-01-04T11:00:00.000Z", "until": "2027-01-18T11:00:00.000Z", "timed": false, "ending": null, "endedAt": null, "asked": 2, "counts": [0, 1],
            "people": [{ "id": "ben", "name": "Ben", "answer": null }, { "id": "carl", "name": "Carl", "answer": 1 }], "gone": 0,
        })
    );
    let to_ben = asks(&hub, "ben").await;
    let numbers = json!({ "ref": "@anna/rides", "byMe": false, "asked": 2, "counts": [0, 1], "mine": { "answer": null }, "people": null, "gone": null, "named": null });
    assert_eq!(of(&to_ben[0], &["ref", "byMe", "asked", "counts", "mine", "people", "gone", "named"]), numbers);
    assert!(!json!(to_ben).to_string().contains("Carl"));
    // It does not concern Dora, though she has the tile.
    assert!(asks(&hub, "dora").await.is_empty());
    assert_eq!(answers(&hub, "dora", &id, 0).await, "404 not_found");
    for who in ["ben", "dora"] {
        assert_eq!([presses(&hub, who, &id, "again").await, presses(&hub, who, &id, "close").await], ["404 not_found"; 2]);
        assert_eq!(hub.refuses(who, "DELETE", &format!("/api/asks/{id}"), NOTHING).await, "404 not_found");
    }
}

#[tokio::test]
async fn those_who_were_asked_see_each_other_where_the_tile_names_them() {
    let hub = with_rides().await;
    for (who, access) in [("ben", "edit"), ("carl", "view"), ("dora", "view")] {
        give(&hub, who, access).await;
    }
    knows(&hub, &["carl", "dora"]).await;
    let whom = hub.does("ben", "GET", "/api/asks/anna/rides/people", NOTHING).await;
    let ids: Vec<_> = whom["people"].as_array().unwrap().iter().map(|one| one["id"].as_str().unwrap()).collect();
    let id = asked(&hub, "ben", &ids, json!({ "need": 0 })).await;
    answers(&hub, "carl", &id, 0).await;
    let to_owner = seen(&hub, "anna", &id).await;
    assert_eq!(to_owner["people"].as_array().unwrap().iter().map(|one| &one["id"]).collect::<Vec<_>>(), ["anna", "carl", "dora"]);
    assert_eq!(to_owner["mine"], json!({ "answer": null }));
    let to_asker = seen(&hub, "ben", &id).await;
    assert_eq!(names(&to_asker["people"]), ["Anna", "Carl", "Dora"]);
    assert!(!to_asker.to_string().contains("\"carl\""), "by the tile's own ids");
    assert_eq!(names(&seen(&hub, "dora", &id).await["named"]), ["Carl"]);
    // Carl does not want to be named there any more. The asker had the name from the tile, and the owner has not.
    named(&hub, "carl", "no").await;
    assert_eq!(of(&seen(&hub, "dora", &id).await, &["asked", "counts", "named"]), json!({ "asked": 2, "counts": [0, 0], "named": [] }));
    let to_asker = seen(&hub, "ben", &id).await;
    assert_eq!((names(&to_asker["people"]), &to_asker["gone"]), (vec!["Anna", "Dora"], &json!(1)));
    assert!(asks(&hub, "carl").await.is_empty());
}

#[tokio::test]
async fn a_question_waits_for_each_who_was_asked_until_they_answer() {
    let hub = with_rides().await;
    give(&hub, "ben", "view").await;
    let id = asked(&hub, "anna", &["ben"], json!({ "need": 0 })).await;
    assert_eq!(waits(&hub, "ben").await, [format!("ask:{id}:1")]);
    assert!(waits(&hub, "anna").await.is_empty());
    hub.sql("UPDATE users SET language = 'de' WHERE id = 'ben'").await;
    assert_eq!(seen(&hub, "ben", &id).await["title"], "Fahrten");
    answers(&hub, "ben", &id, 1).await;
    assert!(waits(&hub, "ben").await.is_empty());
    assert_eq!(waits(&hub, "anna").await, [format!("ask-ended:{id}")]);
}

// --- answers, and the end

#[tokio::test]
async fn an_answer_is_changed_until_the_question_is_settled() {
    let hub = with_rides().await;
    for who in ["ben", "carl"] {
        give(&hub, who, "view").await;
    }
    let id = asked(&hub, "anna", &["ben", "carl"], json!({ "answers": ["I can", "Not me", "Maybe"] })).await;
    let press = async |answer: i64| {
        let (status, ask) = hub.asks("ben", "PUT", &format!("/api/asks/{id}/answer"), json!({ "answer": answer })).await;
        (status, of(&ask, &["ending", "counts", "mine"]))
    };
    assert_eq!(press(1).await, (200, json!({ "ending": null, "counts": [0, 1, 0], "mine": { "answer": 1 } })));
    assert_eq!(press(2).await, (200, json!({ "ending": null, "counts": [0, 0, 1], "mine": { "answer": 2 } })));
    for wrong in [3, -1] {
        assert_eq!(answers(&hub, "ben", &id, wrong).await, "400 ask_answers");
    }
    assert_eq!(hub.refuses("ben", "PUT", &format!("/api/asks/{id}/answer"), json!({ "answer": "0" })).await, "400 invalid_ask");
    assert_eq!(press(0).await, (200, json!({ "ending": "settled", "counts": [1, 0, 0], "mine": { "answer": 0 } })));
    // It goes for whoever had not answered.
    for who in ["ben", "carl"] {
        assert_eq!(answers(&hub, who, &id, 1).await, "409 ask_ended");
    }
    assert_eq!((asks(&hub, "ben").await.len(), asks(&hub, "carl").await.len(), waits(&hub, "carl").await.len()), (1, 0, 0));
}

#[tokio::test]
async fn of_two_who_say_yes_at_once_one_is_first() {
    let hub = with_rides().await;
    for who in ["ben", "carl"] {
        give(&hub, who, "view").await;
    }
    let id = asked(&hub, "anna", &["ben", "carl"], with_change()).await;
    hub.phones();
    let (ben, carl) = tokio::join!(answers(&hub, "ben", &id, 0), answers(&hub, "carl", &id, 0));
    let winner = if ben == "200 done" { "Ben" } else { "Carl" };
    let mut both = [ben, carl];
    both.sort();
    assert_eq!(both, ["200 done", "409 ask_ended"]);
    assert_eq!(hub.phones(), [format!("anna: Tile \"Rides\": {winner} said yes: Who can drive on Thursday? Entered in the tile.")]);
    assert_eq!((&holds(&hub).await["days"][0]["who"], &seen(&hub, "anna", &id).await["counts"]), (&json!(winner), &json!([1, 0])));
}

#[tokio::test]
async fn it_is_settled_after_so_many_yes_or_once_everybody_has_answered() {
    let hub = with_rides().await;
    for who in ["ben", "carl", "dora"] {
        give(&hub, who, "view").await;
    }
    let ending = async |id: &str| seen(&hub, "anna", id).await["ending"].clone();
    let two = asked(&hub, "anna", &["ben", "carl", "dora"], json!({ "need": 2 })).await;
    let all = asked(&hub, "anna", &["ben", "carl"], json!({ "need": 0 })).await;
    let short = asked(&hub, "anna", &["ben", "carl"], json!({})).await;
    hub.phones();
    for (id, who, answer, then) in [
        (&two, "ben", 0, NOTHING),
        (&two, "carl", 0, json!("settled")),
        (&all, "ben", 0, NOTHING),
        (&all, "carl", 1, json!("settled")),
        (&short, "ben", 1, NOTHING),
        (&short, "carl", 1, json!("short")),
    ] {
        answers(&hub, who, id, answer).await;
        assert_eq!(ending(id).await, then);
    }
    // Its asker is told once of each.
    let told = ["Enough: 2 said yes, 1 hasn’t answered. “…”", "Everyone has answered: 1 said yes, 1 said no. “…”", "Nobody yet: 2 said no. “…”"];
    assert_eq!(hub.phones(), told.map(|said| format!("anna: Tile \"Rides\": {}", said.replace('…', "Who can drive on Thursday?"))));
    assert_eq!(refused(&hub, "anna", &["ben"], json!({ "need": 2 })).await, "400 ask_need");
}

#[tokio::test]
async fn it_ends_with_its_time() {
    let hub = with_rides().await;
    for who in ["ben", "carl"] {
        give(&hub, who, "view").await;
    }
    let timed = asked(&hub, "anna", &["ben", "carl"], json!({ "until": "2027-01-06T12:00:00+01:00" })).await;
    let untimed = asked(&hub, "anna", &["ben"], json!({})).await;
    answers(&hub, "ben", &timed, 1).await;
    hub.phones();
    hub.later(DAY * 2);
    // An answer that comes after its time does not count, also before the round.
    assert_eq!(answers(&hub, "carl", &timed, 0).await, "409 ask_ended");
    assert_eq!(hub.phones(), ["anna: Tile \"Rides\": Nobody yet: 1 said no, 1 hasn’t answered. “Who can drive on Thursday?”"]);
    hub.looks().await;
    assert_eq!(hub.phones().iter().filter(|line| line.starts_with("anna")).count(), 0, "it is told once");

    hub.later(DAY * 12 - Duration::from_secs(1));
    hub.looks().await;
    assert_eq!(seen(&hub, "anna", &untimed).await["ending"], NOTHING, "it has fourteen days");
    hub.later(Duration::from_secs(1));
    // Whoever looks before the round finds it over.
    assert_eq!(seen(&hub, "anna", &untimed).await["ending"], "time");
    assert_eq!(hub.phones().len(), 1);

    // It is kept for thirty days with its answers.
    hub.later(DAY * 30 - Duration::from_secs(1));
    hub.looks().await;
    assert_eq!(asks(&hub, "anna").await.len(), 1);
    hub.later(Duration::from_secs(1));
    hub.looks().await;
    assert_eq!(hub.count("SELECT (SELECT COUNT(*) FROM asks) + (SELECT COUNT(*) FROM ask_people) + (SELECT COUNT(*) FROM ask_sent)").await, 0);
}

#[tokio::test]
async fn closed_or_deleted_it_is_told_to_nobody() {
    let hub = with_rides().await;
    give(&hub, "ben", "edit").await;
    let (closed, deleted) = (asked(&hub, "ben", &["anna"], json!({})).await, asked(&hub, "ben", &["anna"], json!({})).await);
    hub.phones();
    // The tile's owner may too.
    assert_eq!(hub.does("anna", "POST", &format!("/api/asks/{closed}/close"), NOTHING).await["ending"], "closed");
    assert_eq!(presses(&hub, "ben", &closed, "again").await, "409 ask_ended");
    hub.does("ben", "DELETE", &format!("/api/asks/{deleted}"), NOTHING).await;
    assert_eq!(asks(&hub, "ben").await.iter().map(|ask| &ask["id"]).collect::<Vec<_>>(), [&closed]);
    assert!(hub.phones().is_empty());
}

#[tokio::test]
async fn those_whom_it_concerns_hear_of_it_and_nobody_else() {
    let hub = with_rides().await;
    for who in ["ben", "carl", "dora"] {
        give(&hub, who, "view").await;
    }
    hub.told();
    let id = asked(&hub, "anna", &["ben", "carl"], json!({ "need": 2 })).await;
    assert_eq!(hub.told(), ["anna: asks", "ben: asks", "ben: notices", "carl: asks", "carl: notices"]);
    assert_eq!(hub.phones(), [format!("ben is asked {id}"), format!("carl is asked {id}")]);
    answers(&hub, "ben", &id, 1).await;
    assert_eq!(hub.told(), ["anna: asks", "ben: asks", "ben: notices", "carl: asks"], "Carl's numbers are others, and not what waits for Carl");
    answers(&hub, "ben", &id, 1).await;
    assert!(hub.told().is_empty(), "the same once more is no news");
}

// --- what a yes enters

#[tokio::test]
async fn the_first_yes_is_entered_as_the_askers_own_change() {
    let hub = with_rides().await;
    for who in ["ben", "carl"] {
        give(&hub, who, "view").await;
    }
    let id = asked(&hub, "anna", &["ben", "carl"], with_change()).await;
    let change = json!({ "list": "days", "id": "thu", "item": "Thursday", "values": [["who", "$name"]] });
    assert_eq!(seen(&hub, "carl", &id).await["change"], change, "it is said before the press");
    answers(&hub, "carl", &id, 0).await;
    assert_eq!(seen(&hub, "anna", &id).await["entered"], "made");
    let held = hub.does("anna", "GET", "/api/data/rides", NOTHING).await;
    assert_eq!(held["data"], json!({ "days": [{ "id": "thu", "name": "Thursday", "who": "Carl" }, { "id": "fri", "name": "Friday", "who": "Mum" }], "other": 1 }));
    assert_eq!(held["by"], json!({ "id": "anna", "name": "Anna" }));
}

#[tokio::test]
async fn nothing_is_entered_where_the_place_is_another_by_then() {
    for (meanwhile, entered, said) in [
        (json!({ "days": [{ "id": "thu", "name": "Thursday", "who": "Ben" }] }), "changed", "Not in the tile: somebody changed the place for it meanwhile."),
        (json!({ "days": [] }), "gone", "Not in the tile: the place for it is gone."),
        (json!({ "days": [{ "id": "thu", "name": "Thursday" }], "other": 2 }), "made", "Entered in the tile."),
    ] {
        let hub = with_rides().await;
        give(&hub, "ben", "view").await;
        let id = asked(&hub, "anna", &["ben"], with_change()).await;
        hub.phones();
        write(&hub, meanwhile.clone()).await;
        answers(&hub, "ben", &id, 0).await;
        assert_eq!(seen(&hub, "anna", &id).await["entered"], entered);
        assert_eq!(hub.phones(), [format!("anna: Tile \"Rides\": Ben said yes: Who can drive on Thursday? {said}")]);
        assert_eq!(holds(&hub).await == meanwhile, entered != "made");
    }
}

#[tokio::test]
async fn it_is_entered_with_the_right_that_the_asker_has_then() {
    let hub = with_rides().await;
    give(&hub, "ben", "edit").await;
    let id = asked(&hub, "ben", &["anna"], with_change()).await;
    hub.phones();
    give(&hub, "ben", "view").await;
    answers(&hub, "anna", &id, 0).await;
    assert_eq!(seen(&hub, "ben", &id).await["entered"], "no_right");
    assert_eq!(holds(&hub).await, rides());
    let said = "ben: Tile \"Rides\" of Anna: Anna said yes: Who can drive on Thursday? Not in the tile: you may no longer change the tile.";
    assert_eq!(hub.phones(), [said]);
    assert_eq!(refused(&hub, "ben", &["anna"], json!({})).await, "403 may_not_ask");
}

#[tokio::test]
async fn only_one_small_change_of_the_tile_can_be_entered() {
    let hub = with_rides().await;
    give(&hub, "ben", "view").await;
    let to = |change: Value| json!({ "change": change });
    for wrong in [
        json!({ "list": "days" }),
        json!({ "list": "__proto__", "id": "thu", "set": { "who": "x" } }),
        json!({ "list": "days", "id": "thu", "set": { "who": "$somebody" } }),
        json!({ "list": "days", "id": "thu", "set": { "who": "x" }, "run": "rm" }),
        // The tile does not know its people.
        json!({ "list": "days", "id": "thu", "set": { "who": "$person" } }),
        json!("text"),
    ] {
        assert_eq!(refused(&hub, "anna", &["ben"], to(wrong.clone())).await, "400 ask_change", "{wrong}");
    }
    for elsewhere in [json!({ "list": "days", "id": "sun", "set": { "who": "x" } }), json!({ "list": "days", "id": "fri", "set": { "who": "Mum" } })] {
        assert_eq!(refused(&hub, "anna", &["ben"], to(elsewhere.clone())).await, "409 ask_place", "{elsewhere}");
    }
}

#[tokio::test]
async fn a_tile_never_holds_a_name_that_it_was_not_given() {
    let hub = with_rides().await;
    give(&hub, "ben", "view").await;
    knows(&hub, &[]).await;
    let unnamed = asked(&hub, "anna", &["ben"], with_change()).await;
    answers(&hub, "ben", &unnamed, 0).await;
    assert_eq!(seen(&hub, "anna", &unnamed).await["entered"], "unnamed");
    assert_eq!(holds(&hub).await, rides());
    named(&hub, "ben", "yes").await;
    let id = asked(&hub, "anna", &["ben"], json!({ "change": { "list": "days", "id": "thu", "set": { "who": "$person", "on": "$today" } } })).await;
    answers(&hub, "ben", &id, 0).await;
    let me = hub.does("ben", "GET", "/api/people/anna/rides", NOTHING).await["me"].clone();
    assert_eq!(holds(&hub).await["days"][0], json!({ "id": "thu", "name": "Thursday", "who": me, "on": "2027-01-04" }));
}

#[tokio::test]
async fn what_a_hub_that_ended_left_is_entered_by_the_next_one() {
    let hub = with_rides().await;
    give(&hub, "ben", "view").await;
    let id = asked(&hub, "anna", &["ben"], with_change()).await;
    hub.phones();
    hub.sql(
        "UPDATE ask_people SET answer = 0, answered_at = '2027-01-04T11:00:00.000Z';
         UPDATE asks SET ending = 'settled', ended_at = '2027-01-04T11:00:00.000Z'",
    )
    .await;
    for _ in 0..2 {
        hub.looks().await;
    }
    assert_eq!(seen(&hub, "anna", &id).await["entered"], "made");
    assert_eq!(hub.phones().len(), 1);
}

// --- a right that ends

#[tokio::test]
async fn whoever_loses_the_tile_is_taken_off_with_their_answer() {
    let hub = with_rides().await;
    let family = hub.list("Family", &["ben", "carl"]).await;
    hub.does("anna", "PUT", "/api/shares/rides", json!({ "lists": [{ "id": family }], "instance": false })).await;
    give(&hub, "dora", "view").await;
    let id = asked(&hub, "anna", &["ben", "carl"], json!({ "need": 0 })).await;
    hub.phones();
    answers(&hub, "ben", &id, 0).await;
    hub.does("anna", "DELETE", &format!("/api/lists/{family}/members/ben"), NOTHING).await;
    assert!(asks(&hub, "ben").await.is_empty());
    assert_eq!(answers(&hub, "ben", &id, 1).await, "404 not_found");
    let left = json!({ "asked": 1, "counts": [0, 0], "people": [{ "id": "carl", "name": "Carl", "answer": null }], "gone": 1, "ending": null });
    assert_eq!(of(&seen(&hub, "anna", &id).await, &["asked", "counts", "people", "gone", "ending"]), left);
    // With the last of them there is nobody to wait for.
    hub.does("anna", "DELETE", &format!("/api/lists/{family}/members/carl"), NOTHING).await;
    assert_eq!(of(&seen(&hub, "anna", &id).await, &["asked", "gone", "ending"]), json!({ "asked": 0, "gone": 2, "ending": "short" }));
    assert_eq!(hub.phones(), ["anna: Tile \"Rides\": Time is up: 2 can’t be asked. “Who can drive on Thursday?”"]);
}

#[tokio::test]
async fn a_question_goes_with_its_tile_its_last_share_and_its_askers_right() {
    let hub = with_rides().await;
    let left = "SELECT COUNT(*) FROM asks";
    give(&hub, "ben", "edit").await;
    give(&hub, "carl", "view").await;
    asked(&hub, "ben", &["anna"], json!({})).await;
    take(&hub, "ben").await;
    assert_eq!((hub.count(left).await, waits(&hub, "anna").await.len()), (0, 0));
    asked(&hub, "anna", &["carl"], json!({})).await;
    take(&hub, "carl").await;
    assert_eq!(hub.count(left).await, 0);
    give(&hub, "carl", "view").await;
    let id = asked(&hub, "anna", &["carl"], json!({})).await;
    hub.phones();
    hub.publishes("anna", [("plain", page("Plain"))]).await;
    assert_eq!(hub.count(left).await, 0);
    assert_eq!(answers(&hub, "carl", &id, 0).await, "404 not_found");
    assert!(hub.phones().is_empty());
}

#[tokio::test]
async fn a_suspended_owner_asks_nobody_for_that_time() {
    let hub = with_rides().await;
    give(&hub, "ben", "view").await;
    let id = asked(&hub, "anna", &["ben"], json!({})).await;
    hub.suspends("anna", true).await;
    assert!(asks(&hub, "ben").await.is_empty());
    assert_eq!(answers(&hub, "ben", &id, 0).await, "404 not_found");
    hub.suspends("anna", false).await;
    assert_eq!(answers(&hub, "ben", &id, 0).await, "200 done");
}

// --- no more questions

#[tokio::test]
async fn a_person_wants_no_more_questions_from_a_tile() {
    let hub = with_rides().await;
    for who in ["ben", "carl"] {
        give(&hub, who, "view").await;
        hub.does("anna", "PUT", &format!("/api/shares/plain/people/{who}"), json!({ "access": "view" })).await;
    }
    let id = asked(&hub, "anna", &["ben", "carl"], json!({ "need": 0 })).await;
    let stop = format!("/api/asks/{id}/stop");
    assert_eq!(hub.refuses("dora", "POST", &stop, json!({ "from": "tile" })).await, "404 not_found");
    assert_eq!(hub.refuses("ben", "POST", &stop, json!({ "from": "all" })).await, "400 invalid_ask");
    hub.does("ben", "POST", &stop, json!({ "from": "tile" })).await;
    assert!(asks(&hub, "ben").await.is_empty());
    assert_eq!(of(&seen(&hub, "anna", &id).await, &["asked", "gone"]), json!({ "asked": 1, "gone": 1 }));
    // Whoever asks learns no more than of anybody whom they cannot ask.
    assert_eq!(whom(&hub, "anna").await, ["Ben = no", "Carl"]);
    let to = |who| question(&[who], json!({}));
    assert_eq!(hub.asks("anna", "POST", "/api/asks", to("ben")).await, hub.asks("anna", "POST", "/api/asks", to("dora")).await);
    asked(&hub, "anna", &["ben"], json!({ "widget": "plain" })).await;

    let stops = hub.does("ben", "GET", "/api/me/ask-stops", NOTHING).await;
    let one = &stops["stops"][0];
    assert_eq!(of(one, &["tile", "person", "at"]), json!({ "tile": { "title": "Rides", "owner": "Anna" }, "person": null, "at": "2027-01-04T11:00:00.000Z" }));
    let unstop = format!("/api/me/ask-stops/{}", one["id"].as_str().unwrap());
    assert_eq!(hub.refuses("carl", "DELETE", &unstop, NOTHING).await, "404 not_found");
    assert_eq!(hub.does("ben", "DELETE", &unstop, NOTHING).await, json!({ "stops": [] }));
    asked(&hub, "anna", &["ben"], json!({})).await;
}

#[tokio::test]
async fn a_person_wants_no_more_questions_from_somebody() {
    let hub = with_rides().await;
    for who in ["ben", "carl"] {
        give(&hub, who, "edit").await;
        hub.does("anna", "PUT", &format!("/api/shares/plain/people/{who}"), json!({ "access": "edit" })).await;
    }
    let id = asked(&hub, "ben", &["anna"], json!({})).await;
    hub.does("anna", "POST", &format!("/api/asks/{id}/stop"), json!({ "from": "person" })).await;
    assert_eq!(seen(&hub, "ben", &id).await["ending"], "short");
    for tile in ["rides", "plain"] {
        assert_eq!(refused(&hub, "ben", &["anna"], json!({ "widget": tile })).await, "409 cannot_ask");
    }
    asked(&hub, "carl", &["anna"], json!({})).await;
    let stops = hub.does("anna", "GET", "/api/me/ask-stops", NOTHING).await;
    assert_eq!(of(&stops["stops"][0], &["tile", "person"]), json!({ "tile": null, "person": "Ben" }));
}

#[tokio::test]
async fn a_later_tile_of_the_name_does_not_inherit_that() {
    let hub = with_rides().await;
    give(&hub, "ben", "view").await;
    let id = asked(&hub, "anna", &["ben"], json!({})).await;
    hub.does("ben", "POST", &format!("/api/asks/{id}/stop"), json!({ "from": "tile" })).await;
    hub.publishes("anna", [("plain", page("Plain"))]).await;
    publish_rides(&hub).await;
    give(&hub, "ben", "view").await;
    assert_eq!(whom(&hub, "anna").await, ["Ben"]);
}

// --- limits

#[tokio::test]
async fn a_question_is_one_short_line_without_an_address() {
    let hub = with_rides().await;
    give(&hub, "ben", "view").await;
    for (more, refusal) in [
        (json!({ "text": "ä".repeat(161) }), "400 ask_text"),
        (json!({ "text": " \u{202e}\n " }), "400 ask_text"),
        (json!({ "text": "x".repeat(2001) }), "400 invalid_ask"),
        (json!({ "answers": ["a"] }), "400 ask_answers"),
        (json!({ "answers": ["a", "b", "c", "d", "e", "f"] }), "400 ask_answers"),
        (json!({ "answers": ["a", "A"] }), "400 ask_answers"),
        (json!({ "answers": ["a", ""] }), "400 ask_answers"),
        (json!({ "answers": ["a", "b".repeat(41)] }), "400 ask_answers"),
        (json!({ "answers": ["Yes", "www.evil.example"] }), "400 ask_link"),
        (json!({ "text": "Look at evil.example" }), "400 ask_link"),
        (json!({ "text": "See https://x" }), "400 ask_link"),
        (json!({ "text": "Ask @someone" }), "400 ask_link"),
        (json!({ "text": "Mail a@b.example" }), "400 ask_link"),
        (json!({ "text": "Try /start" }), "400 ask_link"),
        (json!({ "until": "2027-01-04T10:59:59Z" }), "400 ask_until"),
        (json!({ "until": "2027-04-05T11:00:01Z" }), "400 ask_until"),
        (json!({ "until": "tomorrow" }), "400 ask_until"),
        (json!({ "need": 1.5 }), "400 ask_need"),
        (json!({ "people": [] }), "400 nobody_asked"),
        (json!({ "more": 1 }), "400 invalid_ask"),
    ] {
        assert_eq!(refused(&hub, "anna", &["ben"], more.clone()).await, refusal, "{more}");
    }
    let mut without_until = question(&["ben"], json!({}));
    without_until.as_object_mut().unwrap().remove("until");
    assert_eq!(hub.refuses("anna", "POST", "/api/asks", without_until).await, "400 invalid_ask", "it is to be said that there is no time");
    let longest = json!({ "text": "ä".repeat(160), "answers": ["a", "b", "c", "d", "e"], "until": "2027-04-04T11:00:00Z" });
    asked(&hub, "anna", &["ben"], longest).await;
    let id = asked(&hub, "anna", &["ben"], json!({ "text": "  Who\n can\u{200b}   drive? " })).await;
    assert_eq!(seen(&hub, "ben", &id).await["text"], "Who can drive?");
}

#[tokio::test]
async fn nobody_is_asked_without_end() {
    let hub = with_rides().await;
    for who in ["ben", "carl", "dora"] {
        give(&hub, who, "view").await;
    }
    let mut ids = Vec::new();
    for i in 0..10 {
        ids.push(asked(&hub, "anna", &[["ben", "carl"][i % 2]], json!({})).await);
    }
    assert_eq!(refused(&hub, "anna", &["ben"], json!({})).await, "409 too_many_open");
    for id in &ids {
        hub.does("anna", "DELETE", &format!("/api/asks/{id}"), NOTHING).await;
    }
    // That gives nothing back: with five more Ben was asked ten times today.
    for _ in 0..4 {
        asked(&hub, "anna", &["ben"], json!({})).await;
    }
    let last = asked(&hub, "anna", &["ben", "dora"], json!({})).await;
    assert_eq!(whom(&hub, "anna").await, ["Ben = today", "Carl", "Dora"]);
    assert_eq!(refused(&hub, "anna", &["ben"], json!({})).await, "429 asked_enough");
    // Once more goes to those only who can be asked, and counts.
    hub.later(Duration::from_secs(60));
    hub.does("anna", "POST", &format!("/api/asks/{last}/again"), NOTHING).await;
    assert_eq!(presses(&hub, "anna", &last, "again").await, "429 asked_again");
    assert!(waits(&hub, "ben").await.contains(&format!("ask:{last}:1")) && waits(&hub, "dora").await.contains(&format!("ask:{last}:2")));
    for _ in 0..4 {
        asked(&hub, "anna", &["carl"], json!({})).await;
    }
    assert_eq!(refused(&hub, "anna", &["carl"], json!({})).await, "429 too_many_asks");
    hub.later(DAY);
    asked(&hub, "anna", &["ben", "carl"], json!({})).await;
}

#[tokio::test]
async fn sixty_presses_a_minute_are_enough() {
    let hub = with_rides().await;
    give(&hub, "ben", "view").await;
    let id = asked(&hub, "anna", &["ben"], json!({ "need": 0, "answers": ["a", "b"] })).await;
    for _ in 0..60 {
        assert_eq!(answers(&hub, "ben", "as_none", 0).await, "404 not_found");
    }
    assert_eq!(answers(&hub, "ben", &id, 0).await, "429 too_many_requests");
    hub.later(Duration::from_secs(60));
    assert_eq!(answers(&hub, "ben", &id, 0).await, "200 done");
}

// --- the reminder

async fn lives_in(hub: &Hub, who: &str, zone: &str) {
    hub.sql(&format!("UPDATE users SET timezone = '{zone}' WHERE id = '{who}'")).await;
}

/// The hub looks at this moment who is due, and says whom it had reminded.
async fn reminded_at(hub: &Hub, moment: &str) -> Vec<String> {
    hub.clock.set(Some(Time(tilee_rules::clock::moment(moment).unwrap())));
    hub.phones();
    hub.looks().await;
    hub.phones().iter().filter_map(|line| line.split_once(" is asked")).map(|(who, _)| who.to_owned()).collect()
}

#[tokio::test]
async fn whoever_has_not_answered_is_reminded_once_the_next_evening() {
    let hub = with_rides().await;
    for (who, zone) in [("ben", "Europe/Berlin"), ("carl", "America/New_York"), ("dora", "Europe/Berlin")] {
        give(&hub, who, "view").await;
        lives_in(&hub, who, zone).await;
    }
    let id = asked(&hub, "anna", &["ben", "carl", "dora"], json!({ "need": 0 })).await;
    answers(&hub, "dora", &id, 1).await;
    assert!(reminded_at(&hub, "2027-01-05T16:59:00Z").await.is_empty());
    hub.told();
    assert_eq!(reminded_at(&hub, "2027-01-05T17:00:30Z").await, ["ben"]);
    assert_eq!(hub.told(), ["ben: notices"]);
    // It is another thing that waits, which is what tells a device.
    assert_eq!((waits(&hub, "ben").await, waits(&hub, "carl").await), (vec![format!("ask:{id}:1r")], vec![format!("ask:{id}:1")]));
    assert_eq!(reminded_at(&hub, "2027-01-05T23:00:30Z").await, ["carl"]);
    for day in 6..18 {
        assert!(reminded_at(&hub, &format!("2027-01-{day:02}T17:01:00Z")).await.is_empty());
    }
}

#[tokio::test]
async fn nobody_is_reminded_at_night_or_once_it_is_over() {
    let hub = with_rides().await;
    for who in ["ben", "carl"] {
        give(&hub, who, "view").await;
        lives_in(&hub, who, "Europe/Berlin").await;
    }
    asked(&hub, "anna", &["ben", "carl"], json!({ "need": 0, "until": "2027-01-05T11:00:00Z" })).await;
    // Halfway is midnight in Berlin. At eight there Ben is in New York, where eight is after its end.
    assert!(reminded_at(&hub, "2027-01-05T00:30:00Z").await.is_empty());
    lives_in(&hub, "ben", "America/New_York").await;
    assert_eq!(reminded_at(&hub, "2027-01-05T07:00:30Z").await, ["carl"]);
    assert_eq!(hub.count("SELECT COUNT(*) FROM ask_people WHERE remind_at IS NOT NULL").await, 0);
}

#[tokio::test]
async fn asking_again_takes_the_place_of_the_reminder() {
    let hub = with_rides().await;
    for who in ["ben", "carl"] {
        give(&hub, who, "view").await;
    }
    let id = asked(&hub, "anna", &["ben", "carl"], json!({ "need": 0 })).await;
    answers(&hub, "carl", &id, 0).await;
    let again = format!("/api/asks/{id}/again");
    assert_eq!(hub.does("anna", "POST", &again, NOTHING).await["againFrom"], "2027-01-05T11:00:00.000Z");
    assert!(asks(&hub, "ben").await[0].get("againFrom").is_none(), "whoever is asked does not learn of it");
    assert_eq!(waits(&hub, "carl").await.len(), 0);
    assert!(reminded_at(&hub, "2027-01-05T18:00:30Z").await.is_empty());
    assert_eq!(waits(&hub, "ben").await, [format!("ask:{id}:2")]);
    assert!(asks(&hub, "anna").await[0].get("againFrom").is_none());
    hub.does("anna", "POST", &again, NOTHING).await;
    assert_eq!(waits(&hub, "ben").await, [format!("ask:{id}:3")]);
}

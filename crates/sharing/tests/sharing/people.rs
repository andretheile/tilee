//! Tiles that know their people.

use axum::body::to_bytes;
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tilee_kit::secrets::hash;

use crate::hub::{Hub, page, poll};

const NOTHING: Value = Value::Null;

/// Anna's `poll` knows its people: Ben, who said yes, and Carl, who was not asked yet.
async fn with_poll() -> Hub {
    let hub = Hub::new().await;
    for who in ["ben", "carl"] {
        hub.does("anna", "PUT", &format!("/api/shares/poll/people/{who}"), json!({ "access": "edit" })).await;
    }
    hub.does("anna", "PUT", "/api/shares/poll", switch(true)).await;
    says(&hub, "ben", "yes").await;
    hub.told();
    hub
}

fn switch(on: bool) -> Value {
    json!({ "lists": [], "instance": false, "people": on })
}

async fn says(hub: &Hub, who: &str, answer: &str) {
    assert_eq!(hub.does(who, "PUT", "/api/people/anna/poll/answer", json!({ "answer": answer })).await, json!({ "answer": answer }));
}

async fn given(hub: &Hub, who: &str) -> Value {
    hub.does(who, "GET", "/api/people/anna/poll", NOTHING).await
}

/// The names that the tile is given.
fn names(given: &Value) -> Vec<&str> {
    given["people"].as_array().unwrap().iter().map(|person| person["name"].as_str().unwrap()).collect()
}

async fn log(hub: &Hub) -> Vec<String> {
    let log = hub.does("anna", "GET", "/api/shares/log", NOTHING).await;
    log.as_array().unwrap().iter().map(|line| line["changeSaid"]["code"].as_str().unwrap().to_owned()).collect()
}

#[tokio::test]
async fn the_owner_switches_it_on_for_a_tile_that_was_made_for_it() {
    let hub = Hub::new().await;
    let refused = async |tile: &str, body: Value| hub.refuses("anna", "PUT", &format!("/api/shares/{tile}"), body).await;
    assert_eq!(refused("todo", switch(true)).await, "409 people_not_offered");
    assert_eq!(refused("poll", switch(true)).await, "409 people_need_list");
    assert_eq!(refused("poll", json!({ "lists": [], "instance": "view", "people": true })).await, "409 people_named_only");
    hub.does("anna", "PUT", "/api/shares/poll/people/ben", json!({ "access": "view" })).await;
    hub.told();

    let shared = hub.does("anna", "PUT", "/api/shares/poll", switch(true)).await;
    assert_eq!(shared, json!({ "lists": [], "persons": [{ "handle": "ben", "name": "Ben", "access": "view" }], "instance": false, "public": null, "page": false, "people": true }));
    assert_eq!(hub.told(), ["anna: people {\"ref\":\"poll\"}", "anna: shares", "ben: notices", "ben: people {\"ref\":\"@anna/poll\"}", "ben: shared", "page: page"]);
    assert_eq!(log(&hub).await[0], "share.people_on");
    // It stays among people who have a name, until it is switched off with the same word.
    let everyone = |people: Value| json!({ "lists": [], "instance": "view", "people": people });
    assert_eq!(refused("poll", json!({ "lists": [], "instance": "view" })).await, "409 people_named_only");
    assert_eq!(hub.refuses("anna", "POST", "/api/shares", json!({ "widgets": ["poll"], "lists": [], "instance": "view" })).await, "409 people_named_only");
    assert_eq!(hub.does("anna", "PUT", "/api/shares/poll", everyone(json!(false))).await["people"], NOTHING);
    assert_eq!(log(&hub).await[..2], ["share.people_off", "share.instance_shared"]);
}

/// Who made the page, as Ben is told before he sees it.
async fn author(hub: &Hub) -> Value {
    hub.does("ben", "GET", "/api/shared", NOTHING).await["widgets"][0]["people"]["author"].clone()
}

/// A workspace can show a tile before it says that it has it. A switch for a page that nobody knows would end by itself once
/// the hub knows whose it is.
#[tokio::test]
async fn the_switch_waits_until_the_hub_knows_whose_page_it_is() {
    let hub = Hub::new().await;
    let publishes = async |entry: &str| {
        let mut copy = poll();
        copy["from"] = json!({ "entry": entry, "version": 1, "by": "Whoever it says" });
        hub.publishes("anna", [("poll", copy)]).await;
        hub.gives("poll", "ben", "view").await;
    };
    let switched = async || hub.refuses("anna", "PUT", "/api/shares/poll", switch(true)).await;
    assert_eq!(hub.comes("workspace", "bw_anna", "/api/workspace/triggers", 1).await, 200);

    // Ben offers one in the library, and Anna takes it.
    let files = json!([{ "path": "index.html", "content": "<p>" }, { "path": "widget.json", "content": poll().to_string() }, { "path": "example.json", "content": "{}" }]);
    let brought = json!({ "commit": "abc1234", "hash": hash(&files.to_string()), "files": files });
    hub.does("bw_ben", "PUT", "/api/workspace/offers/poll", brought).await;
    let shown = hub.does("ben", "GET", "/api/library/prepared/poll", NOTHING).await["shown"].clone();
    let entry = hub.does("ben", "POST", "/api/library", json!({ "widget": "poll", "consent": "1", "shown": shown })).await["id"].clone();
    let entry = entry.as_str().unwrap();
    hub.told();
    hub.does("anna", "POST", &format!("/api/library/{entry}/take"), json!({ "version": 1 })).await;
    hub.settles().await;
    let told = hub.told();
    let trigger: Value = serde_json::from_str(told.iter().find_map(|line| line.strip_prefix("workspace: trigger ")).unwrap()).unwrap();
    publishes(entry).await;
    assert_eq!(switched().await, "409 people_wait");
    let result = format!("/api/workspace/triggers/{}/result", trigger["id"].as_str().unwrap());
    hub.does("bw_anna", "POST", &result, json!({ "ok": true, "widget": "poll" })).await;
    hub.settles().await;
    assert_eq!(switched().await, "200 done");
    assert_eq!(author(&hub).await, json!({ "kind": "gallery", "name": "Ben" }));

    // Nobody takes what this one says it is a copy of, so nothing more will be known of it.
    publishes("le_another00000").await;
    assert_eq!(switched().await, "200 done");
    assert_eq!(author(&hub).await, json!({ "kind": "unknown" }));
}

/// The hub has its own work with one that a source publishes until its workspace has it, so that nothing here waits for that.
#[tokio::test]
async fn the_switch_waits_while_a_source_publishes_the_page() {
    let hub = Hub::empty().await;
    let sends = async |who: &str, method: &str, path: &str, body: Value| {
        let (parts, body) = hub.asks.sent(who, method, path, body).await.into_parts();
        let answer: Value = serde_json::from_slice(&to_bytes(body, 100_000).await.unwrap()).unwrap();
        (parts.status.as_u16(), answer["error"]["code"].as_str().unwrap_or_default().to_owned())
    };
    hub.sql("INSERT INTO separate_users (user_id, marked_at) VALUES ('anna', '')").await;
    let source = hub.does("anna", "POST", "/api/sources", json!({ "name": "polls", "widgets": ["poll"] })).await;
    let mut published = poll();
    published["from"] = json!({ "source": "polls", "version": "v1" });
    hub.publishes("anna", [("poll", published)]).await;
    hub.gives("poll", "ben", "view").await;

    // Hers is told of each step, and here two of them come together.
    hub.leaves("anna");
    let mut workspace = hub.asks.sent("bw_anna", "GET", "/api/workspace/triggers", NOTHING).await.into_body();
    let new = json!({ "files": { "index.html": "<p>", "widget.json": poll().to_string() }, "version": "v1" });
    assert_eq!(sends(source["token"].as_str().unwrap(), "PUT", "/api/publish/widgets/poll", new).await.0, 202);
    assert_eq!(sends("anna", "PUT", "/api/shares/poll", switch(true)).await, (409, "people_wait".into()));
    let trigger: Value = loop {
        let told = workspace.frame().await.unwrap().unwrap().into_data().unwrap();
        if let Some(trigger) = std::str::from_utf8(&told).unwrap().strip_prefix("event: trigger\ndata: ") {
            break serde_json::from_str(trigger).unwrap();
        }
    };
    let done = format!("/api/workspace/publish/{}/done", trigger["id"].as_str().unwrap());
    assert_eq!(sends("bw_anna", "POST", &done, json!({ "ok": true, "commit": "c".repeat(40) })).await.0, 200);
    hub.settles().await;
    hub.does("anna", "PUT", "/api/shares/poll", switch(true)).await;
    assert_eq!(author(&hub).await, json!({ "kind": "source", "name": "polls" }));
}

#[tokio::test]
async fn a_tile_knows_at_most_thirty_people() {
    let hub = Hub::new().await;
    let family = hub.list("Family", &["ben"]).await;
    let more = |from: u8, to: u8| {
        format!(
            "WITH RECURSIVE n (i) AS (SELECT {from} UNION ALL SELECT i + 1 FROM n WHERE i < {to})
             INSERT INTO users (id, handle, name, password, created_at) SELECT 'p' || i, 'p' || i, 'P', '', '' FROM n;
             INSERT OR IGNORE INTO list_members (list_id, user_id, added_at) SELECT '{family}', id, '' FROM users WHERE id LIKE 'p%';"
        )
    };
    hub.sql(&more(1, 29)).await;
    let on = json!({ "lists": [{ "id": family }], "instance": false, "people": true });
    let (status, answer) = hub.asks("anna", "PUT", "/api/shares/poll", on.clone()).await;
    assert_eq!((status, &answer["error"]["message"]), (409, &json!("a tile knows at most 30 people, you included; it is shared with 30")));
    hub.sql("DELETE FROM users WHERE id = 'p29'").await;
    hub.does("anna", "PUT", "/api/shares/poll", on).await;
    says(&hub, "ben", "yes").await;
    assert_eq!(names(&given(&hub, "ben").await), ["Ben"]);

    // It no longer knows them while there are more, and keeps what they said for when there are fewer again.
    hub.sql(&more(29, 29)).await;
    assert_eq!(hub.refuses("ben", "GET", "/api/people/anna/poll", NOTHING).await, "404 not_found");
    says(&hub, "ben", "yes").await;
    assert_eq!(hub.does("ben", "POST", "/api/people/anna/poll/marks/clear", json!({ "key": "a" })).await, json!({ "marks": [] }));
    hub.does("anna", "DELETE", &format!("/api/lists/{family}/members/p29"), NOTHING).await;
    assert_eq!(names(&given(&hub, "ben").await), ["Ben"]);
}

#[tokio::test]
async fn a_tile_is_given_who_said_yes_and_nothing_of_the_others() {
    let hub = with_poll().await;
    let to_ben = given(&hub, "ben").await;
    let id = to_ben["me"].as_str().unwrap().to_owned();
    assert!(id.starts_with("pp_") && id.len() == 19, "{id}");
    assert_eq!(to_ben, json!({ "people": [{ "id": id, "name": "Ben" }], "me": id, "marks": {} }));
    // Whoever said no and whoever was not asked yet are told the same.
    let to_carl = given(&hub, "carl").await;
    assert_eq!(to_carl["me"], NOTHING);
    says(&hub, "carl", "no").await;
    assert_eq!(given(&hub, "carl").await, to_carl);
    // The others do not hear of a no.
    assert_eq!(hub.told(), ["carl: people {\"ref\":\"@anna/poll\"}"]);
    says(&hub, "ben", "yes").await;
    assert_eq!(hub.told(), ["ben: people {\"ref\":\"@anna/poll\"}"]);

    // The owner comes first, and then the order of the names.
    hub.sql("UPDATE users SET name = 'Änne' WHERE id = 'carl'; UPDATE users SET name = 'Zoë' WHERE id = 'anna'").await;
    says(&hub, "carl", "yes").await;
    says(&hub, "anna", "yes").await;
    assert_eq!(hub.told().len(), 6, "both are news to everybody");
    let all = given(&hub, "anna").await;
    assert_eq!((names(&all), &all["people"][0]["owner"], &all["people"][1]["owner"]), (vec!["Zoë", "Änne", "Ben"], &json!(true), &NOTHING));

    // Somebody else gets the answer of a tile that is not there, by whatever way.
    let not_there = hub.asks("dora", "GET", "/api/people/anna/none", NOTHING).await;
    for path in ["/api/people/anna/poll", "/api/people/anna/todo", "/api/people/nobody/poll", "/api/people/ben/poll"] {
        assert_eq!(hub.asks("dora", "GET", path, NOTHING).await, not_there, "{path}");
    }
    assert_eq!(hub.refuses("dora", "PUT", "/api/people/anna/poll/answer", json!({ "answer": "yes" })).await, "404 not_found");
    assert_eq!(hub.refuses("bw_anna", "GET", "/api/people/anna/poll", NOTHING).await, "403 token_not_allowed");
}

#[tokio::test]
async fn a_no_ends_all_that_the_tile_had_of_a_person() {
    let hub = with_poll().await;
    let before = given(&hub, "ben").await["me"].clone();
    hub.does("ben", "PUT", "/api/people/anna/poll/marks", json!({ "key": "a" })).await;
    hub.told();
    says(&hub, "ben", "no").await;
    assert_eq!(hub.told().len(), 3, "everybody sees one fewer");
    assert_eq!(given(&hub, "anna").await, json!({ "people": [], "me": null, "marks": {} }));
    // What was kept under the old id leads to nobody.
    says(&hub, "ben", "yes").await;
    let after = given(&hub, "ben").await;
    assert_ne!(after["me"], before);
    assert_eq!(after["marks"], json!({}));
}

#[tokio::test]
async fn a_mark_is_its_persons_own() {
    let hub = with_poll().await;
    says(&hub, "anna", "yes").await;
    hub.told();
    let marks = "/api/people/anna/poll/marks";
    let set = hub.does("ben", "PUT", marks, json!({ "key": "a", "value": { "at": 1.0, "0": null } })).await;
    let mark = &set["marks"][0];
    assert_eq!((&mark["by"]["name"], &mark["value"]), (&json!("Ben"), &json!({ "0": null, "at": 1 })));
    // Everybody is told how the marks under this key are now, and nobody has to ask.
    let event = |address: &str| json!({ "ref": address, "key": "a", "marks": set["marks"] });
    let told: Vec<Value> = hub.told().iter().map(|line| serde_json::from_str(line.split_once(": people ").unwrap().1).unwrap()).collect();
    assert_eq!(told, [event("poll"), event("@anna/poll"), event("@anna/poll")]);
    let both = hub.does("anna", "PUT", marks, json!({ "key": "a" })).await;
    assert_eq!(both["marks"].as_array().unwrap().iter().map(|mark| &mark["value"]).collect::<Vec<_>>(), [&json!({ "0": null, "at": 1 }), &json!(true)]);

    assert_eq!(hub.refuses("carl", "PUT", marks, json!({ "key": "a" })).await, "403 unnamed");
    assert_eq!(hub.refuses("dora", "PUT", marks, json!({ "key": "a" })).await, "404 not_found");
    for wrong in [json!({ "key": "" }), json!({ "key": "a\u{7}" }), json!({ "key": "ä".repeat(121) }), json!({ "key": "a", "person": "anna" })] {
        assert_eq!(hub.refuses("ben", "PUT", marks, wrong).await, "400 invalid_mark");
    }
    assert_eq!(hub.refuses("ben", "PUT", marks, json!({ "key": "a", "value": "x".repeat(1023) })).await, "413 mark_too_large");

    let clear = "/api/people/anna/poll/marks/clear";
    assert_eq!(hub.refuses("ben", "POST", clear, json!({ "key": "a", "all": true })).await, "403 not_owner");
    assert_eq!(hub.does("ben", "POST", clear, json!({ "key": "a" })).await["marks"].as_array().unwrap().len(), 1);
    hub.does("ben", "PUT", marks, json!({ "key": "b" })).await;
    hub.told();
    assert_eq!(hub.does("anna", "POST", clear, json!({ "keys": ["a", "b", "c"], "all": true })).await, json!({ "keys": { "a": [], "b": [], "c": [] } }));
    // Several keys are one change.
    assert_eq!(hub.told(), ["anna: people {\"ref\":\"poll\"}", "ben: people {\"ref\":\"@anna/poll\"}", "carl: people {\"ref\":\"@anna/poll\"}"]);
    hub.does("ben", "POST", clear, json!({ "keys": ["a"] })).await;
    assert!(hub.told().is_empty(), "nothing was there");
}

#[tokio::test]
async fn marks_have_limits() {
    let hub = with_poll().await;
    let marks = "/api/people/anna/poll/marks";
    hub.sql(
        "WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500)
         INSERT INTO people_marks (owner_id, widget, key, person_id, value, at) SELECT 'anna', 'poll', 'k' || i, 'ben', 'true', '' FROM n",
    )
    .await;
    assert_eq!(hub.refuses("ben", "PUT", marks, json!({ "key": "one more" })).await, "409 too_many_keys");
    for _ in 1..60 {
        hub.does("ben", "PUT", marks, json!({ "key": "k1", "value": 2 })).await;
        hub.told();
    }
    let (status, answer) = hub.asks("ben", "POST", "/api/people/anna/poll/marks/clear", json!({ "key": "k1" })).await;
    assert_eq!((status, &answer["error"]["code"]), (429, &json!("too_many_marks")));
}

#[tokio::test]
async fn whoever_leaves_the_tile_leaves_nothing_there() {
    let hub = with_poll().await;
    let kept = "SELECT (SELECT COUNT(*) FROM people_answers) * 10 + (SELECT COUNT(*) FROM people_marks)";
    says(&hub, "carl", "yes").await;
    for who in ["ben", "carl"] {
        hub.does(who, "PUT", "/api/people/anna/poll/marks", json!({ "key": "a" })).await;
        hub.told();
    }
    assert_eq!(hub.count(kept).await, 22);
    hub.does("anna", "DELETE", "/api/shares/poll/people/ben", NOTHING).await;
    assert_eq!(hub.count(kept).await, 11);
    assert!(hub.told().contains(&"ben: people {\"ref\":\"@anna/poll\"}".to_owned()));
    // With the last of them the switch ends.
    hub.does("anna", "DELETE", "/api/shares/poll/people/carl", NOTHING).await;
    assert_eq!(hub.count(kept).await, 0);
    assert_eq!(log(&hub).await[..2], ["share.people_ended_lists", "share.person_stopped"]);
    assert_eq!(hub.refuses("carl", "GET", "/api/people/anna/poll", NOTHING).await, "404 not_found");
}

#[tokio::test]
async fn the_switch_is_for_the_page_that_the_tile_had() {
    let taken = |mut tile: Value, field: &str, value: Value| {
        tile[field] = value;
        tile
    };
    for (what, tile) in [
        ("another's page", taken(poll(), "from", json!({ "entry": "gi_product_poll", "version": 1, "by": "Mira" }))),
        ("a page that no longer asks for it", page("Poll")),
        ("another kind of tile", json!({ "version": 1, "title": "Poll", "kind": "embed", "embed": { "url": "https://poll.example/" } })),
    ] {
        let hub = with_poll().await;
        hub.publishes("anna", [("poll", poll()), ("todo", page("Todo"))]).await;
        assert_eq!(names(&given(&hub, "ben").await), ["Ben"], "the same page, sent again");
        hub.publishes("anna", [("poll", tile), ("todo", page("Todo"))]).await;
        assert_eq!(hub.refuses("ben", "GET", "/api/people/anna/poll", NOTHING).await, "404 not_found", "{what}");
        assert_eq!(log(&hub).await[0], "share.people_ended_page", "{what}");
        assert_eq!(hub.count("SELECT COUNT(*) FROM people_answers").await, 0, "{what}");
    }
}

#[tokio::test]
async fn whoever_is_suspended_is_nobody_for_that_time() {
    let hub = with_poll().await;
    says(&hub, "carl", "yes").await;
    hub.suspends("carl", true).await;
    hub.does("anna", "PUT", "/api/shares/poll/people/dora", json!({ "access": "view" })).await;
    assert_eq!(names(&given(&hub, "ben").await), ["Ben"]);
    hub.suspends("carl", false).await;
    assert_eq!(names(&given(&hub, "ben").await), ["Ben", "Carl"]);

    hub.suspends("anna", true).await;
    assert_eq!(hub.refuses("ben", "GET", "/api/people/anna/poll", NOTHING).await, "404 not_found");
    assert_eq!(hub.refuses("ben", "PUT", "/api/people/anna/poll/answer", json!({ "answer": "no" })).await, "404 not_found");
    assert_eq!(hub.does("ben", "GET", "/api/me/people", NOTHING).await, json!({ "answers": [] }));
}

#[tokio::test]
async fn a_person_sees_what_they_said_to_which_tile() {
    let hub = with_poll().await;
    hub.does("ben", "PUT", "/api/people/anna/poll/marks", json!({ "key": "a", "value": 3 })).await;
    hub.sql("UPDATE users SET language = 'de' WHERE id = 'ben'").await;
    let mine = hub.does("ben", "GET", "/api/me/people", NOTHING).await;
    let answer = &mine["answers"][0];
    assert_eq!(
        (&answer["owner"], &answer["widget"], &answer["title"], &answer["answer"]),
        (&json!({ "handle": "anna", "name": "Anna" }), &json!("poll"), &json!("Umfrage"), &json!("yes"))
    );
    assert_eq!((&answer["marks"][0]["key"], &answer["marks"][0]["value"]), (&json!("a"), &json!(3)));
}

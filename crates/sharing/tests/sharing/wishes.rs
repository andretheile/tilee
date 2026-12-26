//! What people wish for in a tile that is shared with them: who may, who learns of it, and how it comes into the tile.

use std::time::Duration;

use serde_json::{Value, json};
use tilee_kit::Time;

use crate::assistants::{ends, with_agent, writes};
use crate::bell::bell;
use crate::hub::{Hub, page};
use crate::workspace::{Folder, Workspace};

const NOTHING: Value = Value::Null;
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// Anna's `todo` and `plan`, which Ben has both to look at.
async fn with_todo(hub: Hub) -> Hub {
    hub.clock.set(Some(Time(tilee_rules::clock::moment("2026-12-20T10:00:00Z").unwrap())));
    commits(&hub, "<p>1").await;
    hub.gives("todo", "ben", "view").await;
    hub.gives("plan", "ben", "view").await;
    hub
}

/// What Anna's workspace sends once something is committed, with this page of `todo`.
async fn commits(hub: &Hub, todo: &str) {
    let tiles = [("todo", json!({ "version": 1, "title": "TODO", "de": { "title": "AUFGABEN" }, "page": todo })), ("plan", page("PLAN"))];
    for view in ["draft", "published"] {
        hub.sends("anna", view, tiles.clone(), &[]).await;
    }
}

fn wish(tile: &str, text: &str) -> Value {
    json!({ "owner": "anna", "widget": tile, "text": text })
}

async fn wishes_for(hub: &Hub, who: &str, text: &str) -> String {
    hub.does(who, "POST", "/api/wishes", wish("todo", text)).await["id"].as_str().unwrap().to_owned()
}

async fn wishes(hub: &Hub, who: &str) -> Vec<Value> {
    hub.does(who, "GET", "/api/wishes", NOTHING).await["wishes"].as_array().unwrap().clone()
}

/// How far each wish is that somebody sees.
async fn far(hub: &Hub, who: &str) -> Vec<String> {
    wishes(hub, who).await.iter().map(|wish| format!("{}: {}", wish["text"].as_str().unwrap(), wish["state"].as_str().unwrap())).collect()
}

async fn kinds(hub: &Hub, who: &str) -> Vec<String> {
    let kinds = bell(hub, who).await.into_iter().map(|notice| notice["kind"].as_str().unwrap().to_owned());
    kinds.filter(|kind| kind != "share" && kind != "shares").collect()
}

async fn settles(hub: &Hub, who: &str, id: &str, state: &str) -> String {
    hub.refuses(who, "PUT", &format!("/api/wishes/{id}"), json!({ "state": state })).await
}

async fn takes(hub: &Hub, id: &str) {
    hub.does("anna", "POST", &format!("/api/wishes/{id}/take"), NOTHING).await;
}

/// The revision of `todo` that somebody has.
async fn revision(hub: &Hub, who: &str) -> String {
    let tile = if who == "anna" {
        hub.board(who).await["widgets"]["todo"].clone()
    } else {
        let shared = hub.does(who, "GET", "/api/shared", NOTHING).await;
        shared["widgets"].as_array().unwrap().iter().find(|tile| tile["ref"] == "@anna/todo").unwrap().clone()
    };
    tile["revision"].as_str().unwrap().to_owned()
}

async fn gives(hub: &Hub) -> String {
    let revision = revision(hub, "anna").await;
    hub.refuses("anna", "POST", "/api/wishes/tiles/todo/give", json!({ "revision": revision })).await
}

#[tokio::test]
async fn a_wish_goes_to_the_owner_and_to_nobody_else() {
    let hub = with_todo(Hub::new().await).await;
    hub.gives("todo", "carl", "edit").await;
    let id = wishes_for(&hub, "ben", " Can it show\nwho has the key? ").await;
    assert_eq!(hub.told(), ["anna: notices", "anna: wishes", "ben: notices", "ben: wishes"]);
    let at = "2026-12-20T10:00:00.000Z";
    let mut seen = json!({
        "id": id, "ref": "todo", "title": "TODO", "with": { "handle": "ben", "name": "Ben" }, "mine": false,
        "text": "Can it show who has the key?", "state": "open", "at": at, "since": at
    });
    assert_eq!(wishes(&hub, "anna").await, [seen.clone()]);
    let waits =
        json!({ "key": format!("wish:{id}"), "group": "waiting", "at": at, "dismissable": false, "kind": "wish", "wish": seen, "tile": { "widget": "todo", "title": "TODO" } });
    assert_eq!(bell(&hub, "anna").await, [waits]);

    hub.sql("UPDATE users SET language = 'de' WHERE id = 'ben'").await;
    for (field, value) in [("ref", json!("@anna/todo")), ("title", json!("AUFGABEN")), ("with", json!({ "handle": "anna", "name": "Anna" })), ("mine", json!(true))] {
        seen[field] = value;
    }
    assert_eq!(wishes(&hub, "ben").await, [seen]);
    // Carl may change the tile, and learns nothing of what Ben wishes.
    assert!(wishes(&hub, "carl").await.is_empty() && kinds(&hub, "carl").await.is_empty());
    assert_eq!(settles(&hub, "carl", &id, "in").await, "404 not_found");
    assert_eq!(settles(&hub, "ben", &id, "in").await, "404 not_found");
}

#[tokio::test]
async fn only_whoever_has_the_tile_wishes_and_only_in_words() {
    let hub = with_todo(Hub::new().await).await;
    let refused = async |who: &str, wish: Value| hub.refuses(who, "POST", "/api/wishes", wish).await;
    assert_eq!(refused("dora", wish("todo", "Colours")).await, "404 not_found");
    assert_eq!(refused("ben", wish("poll", "Colours")).await, "404 not_found");
    assert_eq!(refused("anna", wish("todo", "Colours")).await, "409 wish_own_tile");
    assert_eq!(refused("ben", wish("todo", " \n ")).await, "400 wish_text");
    assert_eq!(refused("ben", wish("todo", &"x".repeat(301))).await, "400 wish_text");
    for link in ["Like https://example.com", "Write to me@example.com", "Ask @somebody", "/start it"] {
        assert_eq!(refused("ben", wish("todo", link)).await, "400 wish_link", "{link}");
    }
    assert_eq!(refused("ben", json!({ "owner": "anna", "widget": "todo", "text": "a", "run": 1 })).await, "400 invalid_wish");
    for token in ["bw_ben", "br_ben_chat", "br_ben_builder"] {
        assert!(refused(token, wish("todo", "Colours")).await.starts_with("40"), "{token}");
    }
    // Everyone on the server may, where everyone has it.
    hub.does("anna", "PUT", "/api/shares/plan", json!({ "lists": [], "instance": "view" })).await;
    assert_eq!(refused("dora", wish("plan", "Colours")).await, "201 done");
}

#[tokio::test]
async fn nobody_wishes_without_end() {
    let hub = with_todo(Hub::new().await).await;
    let mut ids = Vec::new();
    for n in 0..5 {
        ids.push(wishes_for(&hub, "ben", &format!("Wish {n}")).await);
    }
    let more = async || hub.refuses("ben", "POST", "/api/wishes", wish("todo", "One more")).await;
    assert_eq!(more().await, "409 wish_too_many");
    // What is taken back has reached the owner all the same.
    for id in ids {
        hub.does("ben", "DELETE", &format!("/api/wishes/{id}"), NOTHING).await;
        assert_eq!(more().await, "201 done");
    }
    let newest = wishes(&hub, "ben").await[0]["id"].as_str().unwrap().to_owned();
    hub.does("ben", "DELETE", &format!("/api/wishes/{newest}"), NOTHING).await;
    assert_eq!(more().await, "429 wished_enough");
    hub.later(DAY + Duration::from_secs(1));
    assert_eq!(more().await, "201 done");
}

#[tokio::test]
async fn the_owner_has_it_built_and_everybody_gets_it_with_their_yes() {
    let hub = with_todo(Hub::new().await).await;
    let id = wishes_for(&hub, "ben", "Colours").await;
    let other = wishes_for(&hub, "ben", "Sounds").await;
    let before = revision(&hub, "ben").await;
    hub.told();
    hub.later(Duration::from_secs(1));
    takes(&hub, &id).await;
    assert_eq!(hub.told(), ["anna: board {\"view\":\"draft\"}", "anna: notices", "anna: wishes", "ben: notices", "ben: wishes"]);
    assert_eq!((far(&hub, "ben").await, kinds(&hub, "anna").await), (vec!["Colours: taken".into(), "Sounds: open".into()], vec!["wish".to_owned()]));
    assert_eq!(hub.refuses("ben", "DELETE", &format!("/api/wishes/{id}"), NOTHING).await, "409 wish_taken");
    assert_eq!(settles(&hub, "anna", &id, "in").await, "409 wish_taken");

    // The builder made it, and Ben has the tile as it was.
    commits(&hub, "<p>2").await;
    assert_eq!(revision(&hub, "ben").await, before);
    assert_eq!(kinds(&hub, "anna").await, ["wish", "built"]);
    assert_eq!(kinds(&hub, "ben").await, Vec::<String>::new());
    let old = hub.refuses("anna", "POST", "/api/wishes/tiles/todo/give", json!({ "revision": before })).await;
    assert_eq!(old, "409 tile_changed");
    assert_eq!(hub.refuses("ben", "POST", "/api/wishes/tiles/todo/give", json!({ "revision": before })).await, "404 unknown_widget");

    assert_eq!(gives(&hub).await, "200 done");
    assert_eq!(revision(&hub, "ben").await, revision(&hub, "anna").await);
    assert_eq!(far(&hub, "ben").await, ["Sounds: open", "Colours: in"]);
    assert_eq!((kinds(&hub, "anna").await, kinds(&hub, "ben").await), (vec!["wish".to_owned()], vec!["wish-in".to_owned()]));
    assert_eq!(gives(&hub).await, "404 not_withheld");
    assert_eq!(settles(&hub, "anna", &id, "declined").await, "409 wish_in");
    // The next change is there for everybody at once.
    commits(&hub, "<p>3").await;
    assert_eq!(revision(&hub, "ben").await, revision(&hub, "anna").await);

    // News is over after a while, and the wish with it. The other one still waits.
    hub.later(DAY * 31);
    assert!(hub.kit.work.round("wishes").await);
    assert_eq!((far(&hub, "ben").await, kinds(&hub, "ben").await.len(), settles(&hub, "anna", &other, "in").await), (vec!["Sounds: open".to_owned()], 0, "200 done".into()));
}

#[tokio::test]
async fn what_the_builder_made_can_be_taken_back() {
    let hub = with_todo(Hub::with_chat().await).await;
    let commit = json!({ "sha": "abc1234", "message": "Add", "at": "2026-12-20T09:00:00Z", "author": "Anna", "widgets": ["todo"] });
    let history = json!({ "head": "abc1234", "commits": [commit], "widgets": { "todo": [commit] }, "removedWidgets": {} });
    hub.does("bw_anna", "PUT", "/api/workspace/history", history).await;
    let workspace = Workspace::opens(&hub, "anna", Folder::of(&[])).await;
    with_agent(&hub, "anna", &workspace).await;
    let id = wishes_for(&hub, "ben", "Colours").await;
    takes(&hub, &id).await;
    let run = writes(&hub, "anna", &workspace, "builder").await;
    commits(&hub, "<p>2").await;
    // As long as it works, nobody knows what comes of it.
    assert!(!kinds(&hub, "anna").await.contains(&"built".to_owned()));
    assert_eq!(gives(&hub).await, "409 still_building");
    assert_eq!(hub.refuses("anna", "POST", "/api/wishes/tiles/todo/back", NOTHING).await, "409 still_building");
    hub.told();
    ends(&hub, "anna", &run).await;
    assert!(hub.told().contains(&"anna: notices".to_owned()));
    assert!(kinds(&hub, "anna").await.contains(&"built".to_owned()));

    let back = hub.does("anna", "POST", "/api/wishes/tiles/todo/back", NOTHING).await;
    let asked = workspace.notes.lock().unwrap().asked.pop().unwrap();
    assert_eq!((&asked["id"], &asked["sha"], &asked["widget"]), (&back["trigger"], &json!("abc1234"), &json!("todo")));
    assert_eq!(far(&hub, "ben").await, ["Colours: open"]);
    commits(&hub, "<p>1").await;
    assert_eq!(gives(&hub).await, "404 not_withheld");
    workspace.leaves(&hub).await;
}

#[tokio::test]
async fn a_wish_that_never_reached_the_builder_leaves_nothing_behind() {
    let hub = with_todo(Hub::new().await).await;
    let (id, other) = (wishes_for(&hub, "ben", "Colours").await, wishes_for(&hub, "ben", "Sounds").await);
    takes(&hub, &id).await;
    takes(&hub, &other).await;
    let withheld = async || !hub.board("anna").await["widgets"]["todo"]["withheld"].is_null();
    assert_eq!(settles(&hub, "anna", &id, "open").await, "200 done");
    assert!(withheld().await, "the builder has another wish");
    assert_eq!(settles(&hub, "anna", &other, "declined").await, "200 done");
    assert!(!withheld().await);
    assert_eq!(far(&hub, "ben").await, ["Colours: open", "Sounds: declined"]);
    // They may think better of it.
    takes(&hub, &other).await;
    assert_eq!(settles(&hub, "anna", &other, "declined").await, "200 done");

    // What is there of it stays the owner's alone until they say what becomes of it.
    takes(&hub, &id).await;
    commits(&hub, "<p>2").await;
    assert_eq!(settles(&hub, "anna", &id, "declined").await, "200 done");
    assert!(withheld().await);
}

#[tokio::test]
async fn an_owner_hears_no_more_from_somebody() {
    let hub = with_todo(Hub::new().await).await;
    let id = wishes_for(&hub, "ben", "Colours").await;
    wishes_for(&hub, "ben", "Sounds").await;
    assert_eq!(hub.refuses("ben", "POST", &format!("/api/wishes/{id}/stop"), NOTHING).await, "404 not_found");
    hub.does("anna", "POST", &format!("/api/wishes/{id}/stop"), NOTHING).await;
    assert!(wishes(&hub, "anna").await.is_empty());
    assert_eq!(hub.refuses("ben", "POST", "/api/wishes", wish("plan", "Again")).await, "409 cannot_wish");
    let stops = hub.does("anna", "GET", "/api/me/ask-stops", NOTHING).await["stops"].clone();
    hub.does("anna", "DELETE", &format!("/api/me/ask-stops/{}", stops[0]["id"].as_str().unwrap()), NOTHING).await;
    wishes_for(&hub, "ben", "Again").await;
}

#[tokio::test]
async fn a_wish_goes_with_what_it_is_about() {
    let hub = with_todo(Hub::new().await).await;
    wishes_for(&hub, "ben", "Colours").await;
    // While somebody is suspended it waits for them.
    hub.suspends("ben", true).await;
    commits(&hub, "<p>1").await;
    hub.suspends("ben", false).await;
    assert_eq!(far(&hub, "anna").await, ["Colours: open"]);
    hub.told();
    hub.does("anna", "DELETE", "/api/shares/todo/people/ben", NOTHING).await;
    assert!(hub.told().contains(&"ben: wishes".to_owned()));
    assert!(wishes(&hub, "ben").await.is_empty() && wishes(&hub, "anna").await.is_empty());

    hub.gives("todo", "ben", "view").await;
    wishes_for(&hub, "ben", "Colours").await;
    hub.publishes("anna", [("plan", page("PLAN"))]).await;
    assert!(wishes(&hub, "anna").await.is_empty());
    assert_eq!(hub.count("SELECT count(*) FROM wishes").await, 0);
}

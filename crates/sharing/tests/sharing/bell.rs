//! What stands behind somebody's bell: tiles that others began to share with them, and notes that somebody wants to show
//! them. What it says of questions is with these, in `asks` and `prepared`.

use std::time::Duration;

use serde_json::{Value, json};
use tilee_kit::Time;

use crate::hub::{Hub, page};
use crate::notes::{HOTEL, HUT, World};

const NOTHING: Value = Value::Null;
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// What is in somebody's list, without what every entry has.
pub async fn bell(hub: &Hub, who: &str) -> Vec<Value> {
    hub.does(who, "GET", "/api/notices", NOTHING).await["notices"].as_array().unwrap().clone()
}

async fn keys(hub: &Hub, who: &str) -> Vec<String> {
    bell(hub, who).await.iter().map(|notice| notice["key"].as_str().unwrap().to_owned()).collect()
}

/// Has Anna share these with these lists and no other, one after another.
async fn shares(hub: &Hub, tile: &str, lists: &[&str], instance: Value) {
    let lists: Vec<_> = lists.iter().map(|id| json!({ "id": id })).collect();
    hub.does("anna", "PUT", &format!("/api/shares/{tile}"), json!({ "lists": lists, "instance": instance })).await;
}

/// `anna` has the tiles `todo` and `plan` in a folder.
async fn with_folder() -> Hub {
    let hub = Hub::empty().await;
    let tile = |name: &str, y: i64| json!({ "widget": name, "x": 0, "y": y, "w": 4, "h": 3 });
    let folder = json!({ "folder": "trip", "groupTitle": "The trip", "x": 0, "y": 0, "w": 3, "h": 3, "subTiles": [tile("todo", 0), tile("plan", 3)] });
    let mut files = json!({ "board.json": json!({ "version": 1, "title": "Board", "pinned": [folder] }).to_string() });
    for (name, title, german) in [("todo", "TODO", "AUFGABEN"), ("plan", "PLAN", "PLAN"), ("club", "CLUB", "CLUB")] {
        files[format!("widgets/{name}/widget.json")] = json!({ "version": 1, "title": title, "de": { "title": german } }).to_string().into();
        files[format!("widgets/{name}/index.html")] = "<p>".into();
    }
    hub.does("bw_anna", "PUT", "/api/workspace/snapshot/published", json!({ "commit": "abc1234", "files": files })).await;
    hub
}

#[tokio::test]
async fn a_tile_is_new_while_it_is_shared_and_the_list_is_not_told() {
    let hub = with_folder().await;
    let now = Time(tilee_rules::clock::moment("2026-12-20T10:00:00Z").unwrap());
    hub.clock.set(Some(now));
    let secret = hub.list("People I owe money", &["ben"]).await;
    shares(&hub, "todo", &[&secret], false.into()).await;
    let notice = json!({
        "key": "share:anna/todo", "group": "new", "at": "2026-12-20T10:00:00.000Z", "unread": true, "dismissable": true,
        "kind": "share", "ref": "@anna/todo", "owner": { "handle": "anna", "name": "Anna" }, "tile": { "widget": "todo", "title": "TODO" }
    });
    assert_eq!(bell(&hub, "ben").await, [notice]);
    assert_eq!((keys(&hub, "anna").await, keys(&hub, "carl").await), (vec![], vec![]));
    hub.sql("UPDATE users SET language = 'de' WHERE id = 'ben'").await;
    assert_eq!(bell(&hub, "ben").await[0]["tile"]["title"], "AUFGABEN");

    // Another way to the same tile is no news, and neither is another list.
    hub.later(DAY);
    hub.gives("todo", "ben", "edit").await;
    let other = hub.list("Others", &["ben"]).await;
    shares(&hub, "todo", &[&secret, &other], "view".into()).await;
    let all = bell(&hub, "ben").await;
    assert_eq!((all.len(), &all[0]["at"]), (1, &json!("2026-12-20T10:00:00.000Z")));

    // It goes with the last way.
    shares(&hub, "todo", &[], false.into()).await;
    assert_eq!(keys(&hub, "ben").await, ["share:anna/todo"], "a person of its own is left");
    hub.does("anna", "DELETE", "/api/shares/todo/people/ben", NOTHING).await;
    assert!(keys(&hub, "ben").await.is_empty());
}

#[tokio::test]
async fn whoever_comes_onto_a_list_has_its_tiles_from_then_on() {
    let hub = with_folder().await;
    let family = hub.list("Family", &["ben"]).await;
    shares(&hub, "todo", &[&family], false.into()).await;
    hub.later(DAY * 40);
    // Ben had it for long. For Carl it begins now.
    assert!(keys(&hub, "ben").await.is_empty());
    hub.does("anna", "PUT", &format!("/api/lists/{family}/members/carl"), NOTHING).await;
    assert_eq!((keys(&hub, "ben").await, keys(&hub, "carl").await), (vec![], vec!["share:anna/todo".to_owned()]));
    hub.later(DAY * 29);
    assert_eq!(keys(&hub, "carl").await, ["share:anna/todo"]);
    hub.later(DAY * 2);
    assert!(keys(&hub, "carl").await.is_empty(), "nothing is new for more than thirty days");
}

#[tokio::test]
async fn what_comes_in_one_go_is_one_entry_and_has_the_name_of_its_folder() {
    let hub = with_folder().await;
    let family = hub.list("Family", &["ben"]).await;
    let many = async |tiles: &[&str]| {
        hub.does("anna", "POST", "/api/shares", json!({ "widgets": tiles, "lists": [{ "id": family, "access": "view" }], "instance": false })).await;
        hub.later(Duration::from_secs(1));
        bell(&hub, "ben").await
    };
    let all = many(&["todo", "plan"]).await;
    let [both] = &all[..] else { panic!("not one: {all:?}") };
    let tile = |name: &str, title: &str| json!({ "ref": format!("@anna/{name}"), "widget": name, "title": title });
    assert_eq!((&both["kind"], &both["folder"], &both["group"]), (&json!("shares"), &json!("The trip"), &json!("new")));
    assert_eq!((&both["owner"], &both["tiles"]), (&json!({ "handle": "anna", "name": "Anna" }), &json!([tile("plan", "PLAN"), tile("todo", "TODO")])));
    assert_eq!(both["key"], format!("shares:anna:{}", both["at"].as_str().unwrap()));

    // One of them ends, and the other stands for itself.
    shares(&hub, "plan", &[], false.into()).await;
    assert_eq!(keys(&hub, "ben").await, ["share:anna/todo"]);
    shares(&hub, "todo", &[], false.into()).await;
    hub.later(Duration::from_secs(1));
    // Not all of these are in the folder.
    let all = many(&["todo", "club"]).await;
    assert_eq!((all.len(), &all[0]["kind"], &all[0]["folder"]), (1, &json!("shares"), &NOTHING));
}

#[tokio::test]
async fn two_people_at_the_same_moment_are_two_entries() {
    let hub = with_folder().await;
    hub.clock.set(Some(Time(tilee_rules::clock::moment("2026-12-20T10:00:00Z").unwrap())));
    hub.publishes("carl", [("zoo", page("Zoo"))]).await;
    hub.gives("todo", "ben", "view").await;
    hub.does("carl", "PUT", "/api/shares/zoo/people/ben", json!({ "access": "view" })).await;
    let mut both = keys(&hub, "ben").await;
    both.sort();
    assert_eq!(both, ["share:anna/todo", "share:carl/zoo"]);
}

#[tokio::test]
async fn what_somebody_always_had_is_no_news() {
    let hub = with_folder().await;
    let family = hub.list("Family", &["ben"]).await;
    shares(&hub, "todo", &[&family], false.into()).await;
    // From before shares kept a time.
    hub.sql("UPDATE audience_lists SET shared_at = NULL").await;
    assert!(keys(&hub, "ben").await.is_empty());
    hub.gives("todo", "ben", "view").await;
    assert!(keys(&hub, "ben").await.is_empty(), "it is not known since when Ben has it");

    // With everybody, it is news to those who were there.
    shares(&hub, "plan", &[], "view".into()).await;
    hub.later(Duration::from_secs(60));
    hub.has_person("eve", "Eve").await;
    hub.sql("UPDATE users SET created_at = '2099-01-01T00:00:00.000Z' WHERE id = 'eve'").await;
    assert_eq!((keys(&hub, "dora").await, keys(&hub, "eve").await), (vec!["share:anna/plan".to_owned()], vec![]));
}

#[tokio::test]
async fn it_says_nothing_of_what_nobody_can_open() {
    let hub = with_folder().await;
    for tile in ["todo", "plan"] {
        hub.gives(tile, "ben", "view").await;
        hub.later(Duration::from_secs(1));
    }
    assert_eq!(keys(&hub, "ben").await, ["share:anna/plan", "share:anna/todo"], "the newest first");
    hub.publishes("anna", [("todo", page("TODO"))]).await;
    assert_eq!(keys(&hub, "ben").await, ["share:anna/todo"]);
    hub.suspends("anna", true).await;
    assert!(keys(&hub, "ben").await.is_empty());
    hub.suspends("anna", false).await;
    assert_eq!(keys(&hub, "ben").await, ["share:anna/todo"]);
}

#[tokio::test]
async fn notes_that_somebody_wants_to_show_wait_until_the_reader_says_something() {
    let world = World::new().await;
    let hub = &world.hub;
    world.show("ben", &["f-train001"]).await;
    let all = bell(hub, "ben").await;
    let [offer] = &all[..] else { panic!("not one: {all:?}") };
    let of_anna = json!({ "handle": "anna", "name": "Anna" });
    assert_eq!((&offer["kind"], &offer["group"], &offer["owner"], &offer["pages"]), (&json!("shown-notes"), &json!("waiting"), &of_anna, &json!(1)));
    assert_eq!(offer["key"], format!("shown:anna:{}", offer["at"].as_str().unwrap()));
    assert_eq!(hub.does("ben", "GET", "/api/notices", NOTHING).await["waiting"], 1);
    // It says how many there are, and nothing of what they say.
    let said = offer.to_string();
    assert!(!said.contains("Lindau") && !said.contains("train"), "{said}");
    hub.later(DAY);
    assert_eq!(world.shows("ben", HOTEL, &[HUT], None).await.0, 200);
    let more = bell(hub, "ben").await;
    assert_eq!((more.len(), &more[0]["key"], &more[0]["pages"]), (1, &offer["key"], &json!(2)), "it is the same question");

    world.says("ben", "look").await;
    assert!(keys(hub, "ben").await.is_empty());
    // Taken back before Carl said anything.
    world.show("carl", &["f-train001"]).await;
    assert_eq!(keys(hub, "carl").await.len(), 1);
    hub.does("anna", "POST", "/api/notes/unshow", json!({ "person": "carl", "entry": null })).await;
    assert!(keys(hub, "carl").await.is_empty());
}

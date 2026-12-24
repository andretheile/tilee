//! What others changed in a tile since somebody looked at it last.

use std::time::Duration;

use serde_json::{Value, json};

use crate::hub::{Hub, page, poll};

const NOTHING: Value = Value::Null;
const A_MINUTE: Duration = Duration::from_secs(60);

/// `Bread` is on the list, and `Bread!` is ticked.
fn things(names: &[&str]) -> Value {
    let thing = |name: &&str| json!({ "id": name.trim_end_matches('!'), "text": name.trim_end_matches('!'), "done": name.ends_with('!') });
    json!({ "items": names.iter().map(thing).collect::<Vec<_>>() })
}

/// Anna's `todo`, with Ben, Carl and Dora, whose boards show it.
async fn hub() -> Hub {
    let hub = Hub::empty().await;
    let tiles = || [("todo", page("TODO")), ("poll", poll())];
    hub.publishes("anna", tiles()).await;
    hub.works_on("anna", tiles(), &[]).await;
    for who in ["ben", "carl", "dora"] {
        hub.works_on(who, [], &["@anna/todo", "@anna/poll"]).await;
    }
    change(&hub, "anna", "todo", &["Milk"]).await;
    hub
}

fn at(who: &str, tile: &str) -> String {
    if who == "anna" { tile.to_owned() } else { format!("@anna/{tile}") }
}

/// Somebody changes a tile some minutes after the last change, so that it is a change of its own.
async fn change(hub: &Hub, who: &str, tile: &str, items: &[&str]) {
    hub.later(3 * A_MINUTE);
    let path = if who == "anna" { format!("/api/data/{tile}") } else { format!("/api/shared/anna/{tile}/data") };
    hub.does(who, "PUT", &path, things(items)).await;
}

/// What the board says of a tile to somebody who comes to it anew.
async fn news(hub: &Hub, who: &str, tile: &str) -> Value {
    hub.later(Duration::from_secs(1));
    let session = who.rsplit('_').next().unwrap();
    let board = hub.does(session, "GET", "/api/board?visit=1", NOTHING).await;
    hub.told();
    board["widgets"][&at(who, tile)].get("news").cloned().unwrap_or_default()
}

/// `Ben added 3`, or nothing.
async fn line(hub: &Hub, who: &str, tile: &str) -> String {
    let news = news(hub, who, tile).await;
    let Some(line) = news.get("line") else { return String::new() };
    let mut by: Vec<_> = line["by"].as_array().unwrap().iter().map(|name| name.as_str().unwrap()).collect();
    if line["others"] == true {
        by.push("others");
    }
    format!("{} {} {}", by.join("+"), line["did"].as_str().unwrap(), line["n"])
}

async fn looks(hub: &Hub, who: &str) {
    hub.later(Duration::from_secs(1));
    hub.does(who, "POST", "/api/tile-news/looked", json!({ "tiles": [at(who, "todo")] })).await;
}

async fn switch(hub: &Hub, who: &str, tile: &str, on: bool) -> String {
    hub.refuses(who, "PUT", "/api/tile-news/switch", json!({ "tile": tile, "on": on })).await
}

#[tokio::test]
async fn it_is_what_others_did_since_they_looked() {
    let hub = hub().await;
    for (who, access) in [("ben", "edit"), ("carl", "edit"), ("dora", "view")] {
        hub.gives("todo", who, access).await;
    }
    for who in ["anna", "ben", "carl", "dora"] {
        assert_eq!(news(&hub, who, "todo").await, json!({ "on": true }), "{who}: nothing from before");
    }
    change(&hub, "ben", "todo", &["Milk", "Bread", "Eggs", "Salt"]).await;
    for who in ["anna", "carl", "dora"] {
        assert_eq!(line(&hub, who, "todo").await, "Ben added 3", "{who}");
    }
    assert_eq!(line(&hub, "ben", "todo").await, "", "what one did oneself is no news");

    change(&hub, "carl", "todo", &["Milk!", "Bread", "Eggs", "Salt!"]).await;
    assert_eq!(line(&hub, "anna", "todo").await, "Ben+Carl changed 5");
    assert_eq!(line(&hub, "ben", "todo").await, "Carl ticked 2");
    change(&hub, "anna", "todo", &["Milk!", "Salt!"]).await;
    assert_eq!(line(&hub, "ben", "todo").await, "Carl+Anna changed 4");
    assert_eq!(line(&hub, "dora", "todo").await, "Ben+Carl+others changed 7");
}

#[tokio::test]
async fn it_begins_when_others_may_change_the_tile() {
    let hub = hub().await;
    assert_eq!(news(&hub, "anna", "todo").await, NOTHING);
    // Dora may only look: to her Anna is another, and to Anna nobody is.
    hub.gives("todo", "dora", "view").await;
    assert_eq!(news(&hub, "anna", "todo").await, NOTHING);
    assert_eq!(news(&hub, "dora", "todo").await, json!({ "on": true }));
    change(&hub, "anna", "todo", &["Milk", "Bread"]).await;
    assert_eq!(line(&hub, "dora", "todo").await, "Anna added 1");
    // The owner's begins with the share, also before her board is loaded again.
    hub.gives("todo", "ben", "edit").await;
    change(&hub, "ben", "todo", &["Bread"]).await;
    assert_eq!(line(&hub, "anna", "todo").await, "Ben removed 1");
}

#[tokio::test]
async fn what_nobody_did_just_then_is_none() {
    let hub = hub().await;
    hub.gives("todo", "ben", "edit").await;
    for who in ["anna", "ben"] {
        news(&hub, who, "todo").await;
    }
    hub.later(3 * A_MINUTE);
    hub.does("bw_anna", "PUT", "/api/data/todo", things(&["Milk", "Rain"])).await;
    for who in ["anna", "ben"] {
        assert_eq!(line(&hub, who, "todo").await, "", "{who}");
    }
    // An assistant acts for its person: for the others it is they who did it.
    hub.later(3 * A_MINUTE);
    hub.does("br_ben_chat", "PUT", "/api/shared/anna/todo/data", things(&["Milk", "Rain", "Tea"])).await;
    assert_eq!(line(&hub, "anna", "todo").await, "Ben added 1");
    assert_eq!(line(&hub, "ben", "todo").await, "");
}

#[tokio::test]
async fn looking_ends_it_for_that_person_alone() {
    let hub = hub().await;
    hub.gives("todo", "ben", "edit").await;
    hub.gives("todo", "dora", "view").await;
    for who in ["anna", "ben", "dora"] {
        news(&hub, who, "todo").await;
    }
    change(&hub, "ben", "todo", &["Milk", "Bread"]).await;
    // To load the board is no look, and only a page to which somebody comes anew is told.
    assert_eq!(line(&hub, "dora", "todo").await, "Ben added 1");
    assert_eq!(hub.board("dora").await["widgets"]["@anna/todo"]["news"], json!({ "on": true }));
    assert_eq!(line(&hub, "dora", "todo").await, "Ben added 1");
    looks(&hub, "dora").await;
    assert_eq!(line(&hub, "dora", "todo").await, "");
    assert_eq!(line(&hub, "anna", "todo").await, "Ben added 1");

    // A change in the tile is a look too, when the page says that its person had it before them.
    change(&hub, "anna", "todo", &["Milk!", "Bread"]).await;
    assert_eq!(line(&hub, "anna", "todo").await, "Ben added 1");
    hub.does("bw_anna", "PUT", "/api/data/todo?looked=1", things(&["Milk"])).await;
    assert_eq!(line(&hub, "anna", "todo").await, "Ben added 1", "a script looks at nothing");
    hub.does("anna", "PUT", "/api/data/todo?looked=1", things(&["Milk"])).await;
    assert_eq!(line(&hub, "anna", "todo").await, "");
    // The same in somebody else's tile.
    change(&hub, "anna", "todo", &["Milk", "Rice"]).await;
    assert_eq!(line(&hub, "ben", "todo").await.split(' ').next(), Some("Anna"));
    hub.does("ben", "PUT", "/api/shared/anna/todo/data?looked=1", things(&["Milk"])).await;
    assert_eq!(line(&hub, "ben", "todo").await, "");
}

#[tokio::test]
async fn no_answer_says_which_things_they_were() {
    let hub = hub().await;
    hub.gives("todo", "ben", "edit").await;
    news(&hub, "anna", "todo").await;
    change(&hub, "ben", "todo", &["Milk", "Marmalade", "Bread"]).await;
    change(&hub, "ben", "todo", &["Milk", "Bread"]).await;
    let board = hub.does("anna", "GET", "/api/board?visit=1", NOTHING).await;
    assert_eq!(board["widgets"]["todo"]["news"]["line"], json!({ "by": ["Ben"], "others": false, "did": "changed", "n": 3 }));
    for name in ["Marmalade", "Bread", "Milk"] {
        assert!(!board.to_string().contains(name));
    }
}

#[tokio::test]
async fn whoever_may_not_be_named_is_somebody() {
    let hub = hub().await;
    for who in ["ben", "carl", "dora"] {
        hub.gives("poll", who, "edit").await;
    }
    change(&hub, "anna", "poll", &["Sweep"]).await;
    hub.does("anna", "PUT", "/api/shares/poll", json!({ "lists": [], "instance": false, "people": true })).await;
    hub.does("ben", "PUT", "/api/people/anna/poll/answer", json!({ "answer": "yes" })).await;
    hub.does("carl", "PUT", "/api/people/anna/poll/answer", json!({ "answer": "no" })).await;
    for who in ["anna", "carl", "dora"] {
        news(&hub, who, "poll").await;
    }
    change(&hub, "carl", "poll", &["Sweep", "Cook"]).await;
    for who in ["anna", "dora"] {
        assert_eq!(line(&hub, who, "poll").await, "others added 1", "{who}");
    }
    change(&hub, "ben", "poll", &["Sweep"]).await;
    assert_eq!(line(&hub, "carl", "poll").await, "Ben removed 1");
    assert_eq!(line(&hub, "anna", "poll").await, "Ben+others changed 2");

    // So is everybody to whoever has the tile from its owner's page alone.
    hub.sql("INSERT INTO pages (user_id, enabled, about, indexing, background, listed, updated_at) VALUES ('anna', 1, '', 0, 0, 0, '')").await;
    hub.does("anna", "PUT", "/api/shares/todo", json!({ "lists": [], "instance": false, "page": true })).await;
    news(&hub, "dora", "todo").await;
    change(&hub, "anna", "todo", &["Milk", "Bread"]).await;
    assert_eq!(line(&hub, "dora", "todo").await, "others added 1");
}

#[tokio::test]
async fn of_what_is_no_longer_kept_it_says_that_something_changed() {
    let hub = hub().await;
    hub.gives("poll", "ben", "edit").await;
    for who in ["anna", "ben"] {
        news(&hub, who, "poll").await;
    }
    // The first that a tile holds replaced nothing that was kept.
    change(&hub, "ben", "poll", &["Sweep"]).await;
    assert_eq!(line(&hub, "anna", "poll").await, " changed null");
}

#[tokio::test]
async fn each_person_has_a_switch_for_each_tile() {
    let hub = hub().await;
    hub.gives("todo", "ben", "edit").await;
    hub.gives("todo", "dora", "view").await;
    for who in ["anna", "dora"] {
        news(&hub, who, "todo").await;
    }
    assert_eq!(hub.does("dora", "PUT", "/api/tile-news/switch", json!({ "tile": "@anna/todo", "on": false })).await, json!({ "on": false }));
    change(&hub, "ben", "todo", &["Milk", "Bread"]).await;
    assert_eq!(news(&hub, "dora", "todo").await, json!({ "on": false }));
    assert_eq!(line(&hub, "anna", "todo").await, "Ben added 1");
    // Switched on again it begins anew, and once more changes nothing.
    assert_eq!(switch(&hub, "dora", "@anna/todo", true).await, "200 done");
    assert_eq!(news(&hub, "dora", "todo").await, json!({ "on": true }));
    change(&hub, "ben", "todo", &["Milk", "Bread", "Eggs"]).await;
    assert_eq!(switch(&hub, "dora", "@anna/todo", true).await, "200 done");
    assert_eq!(line(&hub, "dora", "todo").await, "Ben added 1");

    // One that has none, that is not theirs or not there.
    for (who, tile) in [("anna", "poll"), ("carl", "@anna/todo"), ("carl", "@anna/ghost"), ("carl", "@nobody/todo"), ("carl", "ghost"), ("carl", "@anna@other.example/todo")] {
        assert_eq!(switch(&hub, who, tile, false).await, "404 not_found", "{who} {tile}");
    }
}

#[tokio::test]
async fn a_share_that_is_given_again_begins_anew() {
    let hub = hub().await;
    hub.gives("todo", "ben", "edit").await;
    hub.gives("todo", "dora", "view").await;
    for who in ["anna", "ben", "dora"] {
        news(&hub, who, "todo").await;
    }
    switch(&hub, "dora", "@anna/todo", false).await;
    hub.does("anna", "DELETE", "/api/shares/todo/people/dora", NOTHING).await;
    change(&hub, "ben", "todo", &["Milk", "Bread"]).await;
    hub.gives("todo", "dora", "view").await;
    assert_eq!(news(&hub, "dora", "todo").await, json!({ "on": true }));
    // The owner's goes with the last one who may change it.
    hub.gives("todo", "ben", "view").await;
    assert_eq!(news(&hub, "anna", "todo").await, NOTHING);
    hub.publishes("anna", []).await;
    assert_eq!(hub.count("SELECT COUNT(*) FROM tile_looks").await, 0);
}

#[tokio::test]
async fn only_a_person_on_their_own_board_looks() {
    let hub = hub().await;
    let looked = "/api/tile-news/looked";
    // What is not theirs is passed over without a word.
    hub.does("dora", "POST", looked, json!({ "tiles": ["@anna/todo", "@anna/ghost", "@nobody/todo", "mine"] })).await;
    assert_eq!(hub.count("SELECT COUNT(*) FROM tile_looks").await, 0);
    for tiles in [json!("todo"), json!(["../todo"]), json!(["@anna"]), json!(vec!["todo"; 101]), NOTHING] {
        assert_eq!(hub.refuses("anna", "POST", looked, json!({ "tiles": tiles })).await, "400 invalid_body", "{tiles}");
    }
    assert_eq!(hub.refuses("bw_anna", "POST", looked, json!({ "tiles": ["todo"] })).await, "403 token_not_allowed");

    // Carl is a page account now, for which Ben acts.
    hub.gives("todo", "carl", "edit").await;
    hub.sql("UPDATE users SET kind = 'page' WHERE id = 'carl'; INSERT INTO page_managers (account_id, manager_id, added_at) VALUES ('carl', 'ben', '')").await;
    hub.sql("UPDATE sessions SET acting_as = 'carl' WHERE user_id = 'ben'").await;
    let board = hub.does("ben", "GET", "/api/board?visit=1", NOTHING).await;
    assert_eq!((board["user"].as_str(), board["widgets"]["@anna/todo"].get("news")), (Some("carl"), None));
    assert_eq!(hub.refuses("ben", "POST", looked, json!({ "tiles": ["@anna/todo"] })).await, "409 acting_as_page");
    assert_eq!(switch(&hub, "ben", "@anna/todo", false).await, "409 acting_as_page");

    for _ in 0..119 {
        hub.does("dora", "POST", looked, json!({ "tiles": [] })).await;
    }
    assert_eq!(hub.refuses("dora", "POST", looked, json!({ "tiles": [] })).await, "429 too_many_requests");
}

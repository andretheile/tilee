//! Lists, whom a tile is shared with, and public links.

use std::time::Duration;

use serde_json::{Value, json};
use tilee_kit::live::Topic;
use tilee_kit::secrets;
use tilee_sharing::{Published, Tile};

use crate::hub::Hub;

const NOTHING: Value = Value::Null;

/// Whom `todo` is shared with, in the body of a request.
fn with(lists: &[&str], instance: Value) -> Value {
    json!({ "lists": lists.iter().map(|id| json!({ "id": id })).collect::<Vec<_>>(), "instance": instance })
}

#[tokio::test]
async fn a_list_is_its_owners_alone() {
    let hub = Hub::new().await;
    let family = hub.list("Family", &["ben", "@Carl"]).await;
    let all = hub.does("anna", "GET", "/api/lists", NOTHING).await;
    assert_eq!(
        all,
        json!({ "owned": [{ "id": family, "name": "Family", "members": [{ "handle": "ben", "name": "Ben" }, { "handle": "carl", "name": "Carl" }] }], "memberOf": [] })
    );

    // To somebody else it is as if it were not there, on every path.
    for (method, path, body) in [("PATCH", "", json!({ "name": "Mine" })), ("DELETE", "", NOTHING), ("PUT", "/members/dora", NOTHING), ("DELETE", "/members/ben", NOTHING)] {
        for list in [family.as_str(), "none"] {
            let (status, answer) = hub.asks("dora", method, &format!("/api/lists/{list}{path}"), body.clone()).await;
            assert_eq!((status, answer), (404, json!({ "error": { "code": "unknown_list", "message": "there is no such list" } })), "{method} {list}{path}");
        }
    }
    assert_eq!(hub.refuses("bw_anna", "GET", "/api/lists", NOTHING).await, "403 token_not_allowed");
    assert!(hub.told().is_empty());

    // Who is on it sees whose it is and what it shows them, and never its name.
    hub.does("anna", "PUT", "/api/shares/todo", with(&[&family], json!(false))).await;
    hub.does("anna", "PUT", "/api/shares/plan/people/ben", json!({ "access": "view" })).await;
    let of_ben = hub.does("ben", "GET", "/api/lists", NOTHING).await;
    let anna = json!({ "handle": "anna", "name": "Anna" });
    assert_eq!(
        of_ben,
        json!({ "owned": [], "memberOf": [
            { "id": null, "owner": anna, "tiles": [{ "ref": "@anna/plan", "title": "PLAN" }] },
            { "id": family, "owner": anna, "tiles": [{ "ref": "@anna/todo", "title": "TODO" }] },
        ] })
    );
}

#[tokio::test]
async fn a_list_has_a_name_of_its_own_and_a_few_members() {
    let hub = Hub::new().await;
    let family = hub.list("Family", &["ben"]).await;
    for (name, code) in [("", "invalid_body"), ("  ", "invalid_body"), ("a\nb", "invalid_body"), (&"ä".repeat(41), "invalid_body")] {
        assert_eq!(hub.refuses("anna", "POST", "/api/lists", json!({ "name": name })).await, format!("400 {code}"), "{name:?}");
    }
    assert_eq!(hub.refuses("anna", "POST", "/api/lists", json!({ "name": "family" })).await, "409 list_name_taken");
    hub.does("anna", "POST", "/api/lists", json!({ "name": "🥛".repeat(40) })).await;
    assert_eq!(hub.told(), ["anna: shares"]);

    assert_eq!(hub.does("anna", "PATCH", &format!("/api/lists/{family}"), json!({ "name": " FAMILY " })).await, json!({ "id": family, "name": "FAMILY" }));
    // Nobody on it hears of that.
    assert_eq!(hub.told(), ["anna: shares"]);
    let book = hub.list("Book club", &[]).await;
    assert_eq!(hub.refuses("anna", "PATCH", &format!("/api/lists/{book}"), json!({ "name": "Family" })).await, "409 list_name_taken");

    let members = format!("/api/lists/{family}/members");
    assert_eq!(hub.refuses("anna", "PUT", &format!("{members}/anna"), NOTHING).await, "400 own_list");
    assert_eq!(hub.refuses("anna", "PUT", &format!("{members}/nobody"), NOTHING).await, "404 unknown_user");
    hub.does("anna", "PUT", &format!("{members}/ben"), NOTHING).await;
    assert!(hub.told().is_empty(), "they were on it before");
    hub.sql(&format!(
        "WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 49)
         INSERT INTO users (id, handle, name, password, created_at) SELECT 'p' || i, 'p' || i, 'P', '', '' FROM n;
         INSERT INTO list_members (list_id, user_id, added_at) SELECT '{family}', id, '' FROM users WHERE id LIKE 'p%';"
    ))
    .await;
    assert_eq!(hub.refuses("anna", "PUT", &format!("{members}/carl"), NOTHING).await, "409 list_full");
    for n in 3..=20 {
        hub.does("anna", "POST", "/api/lists", json!({ "name": format!("List {n}") })).await;
        hub.told();
        if n == 19 {
            break;
        }
    }
    assert_eq!(hub.refuses("anna", "POST", "/api/lists", json!({ "name": "One more" })).await, "409 too_many_lists");
}

#[tokio::test]
async fn whoever_joins_or_leaves_a_list_hears_of_it() {
    let hub = Hub::new().await;
    let family = hub.list("Family", &["ben", "carl"]).await;
    hub.does("anna", "PUT", "/api/shares/todo", with(&[&family], json!(false))).await;
    assert_eq!(hub.told(), ["anna: shares", "ben: notices", "ben: shared", "carl: notices", "carl: shared", "page: page"]);

    hub.does("anna", "PUT", &format!("/api/lists/{family}/members/dora"), NOTHING).await;
    assert_eq!(hub.told(), ["anna: shares", "dora: notices", "dora: shared", "dora: shares", "page: page"]);

    // Ben leaves by himself, so his board does not say that Anna stopped.
    hub.sql("INSERT INTO shared_titles (viewer_id, owner_id, widget, title) VALUES ('ben', 'anna', 'todo', '{}'), ('carl', 'anna', 'todo', '{}')").await;
    hub.does("ben", "DELETE", &format!("/api/lists/{family}/members/ben"), NOTHING).await;
    assert_eq!(hub.told(), ["anna: shares", "ben: notices", "ben: shared", "ben: shares", "page: page"]);
    assert_eq!(hub.refuses("ben", "DELETE", &format!("/api/lists/{family}/members/ben"), NOTHING).await, "404 unknown_list");
    hub.does("anna", "DELETE", &format!("/api/lists/{family}/members/carl"), NOTHING).await;
    assert_eq!(hub.told(), ["anna: shares", "carl: notices", "carl: shared", "carl: shares", "page: page"]);
    assert_eq!(hub.count("SELECT COUNT(*) FROM shared_titles WHERE viewer_id = 'carl'").await, 1);
    assert_eq!(hub.count("SELECT COUNT(*) FROM shared_titles WHERE viewer_id = 'ben'").await, 0);
    hub.does("anna", "DELETE", &format!("/api/lists/{family}/members/nobody"), NOTHING).await;
    assert!(hub.told().is_empty());

    hub.does("anna", "DELETE", &format!("/api/lists/{family}"), NOTHING).await;
    assert_eq!(hub.told(), ["anna: shares", "dora: notices", "dora: shared", "dora: shares", "page: page"]);
    assert_eq!(hub.does("anna", "GET", "/api/shares", NOTHING).await, json!({ "widgets": {} }));
}

#[tokio::test]
async fn a_tile_is_shared_as_its_owner_says() {
    let hub = Hub::new().await;
    let family = hub.list("Family", &["ben"]).await;
    let shared = hub.does("anna", "PUT", "/api/shares/todo", json!({ "lists": [{ "id": family, "access": "edit" }], "instance": "view", "page": true })).await;
    let on_list = json!([{ "id": family, "name": "Family", "access": "edit" }]);
    assert_eq!(shared, json!({ "lists": on_list, "instance": "view", "public": null, "page": true }));
    // Everybody who is there may see it now.
    assert_eq!(hub.told(), ["anna: shares", "ben: notices", "ben: shared", "carl: notices", "carl: shared", "dora: notices", "dora: shared", "page: page"]);

    // What is left out about the page stays.
    let shared = hub.does("anna", "PUT", "/api/shares/todo", with(&[], json!(false))).await;
    assert_eq!(shared, json!({ "lists": [], "instance": false, "public": null, "page": true }));
    hub.does("anna", "PUT", "/api/shares/todo/people/carl", json!({ "access": "edit" })).await;
    let all = hub.does("anna", "GET", "/api/shares", NOTHING).await;
    let carl = json!([{ "handle": "carl", "name": "Carl", "access": "edit" }]);
    assert_eq!(all, json!({ "widgets": { "todo": { "lists": [], "persons": carl, "instance": false, "public": null, "page": true } } }));
    hub.told();
    hub.does("anna", "PUT", "/api/shares/todo", json!({ "lists": [], "instance": false, "page": false })).await;
    hub.does("anna", "DELETE", "/api/shares/todo/people/carl", NOTHING).await;
    assert!(hub.told().iter().any(|line| line == "carl: shared"));
    assert_eq!(hub.does("anna", "GET", "/api/shares", NOTHING).await, json!({ "widgets": {} }));

    let log = hub.does("anna", "GET", "/api/shares/log", NOTHING).await;
    let lines: Vec<&str> = log.as_array().unwrap().iter().map(|line| line["changeSaid"]["code"].as_str().unwrap()).collect();
    assert_eq!(
        lines,
        [
            "share.person_stopped",
            "share.page_off",
            "share.person_shared_edit",
            "share.instance_stopped",
            "share.list_stopped",
            "share.page_on",
            "share.instance_shared",
            "share.list_shared_edit"
        ]
    );
    assert_eq!((&log[4]["change"], &log[4]["widget"]), (&json!("Stopped sharing with the list Family"), &json!("todo")));
}

#[tokio::test]
async fn what_cannot_be_shared_is_refused_and_changes_nothing() {
    let hub = Hub::new().await;
    let of_ben = hub.does("ben", "POST", "/api/lists", json!({ "name": "Mine" })).await["id"].as_str().unwrap().to_owned();
    hub.told();
    let everyone = with(&[], json!("view"));
    let page = json!({ "lists": [], "instance": false, "page": true });
    for (path, body, refusal) in [
        ("Todo", &everyone, "400 invalid_widget_name"),
        ("none", &everyone, "409 not_published"),
        ("backup", &everyone, "409 owner_only"),
        ("backup", &page, "409 owner_only"),
        ("club", &everyone, "409 site_page_only"),
        ("todo", &with(&[&of_ben], json!("edit")), "404 unknown_list"),
        ("todo", &with(&[], json!(true)), "400 invalid_body"),
        ("todo", &json!({ "lists": [{ "id": "x", "name": "x" }], "instance": false }), "400 invalid_body"),
    ] {
        assert_eq!(hub.refuses("anna", "PUT", &format!("/api/shares/{path}"), body.clone()).await, refusal, "{path} {body}");
    }
    for (method, path) in [("PUT", "/api/shares/none/people/ben"), ("POST", "/api/shares/none/public-link")] {
        assert_eq!(hub.refuses("anna", method, path, json!({ "access": "view" })).await, "409 not_published");
    }
    assert_eq!(hub.refuses("anna", "PUT", "/api/shares/todo/people/anna", json!({ "access": "view" })).await, "400 own_tile");
    assert_eq!(hub.refuses("bw_anna", "PUT", "/api/shares/todo", everyone).await, "403 token_not_allowed");
    assert!(hub.told().is_empty());
    assert_eq!(hub.does("anna", "GET", "/api/shares/log", NOTHING).await, json!([]));

    // The site goes where a site may, and taking away is possible also for what is not there.
    hub.does("anna", "PUT", "/api/shares/club", page).await;
    hub.does("anna", "PUT", "/api/shares/none", with(&[], json!(false))).await;
    hub.does("anna", "DELETE", "/api/shares/none/people/nobody", NOTHING).await;
}

#[tokio::test]
async fn several_tiles_are_shared_at_once_or_none_of_them() {
    let hub = Hub::new().await;
    let many = |widgets: Value, persons: Value| json!({ "widgets": widgets, "lists": [], "persons": persons, "instance": false });
    let ben = json!([{ "handle": "ben", "access": "view" }]);
    hub.does("anna", "PUT", "/api/shares/todo/people/carl", json!({ "access": "view" })).await;
    hub.told();
    for (body, refusal) in [
        (many(json!(["todo"]), json!([])), "400 nobody"),
        (many(json!([]), ben.clone()), "400 invalid_body"),
        (many(json!(["todo", "none"]), ben.clone()), "409 not_published"),
        (many(json!(["todo", "club"]), ben.clone()), "409 site_page_only"),
        (many(json!(["todo", "plan"]), json!([{ "handle": "ben", "access": "view" }, { "handle": "nobody", "access": "view" }])), "404 unknown_user"),
    ] {
        assert_eq!(hub.refuses("anna", "POST", "/api/shares", body.clone()).await, refusal, "{body}");
    }
    assert!(hub.told().is_empty());

    // Whoever is named twice gets what they were named with last.
    let twice = json!([{ "handle": "ben", "access": "view" }, { "handle": "@ben@tilee.example", "access": "edit" }]);
    let shared = hub.does("anna", "POST", "/api/shares", many(json!(["todo", "plan", "todo"]), twice)).await;
    let of = |tile: &str| shared["widgets"][tile]["persons"].as_array().unwrap().iter().map(|person| format!("{}: {}", person["handle"], person["access"])).collect::<Vec<_>>();
    assert_eq!((of("todo"), of("plan")), (vec!["\"ben\": \"edit\"".to_owned(), "\"carl\": \"view\"".into()], vec!["\"ben\": \"edit\"".to_owned()]));
    assert_eq!(hub.told(), ["anna: shares", "ben: notices", "ben: shared", "carl: notices", "carl: shared", "page: page"]);
}

#[tokio::test]
async fn a_public_link_ends_with_the_next_one() {
    let hub = Hub::new().await;
    let (status, made) = hub.asks("anna", "POST", "/api/shares/todo/public-link", NOTHING).await;
    let url = made["url"].as_str().unwrap().to_owned();
    let token = url.strip_prefix("https://tilee.example/p/").unwrap();
    assert_eq!(status, 201);
    let shared = hub.does("anna", "GET", "/api/shares", NOTHING).await;
    assert_eq!(shared["widgets"]["todo"]["public"]["url"], url, "it can be copied again");
    hub.told();

    hub.opens("link", Topic::Link(secrets::hash(token).into()));
    let next = hub.does("anna", "POST", "/api/shares/todo/public-link", NOTHING).await["url"].as_str().unwrap().to_owned();
    assert_eq!(hub.told(), ["anna: shares", "link: over"]);
    hub.opens("next", Topic::Link(secrets::hash(next.rsplit('/').next().unwrap()).into()));
    hub.does("anna", "DELETE", "/api/shares/todo/public-link", NOTHING).await;
    assert_eq!(hub.told(), ["anna: shares", "next: over"]);
    hub.does("anna", "DELETE", "/api/shares/todo/public-link", NOTHING).await;
    assert!(hub.told().is_empty());
}

#[tokio::test]
async fn a_tile_that_left_the_board_is_shared_with_nobody() {
    let hub = Hub::new().await;
    hub.does("anna", "PUT", "/api/shares/todo/people/ben", json!({ "access": "view" })).await;
    let link = hub.does("anna", "POST", "/api/shares/todo/public-link", NOTHING).await["url"].as_str().unwrap().to_owned();
    hub.opens("link", Topic::Link(secrets::hash(link.rsplit('/').next().unwrap()).into()));
    hub.told();
    // Nothing else is shared than before, and the next change finds that the tile is gone.
    hub.publishes("anna", [("plan", Tile::default())]);
    hub.does("anna", "PUT", "/api/shares/plan/people/carl", json!({ "access": "view" })).await;
    assert_eq!(hub.told(), ["anna: shares", "ben: notices", "ben: shared", "carl: notices", "carl: shared", "link: over", "page: page"]);
    let log = hub.does("anna", "GET", "/api/shares/log", NOTHING).await;
    assert_eq!((&log[0]["changeSaid"]["code"], &log[0]["widget"]), (&json!("share.unpublished"), &json!("todo")));
    // A later tile of that name begins with nobody.
    hub.publishes("anna", [("plan", Tile::default()), ("todo", Tile::default())]);
    assert!(hub.does("anna", "GET", "/api/shares", NOTHING).await["widgets"]["todo"].is_null());
}

#[tokio::test]
async fn whoever_guesses_handles_learns_nothing() {
    let hub = Hub::new().await;
    let share = |handle: &str| format!("/api/shares/todo/people/{handle}");
    let look = json!({ "access": "view" });
    hub.does("anna", "PUT", &share("ben"), look.clone()).await;
    let (status, elsewhere) = hub.asks("anna", "PUT", &share("mia@other.example"), look.clone()).await;
    assert_eq!((status, &elsewhere["error"]["code"]), (404, &json!("other_server")));
    assert_eq!(elsewhere["error"]["message"], "\"mia@other.example\" is on another server; only somebody with an account on tilee.example can be named");
    // A tile that is not there is refused first, and whoever takes a share away is told nothing: none of that counts.
    for _ in 0..40 {
        assert_eq!(hub.refuses("anna", "PUT", "/api/shares/none/people/who", look.clone()).await, "409 not_published");
        hub.does("anna", "DELETE", &share("who"), NOTHING).await;
    }
    for n in 0..30 {
        let (status, answer) = hub.asks("anna", "PUT", &share(&format!("who{n}")), look.clone()).await;
        assert_eq!((status, &answer["error"]["message"]), (404, &json!(format!("there is no user \"who{n}\""))));
    }
    // From now on somebody who is there is refused as is somebody who is not, on every way.
    let family = hub.list("Family", &[]).await;
    for handle in ["carl", "who"] {
        assert_eq!(hub.refuses("anna", "PUT", &share(handle), look.clone()).await, "429 too_many_handles");
        assert_eq!(hub.refuses("anna", "PUT", &format!("/api/lists/{family}/members/{handle}"), NOTHING).await, "429 too_many_handles");
        let many = json!({ "widgets": ["todo"], "lists": [], "persons": [{ "handle": handle, "access": "view" }], "instance": false });
        assert_eq!(hub.refuses("anna", "POST", "/api/shares", many).await, "429 too_many_handles");
    }
    hub.does("anna", "PUT", &share("ben"), json!({ "access": "edit" })).await;
    hub.later(Duration::from_secs(60 * 60));
    hub.does("anna", "PUT", &share("carl"), look).await;
}

#[tokio::test]
async fn an_agent_is_told_how_many_people_and_never_who() {
    let hub = Hub::new().await;
    let family = hub.list("Family", &["ben"]).await;
    hub.does("anna", "PUT", "/api/shares/todo", json!({ "lists": [{ "id": family, "access": "edit" }], "instance": "edit", "page": true })).await;
    hub.does("anna", "PUT", "/api/shares/todo/people/ben", json!({ "access": "edit" })).await;
    hub.does("anna", "PUT", "/api/shares/todo/people/carl", json!({ "access": "view" })).await;
    hub.does("anna", "POST", "/api/shares/plan/public-link", NOTHING).await;
    *hub.others.pushed.lock().unwrap() = vec!["plan".into(), "weather".into()];
    assert_eq!(
        hub.does("bw_anna", "GET", "/api/workspace/shares", NOTHING).await,
        json!({ "widgets": {
            "todo": { "lists": ["Family", "2 people by name"], "instance": true, "public": false, "page": true, "edit": ["Family", "1 person by name", "instance"] },
            "plan": { "lists": [], "instance": false, "public": true, "page": false, "edit": [], "push": true },
            "weather": { "lists": [], "instance": false, "public": false, "page": false, "edit": [], "push": true },
        } })
    );
}

#[tokio::test]
async fn a_person_looks_from_when_others_may_change_a_tile() {
    let hub = Hub::new().await;
    let looks = "SELECT COUNT(*) FROM tile_looks";
    hub.does("anna", "PUT", "/api/shares/todo/people/ben", json!({ "access": "view" })).await;
    assert_eq!(hub.count(looks).await, 0);
    hub.does("anna", "PUT", "/api/shares/todo/people/ben", json!({ "access": "edit" })).await;
    assert_eq!(hub.count("SELECT COUNT(*) FROM tile_looks WHERE person_id = 'anna' AND owner_id = 'anna' AND widget = 'todo'").await, 1);
    hub.sql("INSERT INTO tile_looks (person_id, owner_id, widget, looked_at) VALUES ('ben', 'anna', 'todo', '')").await;
    hub.does("anna", "DELETE", "/api/shares/todo/people/ben", NOTHING).await;
    assert_eq!(hub.count(looks).await, 0);
}

#[tokio::test]
async fn a_tile_that_leaves_the_board_while_it_is_shared_is_shared_with_nobody() {
    let hub = Hub::new().await;
    let without_it = Published { is_there: true, tiles: [("plan".to_owned(), Tile::default())].into() };
    // Whoever listens is told of both.
    hub.closes_all_pages();
    *hub.others.meanwhile.lock().unwrap() = Some(("anna", without_it.into()));
    let shared = hub.does("anna", "PUT", "/api/shares/todo/people/ben", json!({ "access": "view" })).await;
    assert_eq!(shared, json!({ "lists": [], "instance": false, "public": null, "page": false }));
    assert_eq!(hub.does("ben", "GET", "/api/lists", NOTHING).await["memberOf"], json!([]));
}

#[tokio::test]
async fn a_board_that_is_not_there_ends_nothing() {
    let hub = Hub::new().await;
    let family = hub.list("Family", &["ben"]).await;
    hub.does("anna", "PUT", "/api/shares/todo", with(&[&family], json!(false))).await;
    hub.has_no_board("anna");
    hub.does("anna", "PUT", &format!("/api/lists/{family}/members/carl"), NOTHING).await;
    assert_eq!(hub.does("anna", "GET", "/api/shares", NOTHING).await["widgets"]["todo"]["lists"][0]["name"], "Family");
}

#[tokio::test]
async fn the_monitoring_is_told_that_something_is_shared_and_never_what() {
    let hub = Hub::new().await;
    let family = hub.list("Family", &["ben"]).await;
    hub.does("anna", "PUT", "/api/shares/todo", json!({ "lists": [{ "id": family }], "instance": "view", "page": true })).await;
    hub.does("anna", "PUT", "/api/shares/todo/people/ben", json!({ "access": "edit" })).await;
    // What somebody may do with it is another right, and no other share.
    hub.does("anna", "PUT", "/api/shares/todo/people/ben", json!({ "access": "view" })).await;
    hub.does("anna", "POST", "/api/shares/todo/public-link", NOTHING).await;
    hub.publishes("anna", []);
    hub.does("anna", "DELETE", &format!("/api/lists/{family}"), NOTHING).await;
    assert_eq!(
        hub.happened(),
        ["tile.shared list", "tile.shared everyone", "tile.shared page", "tile.shared person", "tile.shared link", "tile.unshared list", "tile.unshared all"]
    );
}

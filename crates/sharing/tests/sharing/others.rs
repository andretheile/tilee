//! What others share with somebody: the list, what a tile holds, their board, and what their pages hear.

use serde_json::{Value, json};
use tilee_boards::TileId;
use tilee_kit::live::Topic;
use tilee_kit::secrets;
use tilee_tiles::ShownAnew;

use crate::hub::{Hub, page, poll};

const NOTHING: Value = Value::Null;

/// The tiles that others share with somebody, each with how and for what.
async fn has(hub: &Hub, who: &str) -> Vec<String> {
    let all = hub.does(who, "GET", "/api/shared", NOTHING).await;
    let told = |tile: &Value| format!("{} {} {}", tile["ref"].as_str().unwrap(), tile["via"], tile["access"].as_str().unwrap());
    all["widgets"].as_array().unwrap().iter().map(told).collect()
}

async fn reads(hub: &Hub, who: &str, tile: &str) -> (u16, Value) {
    hub.asks(who, "GET", &format!("/api/shared/{tile}/data"), NOTHING).await
}

fn nothing_there() -> (u16, Value) {
    (404, json!({ "error": { "code": "not_found", "message": "this widget is not shared with you" } }))
}

/// What is wrong with a board, as it says it.
fn problems(board: &Value) -> Vec<&Value> {
    board["problems"].as_array().unwrap().iter().filter(|problem| problem["file"] == "board.json").collect()
}

#[tokio::test]
async fn a_person_has_a_list_of_what_others_share() {
    let hub = Hub::new().await;
    hub.publishes("carl", [("zoo", page("Zoo")), ("ark", json!({ "version": 1, "title": "Ark", "de": { "title": "Zum Schiff" } }))]).await;
    let family = hub.list("Family", &["ben"]).await;
    hub.does("anna", "PUT", "/api/shares/todo", json!({ "lists": [{ "id": family }], "instance": "edit" })).await;
    hub.gives("plan", "ben", "view").await;
    hub.gives("todo", "ben", "view").await;
    for tile in ["zoo", "ark"] {
        hub.does("carl", "PUT", &format!("/api/shares/{tile}/people/ben"), json!({ "access": "view" })).await;
    }
    // By whose they are, and then by their titles in the person's language.
    let of_anna = [r#"@anna/plan ["person"] view"#, r#"@anna/todo ["person","list","instance"] edit"#];
    assert_eq!(has(&hub, "ben").await, [of_anna[0], of_anna[1], r#"@carl/ark ["person"] view"#, r#"@carl/zoo ["person"] view"#]);
    hub.sql("UPDATE users SET language = 'de' WHERE id = 'ben'").await;
    assert_eq!(has(&hub, "ben").await, [of_anna[0], of_anna[1], r#"@carl/zoo ["person"] view"#, r#"@carl/ark ["person"] view"#]);
    assert_eq!(has(&hub, "dora").await, [r#"@anna/todo ["instance"] edit"#]);
    // Nobody shares anything with themself.
    assert!(has(&hub, "anna").await.is_empty());

    let all = hub.does("ben", "GET", "/api/shared", NOTHING).await;
    let (plan, url) = (&all["widgets"][0], all["widgets"][0]["url"].as_str().unwrap());
    assert!(url.contains("/s/"), "{url}");
    let manifest = json!({ "version": 1, "title": "PLAN", "size": { "w": 4, "h": 3 }, "dataVersion": 1 });
    let anna = json!({ "handle": "anna", "name": "Anna" });
    let mut expected = json!({ "ref": "@anna/plan", "owner": anna, "name": "plan", "manifest": manifest, "revision": plan["revision"], "via": ["person"], "access": "view" });
    // The same for an agent, without where a page finds it.
    let for_agent = hub.does("bw_ben", "GET", "/api/workspace/shared-with-me", NOTHING).await;
    assert_eq!(for_agent["widgets"][0], expected);
    expected["url"] = url.into();
    assert_eq!(*plan, expected);
    assert_eq!(hub.refuses("bw_ben", "GET", "/api/shared", NOTHING).await, "403 token_not_allowed");
    assert_eq!(hub.refuses("ben", "GET", "/api/workspace/shared-with-me", NOTHING).await, "403 token_required");
}

#[tokio::test]
async fn how_a_tile_is_made_is_its_owners() {
    let hub = Hub::empty().await;
    let made = json!({ "version": 1, "title": "Rates", "refresh": { "command": "./rates.mjs --key SECRET", "every": "1h" }, "de": { "title": "Kurse" }, "takes": "a file" });
    hub.publishes("anna", [("rates", made)]).await;
    hub.gives("rates", "ben", "edit").await;
    hub.works_on("ben", [], &["@anna/rates"]).await;
    let manifest = json!({ "version": 1, "title": "Rates", "size": { "w": 4, "h": 3 }, "dataVersion": 1, "de": { "title": "Kurse" } });
    assert_eq!(hub.does("ben", "GET", "/api/shared", NOTHING).await["widgets"][0]["manifest"], manifest);
    assert_eq!(hub.board("ben").await["widgets"]["@anna/rates"]["manifest"], manifest);
}

#[tokio::test]
async fn whoever_may_look_reads_and_whoever_may_change_writes() {
    let hub = Hub::new().await;
    hub.does("anna", "PUT", "/api/data/todo", json!({ "items": ["Milk"] })).await;
    hub.gives("todo", "ben", "view").await;
    let (status, held) = reads(&hub, "ben", "anna/todo").await;
    assert_eq!((status, &held["data"], &held["by"]), (200, &json!({ "items": ["Milk"] }), &json!({ "id": "anna", "name": "Anna" })));
    let of_ben = "/api/shared/anna/todo/data";
    let (status, refused) = hub.asks("ben", "PUT", of_ben, json!({ "items": [] })).await;
    assert_eq!((status, refused["error"]["code"].as_str().unwrap()), (403, "read_only"));
    assert_eq!(refused["error"]["message"], "Anna shares this widget with you to view, not to change");

    hub.gives("todo", "ben", "edit").await;
    let stored = hub.does("ben", "PUT", of_ben, json!({ "items": ["Milk", "Tea"] })).await;
    assert_eq!(stored["by"], json!({ "id": "ben", "name": "Ben" }));
    assert_eq!(hub.does("anna", "GET", "/api/data/todo", NOTHING).await, json!({ "data": { "items": ["Milk", "Tea"] }, "updatedAt": stored["updatedAt"], "by": stored["by"] }));
    // Whoever changed it from what is no longer there is told what is.
    let (status, changed) = hub.asks("ben", "PUT", &format!("{of_ben}?base={}", held["updatedAt"].as_str().unwrap()), json!({})).await;
    assert_eq!((status, &changed["error"]["code"], &changed["data"]), (409, &json!("changed"), &json!({ "items": ["Milk", "Tea"] })));
    hub.does("ben", "PUT", &format!("{of_ben}?base={}", stored["updatedAt"].as_str().unwrap()), json!({ "items": [] })).await;

    // Their assistant in a chat does what they may, in their name; a routine and a builder do nothing there.
    assert_eq!(hub.does("br_ben_chat", "PUT", of_ben, json!({ "items": ["Rice"] })).await["by"]["id"], "ben");
    for run in ["br_ben_routine", "br_ben_builder", "bw_ben"] {
        assert_eq!(hub.refuses(run, "PUT", of_ben, json!({})).await, "403 token_not_allowed", "{run}");
        assert_eq!(hub.refuses(run, "GET", of_ben, NOTHING).await, "403 token_not_allowed", "{run}");
    }
}

#[tokio::test]
async fn whoever_may_change_it_undoes_what_their_own_assistant_did_there() {
    let hub = Hub::new().await;
    hub.gives("todo", "ben", "edit").await;
    hub.gives("todo", "carl", "edit").await;
    hub.gives("todo", "dora", "view").await;
    let (data, undo) = ("/api/shared/anna/todo/data", "/api/shared/anna/todo/contents/undo");
    hub.does("anna", "PUT", "/api/data/todo", json!({ "items": ["Milk"] })).await;
    hub.does("br_ben_chat", "PUT", data, json!({ "items": ["Milk", "Rice"] })).await;
    let run = json!({ "run": "chat" });
    // It is not another one's to undo, and it is undone by a person.
    for (who, refused) in [("carl", "404 not_kept"), ("dora", "403 read_only"), ("anna", "404 not_found"), ("br_ben_chat", "403 token_not_allowed")] {
        assert_eq!(hub.refuses(who, "POST", undo, run.clone()).await, refused, "{who}");
    }
    assert_eq!(hub.refuses("ben", "POST", "/api/shared/anna/plan/contents/undo", run.clone()).await, "404 not_found");
    let back = hub.does("ben", "POST", undo, run.clone()).await;
    assert_eq!(back["by"], json!({ "id": "ben", "name": "Ben" }));
    let held = reads(&hub, "ben", "anna/todo").await.1;
    assert_eq!((&held["data"], &held["updatedAt"]), (&json!({ "items": ["Milk"] }), &back["updatedAt"]));
    // Not over what somebody did since.
    hub.does("br_ben_chat", "PUT", data, json!({ "items": ["Tea"] })).await;
    hub.does("anna", "PUT", "/api/data/todo", json!({ "items": ["Salt"] })).await;
    assert_eq!(hub.refuses("ben", "POST", undo, run).await, "409 changed");
}

#[tokio::test]
async fn nothing_but_what_it_holds_can_be_changed() {
    let hub = Hub::new().await;
    hub.gives("todo", "ben", "edit").await;
    for (method, path) in [
        ("POST", "/api/shared"),
        ("PUT", "/api/shared/anna"),
        ("PUT", "/api/shared/anna/todo"),
        ("DELETE", "/api/shared/anna/todo"),
        ("POST", "/api/shared/anna/todo/data"),
        ("PATCH", "/api/shared/anna/todo/data"),
        ("DELETE", "/api/shared/anna/todo/data"),
        ("PUT", "/api/shared/anna/todo/layout/first"),
    ] {
        assert_eq!(hub.refuses("ben", method, path, json!({})).await, "405 read_only", "{method} {path}");
    }
    assert_eq!(hub.refuses("ben", "GET", "/api/shared/anna/todo", NOTHING).await, "404 not_found");
}

#[tokio::test]
async fn why_a_tile_is_not_there_is_never_said() {
    let hub = Hub::new().await;
    let family = hub.list("Family", &["ben"]).await;
    hub.does("anna", "PUT", "/api/shares/todo", json!({ "lists": [{ "id": family, "access": "edit" }], "instance": false })).await;
    hub.works_on("anna", [("todo", page("TODO")), ("draft", page("Draft"))], &[]).await;
    let cases = [
        ("carl", "anna/todo"),
        ("ben", "anna/plan"),
        ("ben", "anna/ghost"),
        ("ben", "nobody/todo"),
        ("ben", "anna/draft"),
        ("anna", "anna/todo"),
        ("ben", "Anna/todo"),
        ("ben", "anna/To-Do"),
        ("ben", "anna/%2E%2Fsecret"),
    ];
    for (who, tile) in cases {
        assert_eq!(reads(&hub, who, tile).await, nothing_there(), "{who} {tile}");
        let writes = hub.asks(who, "PUT", &format!("/api/shared/{tile}/data"), json!({})).await;
        assert_eq!(writes, nothing_there(), "{who} {tile}");
    }
    hub.does("ben", "PUT", "/api/shared/anna/todo/data", json!({})).await;
    hub.suspends("anna", true).await;
    assert_eq!(reads(&hub, "ben", "anna/todo").await, nothing_there());
    assert!(has(&hub, "ben").await.is_empty());
}

#[tokio::test]
async fn whoever_has_a_tile_hears_what_it_holds_and_nobody_else() {
    let hub = Hub::new().await;
    hub.gives("todo", "ben", "view").await;
    let link = hub.does("anna", "POST", "/api/shares/todo/public-link", NOTHING).await["url"].as_str().unwrap().to_owned();
    hub.opens("link", Topic::Link(secrets::hash(link.rsplit('/').next().unwrap()).into()));
    hub.told();
    let at = hub.does("anna", "PUT", "/api/data/todo", json!({ "b": 1, "a": 2 })).await["updatedAt"].as_str().unwrap().to_owned();
    let anna = r#"{"id":"anna","name":"Anna"}"#;
    assert_eq!(
        hub.told(),
        [
            format!(r#"anna: data {{"name":"todo","data":{{"b":1,"a":2}},"updatedAt":"{at}","by":{anna}}}"#),
            format!(r#"ben: shared-data {{"ref":"@anna/todo","data":{{"b":1,"a":2}},"updatedAt":"{at}","by":{anna}}}"#),
            // A link never says whose the tile is, nor who changed it.
            format!(r#"link: data {{"data":{{"b":1,"a":2}},"updatedAt":"{at}","by":null}}"#),
        ]
    );
    hub.does("anna", "PUT", "/api/data/plan", json!({ "secret": true })).await;
    assert!(hub.told().iter().all(|line| line.starts_with("anna: ")));

    // Of a tile that somebody has from the owner's page alone they are not told who changes it.
    hub.sql("INSERT INTO pages (user_id, enabled, about, indexing, background, listed, updated_at) VALUES ('anna', 1, '', 0, 0, 0, '')").await;
    hub.does("anna", "PUT", "/api/shares/todo", json!({ "lists": [], "instance": false, "page": true })).await;
    hub.told();
    hub.does("anna", "PUT", "/api/data/todo", json!({})).await;
    let told = hub.told();
    let by = |who: &str| told.iter().find(|line| line.starts_with(&format!("{who}: shared-data"))).unwrap().rsplit("\"by\":").next().unwrap();
    assert_eq!((by("ben"), by("carl"), by("dora")), (&*format!("{anna}}}"), "null}", "null}"));

    hub.does("anna", "DELETE", "/api/shares/todo/people/ben", NOTHING).await;
    hub.does("anna", "PUT", "/api/shares/todo", json!({ "lists": [], "instance": false, "page": false })).await;
    hub.told();
    hub.does("anna", "PUT", "/api/data/todo", json!({ "secret": true })).await;
    assert!(hub.told().iter().all(|line| line.starts_with("anna: ") || line.starts_with("link: ")));
}

#[tokio::test]
async fn whoever_has_a_tile_hears_when_it_looks_different() {
    let hub = Hub::empty().await;
    let todo = |title: &str, page: &str, more: Value| {
        let mut tile = json!({ "version": 1, "title": title, "page": page });
        tile.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        [("todo", tile), ("plan", json!({ "version": 1, "title": "PLAN" }))]
    };
    hub.publishes("anna", todo("TODO", "one", json!({}))).await;
    hub.gives("todo", "ben", "view").await;
    hub.gives("plan", "carl", "view").await;
    let link = hub.does("anna", "POST", "/api/shares/todo/public-link", NOTHING).await["url"].as_str().unwrap().to_owned();
    hub.opens("link", Topic::Link(secrets::hash(link.rsplit('/').next().unwrap()).into()));
    hub.told();
    let told = || hub.told().into_iter().filter(|line| !line.starts_with("anna: ")).collect::<Vec<_>>();

    // Another page. What was given to the tile counts in its revision.
    let revision = async || hub.does("ben", "GET", "/api/shared", NOTHING).await["widgets"][0]["revision"].as_str().unwrap().to_owned();
    hub.publishes("anna", todo("TODO", "two", json!({}))).await;
    assert_eq!(told()[0], format!(r#"ben: shared-widget {{"ref":"@anna/todo","revision":"{}"}}"#, revision().await));
    let bare = revision().await;
    hub.sql(
        "INSERT INTO given_files (id, user_id, kind, name, size, picture, type, width, height, frames, widget, pic_key, created_at)
         VALUES ('one', 'anna', 'widget', 'one.png', 1, 1, 'image/png', 1, 1, 1, 'todo', 'cover', 0)",
    )
    .await;
    assert_ne!(revision().await, bare);
    hub.publishes("anna", todo("TODO", "one", json!({}))).await;
    hub.told();
    hub.publishes("anna", todo("TODO", "two", json!({}))).await;
    let shown = async || {
        let revision = revision().await;
        [format!(r#"ben: shared-widget {{"ref":"@anna/todo","revision":"{revision}"}}"#), format!(r#"link: widget {{"revision":"{revision}"}}"#)]
    };
    let before = shown().await;
    assert_eq!(told(), [&*before[0], &*before[1], "page: page"]);
    // Another picture, on the same board.
    hub.sql("UPDATE given_files SET id = 'two'").await;
    let shown = shown().await;
    assert_ne!(shown, before);
    let shown_anew = async |name: &str| {
        hub.kit.tell(&ShownAnew(TileId { owner: "anna".into(), name: name.to_owned().try_into().unwrap() }));
        hub.settles().await;
        told()
    };
    assert_eq!(shown_anew("todo").await, shown);
    // The draft is its owner's alone.
    assert!(shown_anew("draft").await.is_empty());
    hub.sends("anna", "draft", todo("TODO", "three", json!({})), &[]).await;
    assert!(told().is_empty());

    // It says something else of itself; when it has another name, so has what waits for them.
    hub.publishes("anna", todo("TODO", "two", json!({ "size": { "w": 6, "h": 3 } }))).await;
    assert_eq!(told(), ["ben: shared", &shown[1], "page: page"]);
    hub.publishes("anna", todo("TODO", "two", json!({ "de": { "title": "Aufgaben" } }))).await;
    assert_eq!(told(), ["ben: notices", "ben: shared", &shown[1], "page: page"]);
    hub.publishes("anna", todo("TODO", "two", json!({ "de": { "title": "Aufgaben" } }))).await;
    assert_eq!(told(), ["page: page"]);

    hub.publishes("anna", [("plan", page("PLAN"))]).await;
    assert_eq!(told(), ["ben: notices", "ben: shared", "link: over", "page: page"]);
}

#[tokio::test]
async fn whoever_leaves_ends_what_is_shared_with_them_alone() {
    let hub = Hub::new().await;
    let family = hub.list("Family", &["ben"]).await;
    hub.does("anna", "PUT", "/api/shares/plan", json!({ "lists": [{ "id": family }], "instance": false })).await;
    for (tile, who) in [("todo", "ben"), ("plan", "ben"), ("todo", "carl")] {
        hub.gives(tile, who, "view").await;
    }
    hub.works_on("ben", [], &["@anna/todo"]).await;
    hub.board("ben").await;
    assert_eq!(hub.does("ben", "DELETE", "/api/shared/anna", NOTHING).await, json!({ "ok": true }));
    assert_eq!(hub.told(), ["anna: shares", "ben: notices", "ben: shared", "ben: shares", "page: page"]);
    assert_eq!(has(&hub, "ben").await, [r#"@anna/plan ["list"] view"#]);
    assert_eq!(has(&hub, "carl").await, [r#"@anna/todo ["person"] view"#]);
    // It does not say that Anna stopped.
    assert_eq!(hub.board("ben").await.get("ended"), None);
    assert!(hub.does("anna", "GET", "/api/shares/log", NOTHING).await[0]["change"].as_str().unwrap().contains("no longer wants to see"));
    for nobody in ["carl", "nobody", "ben", "anna"] {
        assert_eq!(hub.does("ben", "DELETE", &format!("/api/shared/{nobody}"), NOTHING).await, json!({ "ok": true }), "{nobody}");
    }
    assert!(hub.told().is_empty());
    assert_eq!(hub.refuses("bw_carl", "DELETE", "/api/shared/anna", NOTHING).await, "403 token_not_allowed");
}

#[tokio::test]
async fn a_board_shows_the_tiles_of_others_that_its_person_has() {
    let hub = Hub::new().await;
    let on_board = ["@anna/todo", "@anna/plan", "@carl/todo", "@ben/mine", "@anna/ghost", "@nobody/todo", "@anna@other.example/todo"];
    hub.works_on("ben", [("mine", page("Mine"))], &on_board).await;
    hub.gives("todo", "ben", "view").await;
    let board = hub.board("ben").await;
    let todo = &board["widgets"]["@anna/todo"];
    assert!(todo["url"].as_str().unwrap().contains("/s/"));
    assert_eq!(
        *todo,
        json!({
            "manifest": { "version": 1, "title": "TODO", "size": { "w": 4, "h": 3 }, "dataVersion": 1 },
            "revision": todo["revision"],
            "url": todo["url"],
            "shared": { "owner": { "handle": "anna", "name": "Anna" }, "via": ["person"], "access": "view" },
            "news": { "on": true },
        })
    );
    assert_eq!(board["widgets"].as_object().unwrap().keys().collect::<Vec<_>>(), ["@anna/todo", "mine"]);
    // Whether there is such an account or tile is not said.
    let problem = |message: String, said: Value| json!({ "level": "warning", "file": "board.json", "message": message, "messageSaid": said });
    let missing = |tile: &str| problem(format!("{tile} is not shared with you"), json!({ "code": "problem.not_shared", "values": { "ref": tile } }));
    let own = r#"@ben/mine is your own widget: write "mine" instead"#.to_owned();
    let expected = [
        missing("@anna/plan"),
        missing("@carl/todo"),
        problem(own, json!({ "code": "problem.own_ref", "values": { "ref": "@ben/mine", "name": "mine" } })),
        missing("@anna/ghost"),
        missing("@nobody/todo"),
        missing("@anna@other.example/todo"),
    ];
    assert_eq!(problems(&board), expected.iter().collect::<Vec<_>>());
    assert_eq!(board.get("ended"), None);
    // Whoever builds the board is told the same.
    assert_eq!(problems(&hub.does("bw_ben", "GET", "/api/check", NOTHING).await), expected.iter().collect::<Vec<_>>());
    // What is published of it has none of them.
    let published = hub.does("ben", "GET", "/api/board?view=published", NOTHING).await;
    assert_eq!(published["widgets"], json!({}));
}

#[tokio::test]
async fn a_board_says_who_stopped_sharing_and_nothing_of_what_came_after() {
    let hub = Hub::empty().await;
    let todo = |title: &str| [("todo", json!({ "version": 1, "title": title, "de": { "title": "Aufgaben" } }))];
    hub.publishes("anna", todo("To-do")).await;
    hub.works_on("ben", [], &["@anna/todo"]).await;
    // One that the board never showed is none that ended.
    hub.gives("todo", "ben", "view").await;
    hub.does("anna", "DELETE", "/api/shares/todo/people/ben", NOTHING).await;
    assert_eq!(hub.board("ben").await.get("ended"), None);

    hub.gives("todo", "ben", "view").await;
    assert_eq!(hub.board("ben").await.get("ended"), None);
    hub.does("anna", "DELETE", "/api/shares/todo/people/ben", NOTHING).await;
    let ended = json!({ "@anna/todo": { "owner": { "handle": "anna", "name": "Anna" }, "title": { "title": "To-do", "de": { "title": "Aufgaben" } } } });
    assert_eq!(hub.board("ben").await["ended"], ended);
    hub.publishes("anna", todo("A surprise for Ben")).await;
    let later = hub.board("ben").await;
    assert_eq!(later["ended"], ended);
    assert!(!later.to_string().contains("surprise"));

    // It reads the same whatever ended it.
    hub.publishes("anna", todo("To-do")).await;
    hub.gives("todo", "ben", "view").await;
    hub.board("ben").await;
    hub.suspends("anna", true).await;
    assert_eq!(hub.board("ben").await["ended"], ended);
    hub.suspends("anna", false).await;
    assert_eq!(hub.board("ben").await.get("ended"), None);
    hub.publishes("anna", []).await;
    assert_eq!(hub.board("ben").await["ended"], ended);

    // To look at the other view forgets nothing. Off the board the title goes, and is not there when the tile comes back.
    hub.does("ben", "GET", "/api/board?view=published", NOTHING).await;
    assert_eq!(hub.board("ben").await["ended"], ended);
    hub.works_on("ben", [], &[]).await;
    hub.board("ben").await;
    hub.works_on("ben", [], &["@anna/todo"]).await;
    assert_eq!(hub.board("ben").await.get("ended"), None);
}

#[tokio::test]
async fn another_site_is_shown_once_its_owner_allows_its_host() {
    let hub = Hub::empty().await;
    let radio = |host: &str| json!({ "version": 1, "title": "Radio", "kind": "embed", "embed": { "url": format!("https://{host}/live") } });
    hub.publishes("anna", [("radio", radio("radio.example")), ("news", radio("news.example"))]).await;
    for tile in ["radio", "news"] {
        hub.gives(tile, "ben", "view").await;
    }
    hub.works_on("ben", [], &["@anna/radio"]).await;
    assert_eq!(hub.board("ben").await["widgets"], json!({}));
    assert!(has(&hub, "ben").await.is_empty());

    hub.sql("INSERT INTO embed_hosts (user_id, host, added_at) VALUES ('anna', 'radio.example', '')").await;
    let board = hub.board("ben").await;
    let shown = &board["widgets"]["@anna/radio"];
    assert_eq!((&shown["url"], &shown["embed"]), (&json!("https://radio.example/live"), &json!({ "url": "https://radio.example/live", "host": "radio.example", "allowed": true })));
    // There is nothing in it that somebody could change.
    assert_eq!(shown.get("news"), None);
    assert_eq!(board["frameHosts"], json!(["radio.example"]));
    // Their page may show what is only shared with them, which it does where it lists that; and nobody else's may.
    hub.sql("INSERT INTO embed_hosts (user_id, host, added_at) VALUES ('anna', 'news.example', '')").await;
    assert_eq!(hub.board("ben").await["frameHosts"], json!(["news.example", "radio.example"]));
    assert_eq!(hub.board("carl").await["frameHosts"], json!([]));
    assert_eq!(hub.does("ben", "GET", "/api/shared", NOTHING).await["widgets"][0]["url"], "https://news.example/live");
}

#[tokio::test]
async fn a_site_is_shown_where_everybody_finds_it() {
    let hub = Hub::new().await;
    hub.sql("INSERT INTO pages (user_id, enabled, about, indexing, background, listed, updated_at) VALUES ('anna', 1, '', 0, 0, 0, '')").await;
    hub.does("anna", "PUT", "/api/shares/club", json!({ "lists": [], "instance": false, "page": true })).await;
    hub.works_on("ben", [], &["@anna/club"]).await;
    let club = async || hub.board("ben").await["widgets"]["@anna/club"].clone();
    let is_nowhere = club().await;
    assert_eq!((&is_nowhere["url"], &is_nowhere["site"]), (&json!(""), &json!({ "name": "club", "public": null })));
    let site = json!({ "version": 1, "commit": "abc1234", "hash": "a".repeat(64), "site": r#"{"version":1,"title":"Club"}"#, "files": [{ "path": "index.html", "size": 3 }] });
    hub.is_given("bw_anna", "/api/workspace/sites/published/club", format!("{site}\n<p>")).await;
    let club = club().await;
    let url = format!("{}/sites/anna/club/", hub.kit.settings.tiles);
    assert_eq!((&club["url"], &club["site"], &club["shared"]["via"]), (&json!(url), &json!({ "name": "club", "public": url }), &json!(["page"])));
    assert_ne!(club["revision"], is_nowhere["revision"]);
    // What is on somebody's page is not shared with those who look at it.
    assert!(has(&hub, "ben").await.is_empty());
}

#[tokio::test]
async fn a_board_says_which_tiles_know_their_people() {
    let hub = Hub::new().await;
    let poll_of_mira = json!({ "version": 1, "title": "Poll", "people": true, "from": { "entry": "gi_product_poll", "version": 1, "by": "Mira" } });
    hub.publishes("anna", [("poll", poll()), ("taken", poll_of_mira), ("todo", page("TODO"))]).await;
    hub.works_on("anna", [("poll", poll()), ("todo", page("TODO"))], &[]).await;
    hub.works_on("ben", [], &["@anna/poll"]).await;
    hub.gives("poll", "ben", "view").await;
    hub.gives("poll", "carl", "view").await;
    // It can be switched on, by its owner alone.
    let of_anna = hub.board("anna").await;
    assert_eq!((&of_anna["widgets"]["poll"]["peopleOffer"], of_anna["widgets"]["poll"].get("people")), (&json!({}), None));
    assert_eq!(of_anna["widgets"]["todo"].get("peopleOffer"), None);
    assert_eq!(hub.board("ben").await["widgets"]["@anna/poll"].get("people"), None);

    hub.does("anna", "PUT", "/api/shares/poll", json!({ "lists": [], "instance": false, "people": true, "page": true })).await;
    hub.does("ben", "PUT", "/api/people/anna/poll/answer", json!({ "answer": "yes" })).await;
    let people = json!({ "answer": "yes", "others": 2, "alsoShown": ["page"] });
    assert_eq!(hub.board("ben").await["widgets"]["@anna/poll"]["people"], people);
    assert_eq!(hub.does("ben", "GET", "/api/shared", NOTHING).await["widgets"][0]["people"], people);
    assert_eq!(hub.board("anna").await["widgets"]["poll"]["people"], json!({ "answer": null, "others": 2, "alsoShown": ["page"] }));
    // Whose page it is, where that is somebody else's.
    hub.works_on("anna", [("taken", poll())], &[]).await;
    assert_eq!(hub.board("anna").await["widgets"]["taken"]["peopleOffer"], json!({ "author": { "kind": "unknown" } }));
}

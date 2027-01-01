//! The page of an account and the tile behind a public link: what strangers find, and nothing beside it.

use serde_json::{Value, json};
use tilee_kit::{By, Caller, Deleting, Suspended, secrets};

use crate::hub::{Hub, page};

const NOTHING: Value = Value::Null;
const JPG: &[u8] = include_bytes!("../../../tiles/tests/images/small.jpg");
const WEBP: &[u8] = include_bytes!("../../../tiles/tests/images/small.webp");

/// Anna's page is on. `todo` is on it, `plan` is for her list Family, which has Ben, `clock` is for everyone on the server,
/// `secret` is hers alone, and `linked` has a public link.
struct World {
    hub: Hub,
    family: String,
    link: String,
}

fn tiles() -> [(&'static str, Value); 5] {
    ["todo", "plan", "clock", "secret", "linked"].map(|name| (name, page(&name.to_uppercase())))
}

impl World {
    async fn new() -> Self {
        let hub = Hub::empty().await;
        hub.publishes("anna", tiles()).await;
        let family = hub.list("Family", &["ben"]).await;
        let share = async |tile: &str, how: Value| hub.does("anna", "PUT", &format!("/api/shares/{tile}"), how).await;
        share("todo", json!({ "lists": [], "instance": false, "page": true })).await;
        share("plan", json!({ "lists": [{ "id": family }], "instance": false })).await;
        share("clock", json!({ "lists": [], "instance": "view" })).await;
        let link = hub.does("anna", "POST", "/api/shares/linked/public-link", NOTHING).await["url"].as_str().unwrap().rsplit('/').next().unwrap().to_owned();
        hub.does("anna", "PUT", "/api/me/page", json!({ "enabled": true, "about": "Things I share" })).await;
        for (tile, _) in tiles() {
            hub.does("anna", "PUT", &format!("/api/data/{tile}"), json!({ "of": tile })).await;
        }
        hub.told();
        Self { hub, family, link }
    }

    /// Whoever comes to Anna's page sees these tiles.
    async fn sees(&self, who: &str, query: &str) -> Vec<String> {
        let page = self.hub.does(who, "GET", &format!("/api/pages/anna{query}"), NOTHING).await;
        page["widgets"].as_object().unwrap().keys().cloned().collect()
    }

    /// What one who came to the page or the link was told.
    fn told(&self, whose: &str) -> Vec<String> {
        let whose = format!("{whose}: ");
        self.hub.told().iter().filter_map(|line| line.strip_prefix(&whose)).map(str::to_owned).collect()
    }
}

fn no_page() -> (u16, Value) {
    (404, json!({ "error": { "code": "not_found", "message": "there is no page here" } }))
}

/// Without the addresses, which are others each time, and without who looks.
fn seen(mut page: Value) -> Value {
    page["viewer"] = NOTHING;
    page["widgets"].as_object_mut().unwrap().values_mut().for_each(|tile| tile["url"] = NOTHING);
    page
}

#[tokio::test]
async fn a_stranger_sees_what_is_on_the_page_and_nothing_else() {
    let world = World::new().await;
    let page = world.hub.does("", "GET", "/api/pages/anna", NOTHING).await;
    let todo = &page["widgets"]["todo"];
    assert!(todo["url"].as_str().unwrap().contains("/v/"));
    let theme = world.hub.does("anna", "GET", "/api/board?view=published", NOTHING).await["theme"].clone();
    assert_eq!(
        page,
        json!({
            "appName": "Tilee",
            "owner": { "handle": "anna", "name": "Anna", "about": "Things I share", "kind": "person" },
            "theme": theme,
            "layout": [{ "widget": "todo", "x": 0, "y": 0, "w": 4, "h": 3 }],
            "widgets": { "todo": { "manifest": { "version": 1, "title": "TODO", "size": { "w": 4, "h": 3 }, "dataVersion": 1 }, "revision": todo["revision"], "url": todo["url"] } },
            "background": null,
            "indexing": false,
            "viewer": { "kind": "anonymous" },
            "frameHosts": [],
        })
    );
    let (status, data) = world.hub.asks("", "GET", "/api/pages/anna/data/todo", NOTHING).await;
    assert_eq!((status, &data["data"], &data["by"]), (200, &json!({ "of": "todo" }), &NOTHING));
    for tile in ["plan", "clock", "secret", "linked", "ghost", "To-Do", "%2E%2E"] {
        assert_eq!(world.hub.asks("", "GET", &format!("/api/pages/anna/data/{tile}"), NOTHING).await, no_page(), "{tile}");
    }
    // It is for looking, for its owner too.
    for (method, path) in [("PUT", "anna/data/todo"), ("POST", "anna"), ("DELETE", "anna/data/todo"), ("PATCH", "nobody"), ("PUT", "anna/events"), ("PUT", "anna/x/y")] {
        for who in ["", "anna"] {
            assert_eq!(world.hub.refuses(who, method, &format!("/api/pages/{path}"), json!({})).await, "405 read_only", "{method} {path}");
        }
    }
    // A token is for nothing that needs none.
    assert_eq!(world.hub.refuses("bw_anna", "GET", "/api/pages/anna", NOTHING).await, "403 token_not_allowed");
}

#[tokio::test]
async fn a_page_that_is_off_is_as_if_there_were_no_account() {
    let world = World::new().await;
    world.hub.does("carl", "PUT", "/api/me/page", json!({ "about": "not public" })).await;
    let paths = |handle: &str| [format!("/api/pages/{handle}"), format!("/api/pages/{handle}/data/todo"), format!("/api/pages/{handle}/events")];
    for handle in ["nobody", "ben", "carl", "Bad!", "Anna"] {
        for path in paths(handle) {
            for who in ["", "carl"] {
                assert_eq!(world.hub.asks(who, "GET", &path, NOTHING).await, no_page(), "{who} {path}");
            }
        }
    }
    world.hub.suspends("anna", true).await;
    for path in paths("anna") {
        assert_eq!(world.hub.asks("", "GET", &path, NOTHING).await, no_page());
    }
}

#[tokio::test]
async fn whoever_is_signed_in_sees_what_is_shared_with_them_too() {
    let world = World::new().await;
    assert_eq!(world.sees("ben", "").await, ["clock", "plan", "todo"]);
    assert_eq!(world.sees("carl", "").await, ["clock", "todo"]);
    assert_eq!(world.hub.does("ben", "GET", "/api/pages/anna", NOTHING).await["viewer"], json!({ "kind": "user", "handle": "ben" }));
    // Who changed it is told to those whom it is shared with, and not to who has it from the page alone.
    let by = async |who: &str, tile: &str| world.hub.does(who, "GET", &format!("/api/pages/anna/data/{tile}"), NOTHING).await["by"]["name"].clone();
    assert_eq!((by("ben", "plan").await, by("ben", "todo").await, by("carl", "clock").await), (json!("Anna"), NOTHING, json!("Anna")));
    assert_eq!(world.hub.asks("carl", "GET", "/api/pages/anna/data/plan", NOTHING).await, no_page());

    assert_eq!(world.hub.comes("a member", "ben", "/api/pages/anna/events", 1).await, 200);
    world.hub.does("anna", "DELETE", &format!("/api/lists/{}/members/ben", world.family), NOTHING).await;
    world.hub.does("anna", "PUT", "/api/data/plan", json!("later")).await;
    assert_eq!(world.told("a member"), ["build", "page"]);
    assert_eq!(world.sees("ben", "").await, ["clock", "todo"]);
}

#[tokio::test]
async fn an_owner_looks_at_their_page_as_somebody_else() {
    let world = World::new().await;
    let friends = world.hub.list("Friends", &[]).await;
    world.hub.does("anna", "PUT", "/api/shares/secret", json!({ "lists": [{ "id": friends }], "instance": false })).await;
    // Exactly what somebody sees who comes so.
    let family = format!("list:{}", world.family);
    for (view, real) in [("public", ""), (&*family, "ben"), ("signed-in", "carl")] {
        let looks = world.hub.does("anna", "GET", &format!("/api/pages/anna?as={view}"), NOTHING).await;
        assert_eq!(looks["viewer"]["as"], view);
        assert_eq!(seen(looks), seen(world.hub.does(real, "GET", "/api/pages/anna", NOTHING).await), "{view}");
        for (tile, _) in tiles() {
            let as_owner = world.hub.asks("anna", "GET", &format!("/api/pages/anna/data/{tile}?as={view}"), NOTHING).await;
            assert_eq!(as_owner, world.hub.asks(real, "GET", &format!("/api/pages/anna/data/{tile}"), NOTHING).await, "{view} {tile}");
        }
    }
    assert_eq!(world.sees("anna", &format!("?as=list:{friends}")).await, ["clock", "secret", "todo"]);
    let views = json!([
        { "id": "public", "label": "Anyone" },
        { "id": "signed-in", "label": "Anyone signed in here" },
        { "id": family, "label": "Family" },
        { "id": format!("list:{friends}"), "label": "Friends" },
    ]);
    let looks = world.hub.does("anna", "GET", "/api/pages/anna", NOTHING).await;
    assert_eq!(looks["viewer"], json!({ "kind": "owner", "as": "public", "views": views }));

    // It means nothing for anybody else, and names only lists of the owner's.
    assert_eq!(world.sees("carl", &format!("?as={family}")).await, ["clock", "todo"]);
    let of_ben = world.hub.does("ben", "POST", "/api/lists", json!({ "name": "Mine" })).await["id"].as_str().unwrap().to_owned();
    for view in [&*format!("list:{of_ben}"), "list:", "everything"] {
        assert_eq!(world.hub.asks("anna", "GET", &format!("/api/pages/anna?as={view}"), NOTHING).await, no_page(), "{view}");
    }
}

#[tokio::test]
async fn whoever_has_a_page_open_hears_what_they_see_of_it() {
    let world = World::new().await;
    let (hub, events) = (&world.hub, "/api/pages/anna/events");
    for (whose, who, from) in [("stranger", "", 1), ("member", "ben", 2), ("as family", "anna", 3)] {
        let path = if who == "anna" { format!("{events}?as=list:{}", world.family) } else { events.to_owned() };
        assert_eq!(hub.comes(whose, who, &path, from).await, 200);
    }
    let told = || {
        let told = hub.told().into_iter().filter(|line| ["stranger", "member", "as family"].iter().any(|who| line.starts_with(who)));
        told.collect::<Vec<_>>()
    };
    assert_eq!(told(), ["as family: build", "member: build", "stranger: build"]);

    let write = async |tile: &str| hub.does("anna", "PUT", &format!("/api/data/{tile}"), json!([tile])).await["updatedAt"].as_str().unwrap().to_owned();
    let data = |whose: &str, tile: &str, at: &str, by: &str| format!(r#"{whose}: data {{"name":"{tile}","data":["{tile}"],"updatedAt":"{at}","by":{by}}}"#);
    let anna = r#"{"id":"anna","name":"Anna"}"#;
    let at = write("todo").await;
    assert_eq!(told(), ["as family", "member", "stranger"].map(|whose| data(whose, "todo", &at, "null")));
    let at = write("plan").await;
    assert_eq!(told(), ["as family", "member"].map(|whose| data(whose, "plan", &at, anna)));
    write("secret").await;
    write("linked").await;
    assert!(told().is_empty());

    // Another page of a tile, for those who see the tile; each hears then that they see something else.
    let look = |plan: &str| {
        tiles().map(|(name, mut tile)| {
            if name == "plan" {
                tile["page"] = plan.into();
            }
            (name, tile)
        })
    };
    hub.publishes("anna", look("new")).await;
    let revision = hub.does("ben", "GET", "/api/pages/anna", NOTHING).await["widgets"]["plan"]["revision"].as_str().unwrap().to_owned();
    let widget = |whose: &str| format!(r#"{whose}: widget {{"name":"plan","revision":"{revision}"}}"#);
    assert_eq!(told(), ["as family: page", &widget("as family"), "member: page", &widget("member")]);
    // Nobody is told of what they do not see.
    hub.does("anna", "PUT", "/api/shares/secret", json!({ "lists": [], "instance": false })).await;
    assert!(told().is_empty());
    hub.does("anna", "PUT", "/api/me/page", json!({ "about": "Something else" })).await;
    assert_eq!(told(), ["as family: page", "member: page", "stranger: page"]);

    // Whoever leaves is told nothing more, and the end of the page ends it for all.
    hub.leaves("member");
    hub.does("anna", "PUT", "/api/me/page", json!({ "enabled": false })).await;
    assert_eq!(told(), ["as family: over", "stranger: over"]);
    assert_eq!(hub.comes("stranger", "", events, 1).await, 404);
    hub.does("anna", "PUT", "/api/me/page", json!({ "enabled": true })).await;
    assert_eq!(world.sees("", "").await, ["todo"]);
}

#[tokio::test]
async fn a_page_open_for_somebody_ends_with_their_session() {
    let world = World::new().await;
    assert_eq!(world.hub.comes("a member", "ben", "/api/pages/anna/events", 1).await, 200);
    world.hub.sql("DELETE FROM sessions WHERE user_id = 'ben'").await;
    world.hub.kit.end_those_who_may_not(None).await;
    world.hub.does("anna", "GET", "/api/me/page", NOTHING).await;
    assert_eq!(world.told("a member"), ["build", "over"]);
}

#[tokio::test]
async fn no_stranger_takes_all_places() {
    let world = World::new().await;
    for path in ["/api/pages/anna/events".to_owned(), format!("/api/public/{}/events", world.link)] {
        for _ in 0..10 {
            assert_eq!(world.hub.comes("one", "", &path, 1).await, 200);
        }
        assert_eq!(world.hub.comes("one", "", &path, 1).await, 429);
        for from in 2..=191 {
            assert_eq!(world.hub.comes("another", "", &path, from).await, 200);
        }
        assert_eq!(world.hub.comes("one too many", "", &path, 192).await, 429);
        world.hub.leaves("one");
        assert_eq!(world.hub.comes("one", "", &path, 1).await, 200);
        world.hub.leaves("another");
        world.hub.leaves("one");
    }
    // They ask at most so often, for all of these paths together.
    let asks = async |path: &str| world.hub.refuses("", "GET", path, NOTHING).await;
    for _ in 0..60 {
        assert_eq!(asks("/api/pages/anna").await, "200 done");
        assert_eq!(asks("/api/public/nothing").await, "404 not_found");
    }
    assert_eq!(asks("/api/pages/anna").await, "429 too_many_requests");
}

#[tokio::test]
async fn a_page_has_the_order_that_its_owner_gave_it() {
    let world = World::new().await;
    let place = |tile: &str, x: u32, y: u32, w: u32, h: u32| json!({ "widget": tile, "x": x, "y": y, "w": w, "h": h });
    let mut files: serde_json::Map<String, Value> = serde_json::Map::new();
    for (name, tile) in tiles() {
        files.insert(format!("widgets/{name}/widget.json"), tile.to_string().into());
        files.insert(format!("widgets/{name}/index.html"), "<p>".into());
    }
    let order = json!([place("clock", 0, 0, 12, 2), place("secret", 0, 2, 6, 2), place("todo", 6, 4, 6, 3)]);
    files.insert("board.json".to_owned(), json!({ "version": 1, "title": "Mine", "pinned": [], "page": { "pinned": order } }).to_string().into());
    world.hub.does("bw_anna", "PUT", "/api/workspace/snapshot/published", json!({ "commit": "abc1234", "files": files })).await;
    // The order says nothing of who sees a tile.
    let layout = async |who: &str| world.hub.does(who, "GET", "/api/pages/anna", NOTHING).await["layout"].clone();
    assert_eq!(layout("carl").await, json!([place("clock", 0, 0, 12, 2), place("todo", 6, 2, 6, 3)]));
    assert_eq!(layout("ben").await, json!([place("clock", 0, 0, 12, 2), place("todo", 6, 2, 6, 3), place("plan", 0, 2, 4, 3)]));
    assert_eq!(layout("").await, json!([place("todo", 6, 0, 6, 3)]));
}

#[tokio::test]
async fn the_picture_behind_a_board_is_on_the_page_when_its_owner_says_so() {
    let world = World::new().await;
    let look = json!({ "version": 1, "background": { "kind": "image" }, "tileOpacity": 0.8 }).to_string();
    let files = json!({ "board.json": r#"{ "version": 1, "title": "Mine", "pinned": [] }"#, "theme.json": look, "widgets/todo/index.html": "<p>", "widgets/todo/widget.json": page("TODO").to_string() });
    world.hub.does("bw_anna", "PUT", "/api/workspace/snapshot/published", json!({ "commit": "abc1234", "files": files })).await;
    let look = async || {
        let page = world.hub.does("", "GET", "/api/pages/anna", NOTHING).await;
        json!([page["background"], page["theme"]["background"]["kind"], page["theme"]["tileOpacity"]])
    };
    let nothing = json!([null, "none", 1.0]);
    let picture = async |bytes: &'static [u8]| {
        world.hub.is_given("anna", "/api/assets/background", bytes).await;
        world.hub.does("anna", "GET", "/api/assets", NOTHING).await["background"]["url"].clone()
    };
    let one = picture(JPG).await;
    assert_eq!(look().await, nothing);
    world.hub.does("anna", "PUT", "/api/me/page", json!({ "background": true })).await;
    assert_eq!(look().await, json!([{ "url": one }, "image", 0.8]));
    assert_eq!(world.hub.comes("stranger", "", "/api/pages/anna/events", 1).await, 200);
    let two = picture(WEBP).await;
    world.hub.does("anna", "PUT", "/api/me/page", json!({})).await;
    assert_eq!(look().await[0], json!({ "url": two }));
    assert_eq!(world.told("stranger"), ["build", "page"]);
    world.hub.does("anna", "DELETE", "/api/assets/background", NOTHING).await;
    assert_eq!(look().await, nothing);
}

#[tokio::test]
async fn an_account_chooses_what_its_page_says() {
    let hub = Hub::new().await;
    let page = "/api/me/page";
    let mut settings = json!({ "enabled": false, "about": "", "indexing": false, "background": false, "listed": false, "url": "https://tilee.example/anna", "unavailable": null, "explore": false });
    assert_eq!(hub.does("anna", "GET", page, NOTHING).await, settings);
    settings["enabled"] = true.into();
    settings["about"] = "Hello".into();
    assert_eq!(hub.does("anna", "PUT", page, json!({ "enabled": true, "about": " Hello " })).await, settings);
    // What is not said stays.
    settings["indexing"] = true.into();
    assert_eq!(hub.does("anna", "PUT", page, json!({ "indexing": true })).await, settings);
    for wrong in [json!({ "about": "x".repeat(161) }), json!({ "about": "two\nlines" }), json!({ "owner": "ben" }), json!({ "enabled": "yes" }), json!([])] {
        assert_eq!(hub.refuses("anna", "PUT", page, wrong.clone()).await, "400 invalid_body", "{wrong}");
    }
    assert_eq!(hub.refuses("bw_anna", "PUT", page, json!({})).await, "403 token_not_allowed");
    assert_eq!(hub.refuses("", "GET", page, NOTHING).await, "401 not_signed_in");

    // Whoever had a tile from the page hears that it goes, and what is kept of them goes too.
    hub.does("anna", "PUT", "/api/shares/todo", json!({ "lists": [], "instance": false, "page": true })).await;
    hub.works_on("ben", [], &["@anna/todo"]).await;
    hub.board("ben").await;
    assert_eq!(hub.count("SELECT COUNT(*) FROM tile_looks").await, 1);
    hub.told();
    hub.does("anna", "PUT", page, json!({ "enabled": false })).await;
    assert_eq!(hub.told(), ["anna: page", "ben: shared", "carl: shared", "dora: shared", "page: over"]);
    assert_eq!(hub.count("SELECT COUNT(*) FROM tile_looks").await, 0);

    // Such an address leads to something of the server's own.
    hub.sql("UPDATE users SET handle = 'ab' WHERE id = 'carl'").await;
    assert_eq!(hub.refuses("carl", "PUT", page, json!({ "enabled": true })).await, "409 reserved_handle");
    let settings = hub.does("carl", "GET", page, NOTHING).await;
    assert_eq!((&settings["enabled"], &settings["unavailable"]), (&json!(false), &json!("reserved_handle")));
}

#[tokio::test]
async fn a_server_may_have_a_list_of_pages() {
    let hub = Hub::set(&[("PAGES", "on"), ("EXPLORE", "on")]).await;
    assert_eq!(hub.does("", "GET", "/api/explore", NOTHING).await, json!({ "pages": [] }));
    hub.does("anna", "PUT", "/api/me/page", json!({ "enabled": true, "about": "Hello", "listed": true })).await;
    hub.does("ben", "PUT", "/api/me/page", json!({ "enabled": true })).await;
    let settings = hub.does("carl", "PUT", "/api/me/page", json!({ "listed": true })).await;
    assert_eq!(settings["explore"], true);
    assert_eq!(hub.does("", "GET", "/api/explore", NOTHING).await, json!({ "pages": [{ "handle": "anna", "name": "Anna", "about": "Hello", "kind": "person" }] }));
    assert_eq!(Hub::new().await.refuses("", "GET", "/api/explore", NOTHING).await, "404 not_found");
}

#[tokio::test]
async fn a_server_without_pages_has_none_and_keeps_what_was_on_them() {
    let hub = Hub::set(&[("EXPLORE", "on")]).await;
    hub.publishes("anna", [("todo", page("TODO")), ("plan", page("PLAN"))]).await;
    hub.sql(
        "INSERT INTO pages (user_id, enabled, about, indexing, background, listed, updated_at) VALUES ('anna', 1, '', 0, 0, 1, '');
         INSERT INTO page_shares (owner_id, widget) VALUES ('anna', 'todo'), ('anna', 'plan')",
    )
    .await;
    for method in ["GET", "PUT"] {
        assert_eq!(hub.refuses("anna", method, "/api/me/page", json!({ "enabled": true })).await, "409 pages_off");
    }
    assert_eq!(hub.asks("", "GET", "/api/pages/anna", NOTHING).await, no_page());
    assert_eq!(hub.refuses("", "GET", "/api/explore", NOTHING).await, "404 not_found");
    // A tile that leaves the board leaves the page too, while nobody sees either.
    hub.publishes("anna", [("todo", page("TODO"))]).await;
    assert_eq!(hub.count("SELECT COUNT(*) FROM page_shares WHERE widget = 'todo'").await, 1);
    assert_eq!(hub.count("SELECT COUNT(*) FROM page_shares").await, 1);
}

#[tokio::test]
async fn an_account_says_which_sites_its_tiles_show() {
    let world = World::new().await;
    let hub = &world.hub;
    let radio = json!({ "version": 1, "title": "Radio", "kind": "embed", "embed": { "url": "https://radio.example/live" } });
    hub.publishes("anna", [("todo", page("TODO")), ("radio", radio)]).await;
    hub.does("anna", "PUT", "/api/shares/radio", json!({ "lists": [], "instance": false, "page": true })).await;
    let link = hub.does("anna", "POST", "/api/shares/radio/public-link", NOTHING).await["url"].as_str().unwrap().rsplit('/').next().unwrap().to_owned();
    assert_eq!(world.sees("", "").await, ["todo"]);
    assert_eq!(hub.refuses("", "GET", &format!("/api/public/{link}"), NOTHING).await, "404 not_found");
    assert!(hub.sharing.link_document(&link).await.unwrap().frames.is_empty());

    hub.told();
    let hosts = "/api/me/embed-hosts";
    let typed = json!({ "hosts": [" Radio.Example:443 ", "radio.example", "other.example:8443"] });
    let allowed = json!({ "hosts": ["other.example:8443", "radio.example"] });
    assert_eq!(hub.does("anna", "PUT", hosts, typed).await, allowed);
    assert_eq!(hub.told(), ["anna: board", "ben: shared", "carl: shared", "dora: shared", "page: page"]);
    assert_eq!(hub.does("anna", "GET", hosts, NOTHING).await, allowed);
    let page = hub.does("", "GET", "/api/pages/anna", NOTHING).await;
    let frame = json!({ "url": "https://radio.example/live", "host": "radio.example", "allowed": true });
    assert_eq!((&page["widgets"]["radio"]["url"], &page["widgets"]["radio"]["embed"], &page["frameHosts"]), (&frame["url"], &frame, &json!(["radio.example"])));
    assert_eq!(hub.does("", "GET", &format!("/api/public/{link}"), NOTHING).await["url"], frame["url"]);
    assert_eq!(hub.sharing.link_document(&link).await.unwrap().frames, ["radio.example".to_owned()].into());

    for wrong in ["https://radio.example", "*.example", "", "radio.example/live"] {
        assert_eq!(hub.refuses("anna", "PUT", hosts, json!({ "hosts": [wrong] })).await, "400 invalid_host", "{wrong}");
    }
    assert_eq!(hub.refuses("anna", "PUT", hosts, json!({ "hosts": vec!["a.example"; 21] })).await, "400 invalid_body");
    assert_eq!(hub.refuses("bw_anna", "PUT", hosts, json!({ "hosts": [] })).await, "403 token_not_allowed");
    assert_eq!(hub.does("anna", "PUT", hosts, json!({ "hosts": [] })).await, json!({ "hosts": [] }));
    assert_eq!(world.sees("", "").await, ["todo"]);
}

/// Whoever looks sees the look of the person's own, and does not learn what it is called there.
#[tokio::test]
async fn a_look_of_ones_own_is_on_the_page_and_behind_a_link_without_its_name() {
    let world = World::new().await;
    let look = r##"{ "title": "Slate", "base": "lines", "light": { "bg": "#ffffff", "surface": "#ffffff", "fg": "#101820", "muted": "#303840", "border": "#303840" }, "dark": { "bg": "#101820", "surface": "#101820", "fg": "#ffffff", "muted": "#d0d8e0", "border": "#d0d8e0" } }"##;
    let files = json!({
        "board.json": r#"{ "version": 1, "title": "Mine", "pinned": [] }"#,
        "theme.json": r#"{ "version": 1, "style": "lines", "look": "slate-of-mine" }"#,
        "looks/slate-of-mine.json": look,
        "widgets/linked/index.html": "<p>",
        "widgets/linked/widget.json": page("LINKED").to_string(),
    });
    let stranger = async |look: &str| {
        let files: Value = serde_json::from_str(&files.to_string().replace("#101820", look)).unwrap();
        world.hub.does("bw_anna", "PUT", "/api/workspace/snapshot/published", json!({ "commit": "abc1234", "files": files })).await;
        [world.hub.does("", "GET", "/api/pages/anna", NOTHING).await, world.hub.does("", "GET", &format!("/api/public/{}", world.link), NOTHING).await]
    };
    for seen in stranger("#101820").await {
        assert_eq!((&seen["theme"]["style"], &seen["theme"]["wears"]["dark"]["bg"]), (&json!("lines"), &json!("#101820")));
        assert!(!seen.to_string().to_lowercase().contains("slate"), "{seen}");
    }
    // Another colour in the file alone is another page.
    assert_eq!(world.hub.comes("stranger", "", "/api/pages/anna/events", 1).await, 200);
    world.told("stranger");
    stranger("#0c1014").await;
    assert_ne!(world.told("stranger"), Vec::<String>::new());
}

#[tokio::test]
async fn a_link_shows_one_tile_and_names_nobody() {
    let world = World::new().await;
    let (hub, path) = (&world.hub, format!("/api/public/{}", world.link));
    let shown = hub.does("", "GET", &path, NOTHING).await;
    // What is behind her tiles stays on her own board.
    let mut theme = hub.does("anna", "GET", "/api/board?view=published", NOTHING).await["theme"].clone();
    theme["background"] = json!({ "kind": "none" });
    // Her tile keeps its colour there, without its name.
    theme["paints"] = json!({ "of": { "": 1 } });
    assert!(shown["url"].as_str().unwrap().contains("/p/"));
    assert_eq!(
        shown,
        json!({
            "appName": "Tilee",
            "owner": { "name": "Anna" },
            "manifest": { "version": 1, "title": "LINKED", "size": { "w": 4, "h": 3 }, "dataVersion": 1 },
            "revision": shown["revision"],
            "url": shown["url"],
            "theme": theme,
            "data": { "of": "linked" },
            "updatedAt": shown["updatedAt"],
            "by": null,
        })
    );
    let gone = (404, json!({ "error": { "code": "not_found", "message": "this link does not work: it may have been revoked" } }));
    for token in ["", "x", &secrets::hash(&world.link)] {
        let answer = hub.asks("", "GET", &format!("/api/public/x{token}"), NOTHING).await;
        assert_eq!(answer, gone);
    }

    let events = format!("{path}/events");
    assert_eq!(hub.comes("link", "", &events, 1).await, 200);
    let at = hub.does("anna", "PUT", "/api/data/linked", json!(1)).await["updatedAt"].as_str().unwrap().to_owned();
    hub.does("anna", "PUT", "/api/data/todo", json!(2)).await;
    assert_eq!(world.told("link"), ["build", &*format!(r#"data {{"data":1,"updatedAt":"{at}","by":null}}"#)]);
    // Another link ends this one, and a tile that leaves the board ends its link.
    let other = hub.does("anna", "POST", "/api/shares/linked/public-link", NOTHING).await["url"].as_str().unwrap().rsplit('/').next().unwrap().to_owned();
    assert_eq!((world.told("link"), hub.asks("", "GET", &path, NOTHING).await), (vec!["over".to_owned()], gone.clone()));
    assert_eq!(hub.comes("link", "", &format!("/api/public/{other}/events"), 1).await, 200);
    hub.suspends("anna", true).await;
    assert_eq!(hub.asks("", "GET", &format!("/api/public/{other}"), NOTHING).await, gone);
    hub.suspends("anna", false).await;
    hub.publishes("anna", [("todo", page("TODO"))]).await;
    assert_eq!((world.told("link"), hub.asks("", "GET", &format!("/api/public/{other}"), NOTHING).await), (vec!["build".to_owned(), "over".to_owned()], gone));
}

#[tokio::test]
async fn a_document_knows_what_it_may_show_and_who_may_find_it() {
    let world = World::new().await;
    let (hub, sharing) = (&world.hub, &world.hub.sharing);
    let radio = |host: &str| json!({ "version": 1, "title": "Radio", "kind": "embed", "embed": { "url": format!("https://{host}/live") } });
    hub.publishes("anna", [("open", radio("open.example")), ("plan", radio("plan.example"))]).await;
    hub.does("anna", "PUT", "/api/me/embed-hosts", json!({ "hosts": ["open.example", "plan.example"] })).await;
    hub.does("anna", "PUT", "/api/shares/open", json!({ "lists": [], "instance": false, "page": true })).await;
    hub.does("anna", "PUT", "/api/shares/plan", json!({ "lists": [{ "id": world.family }], "instance": false })).await;
    hub.does("anna", "PUT", "/api/me/page", json!({ "indexing": true })).await;
    let signed_in = |who: &str| Caller::new(who, By::Session { person: who.into(), session: secrets::hash(who).into() }, |_| Ok(true));
    let document = async |who: Option<Caller>, looks_as: Option<&str>| {
        let document = sharing.page_document("anna", who.as_ref(), looks_as).await.unwrap();
        (document.frames.into_iter().collect::<Vec<_>>().join(" "), document.is_findable)
    };
    let family = format!("list:{}", world.family);
    assert_eq!(document(None, Some(&family)).await, ("open.example".to_owned(), true));
    assert_eq!(document(Some(signed_in("ben")), None).await, ("open.example plan.example".to_owned(), true));
    assert_eq!(document(Some(signed_in("anna")), None).await, ("open.example".to_owned(), true));
    assert_eq!(document(Some(signed_in("anna")), Some(&family)).await, ("open.example plan.example".to_owned(), true));
    for (handle, looks_as) in [("nobody", None), ("ben", None), ("anna", Some("everything"))] {
        let document = sharing.page_document(handle, Some(&signed_in("anna")), looks_as).await.unwrap();
        assert_eq!(document, tilee_sharing::Document::default());
    }
}

#[tokio::test]
async fn the_page_and_the_links_of_an_account_end_with_it() {
    let ends: [fn(&Hub); 2] = [|hub| hub.kit.tell(&Deleting { account: "anna".into() }), |hub| hub.kit.tell(&Suspended { account: "anna".into() })];
    for end in ends {
        let world = World::new().await;
        world.hub.comes("stranger", "", "/api/pages/anna/events", 1).await;
        world.hub.comes("link", "", &format!("/api/public/{}/events", world.link), 1).await;
        world.hub.told();
        end(&world.hub);
        world.hub.does("ben", "GET", "/api/me/page", NOTHING).await;
        let ended: Vec<_> = world.hub.told().into_iter().filter(|line| line.ends_with(": over")).collect();
        assert_eq!(ended, ["link: over", "page: over", "stranger: over"]);
    }
}

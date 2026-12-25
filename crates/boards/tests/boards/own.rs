//! Boards that the hub keeps itself, and what can be done to them.

use std::sync::Arc;

use futures_util::future::{BoxFuture, ready};
use serde_json::{Value, json};
use tilee_boards::origins::{self, Author, Origin};
use tilee_boards::{Changed, Edit, Elsewhere, Far, FarPage, Take, View};
use tilee_kit::Answer;
use tilee_rules::addresses::Tile;
use tilee_rules::manifest::Manifest;
use tilee_rules::problems::Problems;
use tilee_rules::taken::File;
use tilee_storage::Named;

use crate::hub::{Hub, code, hears, session, tile};

fn file(path: &str, content: &str) -> File {
    File { path: path.into(), content: content.into() }
}

/// Dora on another server, who shares `todo` with Cara.
struct Dora;

impl Elsewhere for Dora {
    fn tile<'a>(&'a self, viewer: &'a Arc<str>, tile: &'a Tile) -> BoxFuture<'a, Answer<Option<Far>>> {
        let is_there = **viewer == *"cara" && tile.to_string() == "@dora@far.example/todo";
        let manifest = || Manifest::of(&json!({ "version": 1, "title": "To do" }), "", &mut Problems::default()).unwrap();
        let far = is_there.then(|| Far { owner: Named { handle: tile.owner.to_string(), name: "Dora".into() }, manifest: manifest(), revision: "1".into() });
        Box::pin(ready(Ok(far)))
    }

    fn page<'a>(&'a self, _: &'a Arc<str>, _: &'a Tile) -> BoxFuture<'a, Answer<Option<FarPage>>> {
        Box::pin(ready(Ok(None)))
    }
}

/// A copy of somebody's tile, as a gallery would have it taken.
fn copy(name: &str) -> Take {
    Take {
        id: "take-1".into(),
        origin: Origin::Entry { entry: "le_abcdefghijkl".into(), by: Some("Ben".into()), account: Some("ben".into()) },
        version: 1,
        title: "Todo".into(),
        name: name.try_into().unwrap(),
        files: vec![
            file("widget.json", r#"{"version": 1, "title": "Todo", "size": {"w": 4, "h": 3}, "from": {"entry": "le_abcdefghijkl", "version": 1, "by": "Ben"}}"#),
            file("index.html", "<p>todo"),
        ],
        place: true,
        besides: serde_json::Map::new(),
    }
}

async fn takes(hub: &Hub, name: &str) -> Option<String> {
    hub.boards.change(&session("cara"), Edit::Take(copy(name))).await.unwrap().tile().await.map(|tile| tile.to_string())
}

/// What is stored of a view.
fn stored(hub: &Hub, view: &str, path: &str) -> Option<String> {
    std::fs::read_to_string(hub.data().join("users/cara/snapshots").join(view).join(path)).ok()
}

fn json_of(hub: &Hub, view: &str, path: &str) -> Value {
    serde_json::from_str(&stored(hub, view, path).unwrap()).unwrap()
}

/// Everything that is stored of a view, but the time.
fn whole(hub: &Hub, view: &str) -> Vec<Option<String>> {
    ["board.json", "theme.json", "widgets/todo/widget.json", "widgets/todo/index.html"].map(|path| stored(hub, view, path)).into()
}

async fn answer(changed: Changed) -> Value {
    let body = axum::body::to_bytes(changed.answer().into_body(), 100_000).await.unwrap();
    serde_json::from_slice(&body).unwrap()
}

/// The states of Cara's board, the newest first, as `message`.
async fn messages(hub: &Hub) -> Vec<String> {
    let history = hub.asks("cara", "GET", "/api/history", "").await.1;
    history["commits"].as_array().unwrap().iter().map(|commit| commit["message"].as_str().unwrap().to_owned()).collect()
}

#[tokio::test]
async fn a_new_account_begins_with_an_empty_board_in_its_language() {
    let hub = Hub::with_people().await;
    hub.sql("UPDATE users SET language = 'de' WHERE id = 'cara'").await;
    hub.boards.begin("cara").await;
    for view in ["draft", "published"] {
        assert_eq!(json_of(&hub, view, "board.json"), json!({ "version": 1, "title": "Mein Board", "pinned": [] }));
        assert_eq!(json_of(&hub, view, "theme.json")["version"], 1);
    }
    let history = hub.asks("cara", "GET", "/api/history", "").await.1;
    let id = history["head"].as_str().unwrap();
    assert!(id.len() == 40 && id.bytes().all(|b| b.is_ascii_hexdigit()), "{id}");
    assert_eq!((history["commits"][0]["message"].clone(), history["commits"][0]["author"].clone()), (json!("Initial board"), json!("Tilee")));

    // There is one already, or it is not the hub's.
    hub.boards.begin("cara").await;
    hub.boards.begin("ben").await;
    assert_eq!(messages(&hub).await.len(), 1);
    assert!(!hub.data().join("users/ben").exists());
}

#[tokio::test]
async fn an_arrangement_is_in_both_views_at_once_and_its_pages_hear_of_it() {
    let hub = Hub::new(&[("MODE", "server"), ("PAGES", "on")]);
    hub.add_people().await;
    hub.has_tiles("cara", &["todo", "plan"]);
    let mut page = hub.answers("cara", "GET", "/api/events", "").await;
    let pinned = json!([{ "widget": "todo", "x": 0, "y": 0, "w": 4, "h": 3 }]);
    let (status, said) = hub.asks("cara", "PUT", "/api/layout", json!({ "pinned": pinned }).to_string()).await;
    let state = said["revision"].as_str().unwrap().to_owned();
    let outcome = json!({ "id": said["trigger"], "type": "board-edit", "ok": true, "message": "", "edit": "layout" });
    assert_eq!((status, said), (202, json!({ "trigger": outcome["id"], "outcome": outcome, "applied": "hub", "revision": state })));
    let heard = hears(&mut page, "event: trigger").await;
    for event in [r#"{"view":"published"}"#, r#"{"view":"draft"}"#, "event: history", &format!("data: {outcome}")] {
        assert!(heard.contains(event), "{event}: {heard}");
    }
    for view in ["draft", "published"] {
        assert_eq!(json_of(&hub, view, "board.json")["pinned"], pinned);
    }
    assert_eq!(hub.asks("cara", "GET", "/api/board?view=published", "").await.1["board"]["pinned"], pinned);
    assert_eq!(hub.news(), ["cara's published: [plan todo], was [plan todo], beside [plan todo]", "cara's draft: [plan todo], was [plan todo], beside [plan todo]"]);

    // Nothing is written where nothing is different, and the page is told so too.
    let same = hub.asks("cara", "PUT", "/api/layout", json!({ "pinned": pinned }).to_string()).await;
    assert_eq!((same.0, &same.1["revision"], &same.1["outcome"]["ok"]), (202, &Value::Null, &json!(true)));
    assert!(!hears(&mut page, "event: trigger").await.contains("event: board"));
    assert!(hub.news().is_empty());

    // A person's public page has an order of its own, until it is taken away.
    let order = json!({ "page": { "pinned": [{ "widget": "plan", "x": 0, "y": 0, "w": 12, "h": 3 }] } });
    assert_eq!(hub.asks("cara", "PUT", "/api/layout", order.to_string()).await.0, 202);
    assert_eq!(json_of(&hub, "published", "board.json")["page"], order["page"]);
    hub.asks("cara", "PUT", "/api/layout", r#"{ "page": null }"#).await;
    assert_eq!(json_of(&hub, "published", "board.json").get("page"), None);

    let theme = json!({ "version": 1, "mode": "dark" });
    assert_eq!(hub.asks("cara", "PUT", "/api/theme", theme.to_string()).await.0, 202);
    assert_eq!(json_of(&hub, "draft", "theme.json")["mode"], "dark");
    assert_eq!(messages(&hub).await, ["Change the look of the board", "Rearrange the page", "Rearrange the page", "Rearrange the board"]);
}

#[tokio::test]
async fn an_arrangement_has_to_be_right_in_everything() {
    let hub = Hub::new(&[("MODE", "server"), ("PAGES", "on")]);
    hub.add_people().await;
    hub.has_tiles("cara", &["todo"]);
    hub.has_tiles("anna", &["todo", "mine"]);
    hub.sql("INSERT INTO person_shares (owner_id, widget, person_id, access, shared_at) VALUES ('anna', 'todo', 'cara', 'view', '2026-01-01T00:00:00.000Z')").await;
    let at = |tile: &str| json!({ "pinned": [{ "widget": tile, "x": 0, "y": 0, "w": 4, "h": 3 }] }).to_string();
    let put = async |path: &str, body: String| hub.asks("cara", "PUT", path, body).await;
    for body in ["{", "[]", r#"{ "pinned": 1 }"#, r#"{ "pinned": [{ "widget": "todo" }] }"#, r#"{ "page": 1 }"#, &at("gone")] {
        assert_eq!(code(&put("/api/layout", body.into()).await), (400, "invalid_layout"), "{body}");
    }
    assert_eq!(code(&put("/api/layout", " ".repeat(65_537)).await), (413, "payload_too_large"));
    for tile in ["@anna/mine", "@nobody/todo", "@anna@other.example/todo"] {
        let refused = put("/api/layout", at(tile)).await;
        assert_eq!((code(&refused), refused.1["error"]["message"].as_str().unwrap()), ((400, "invalid_layout"), &*format!("{tile} is not shared with you")));
    }
    assert_eq!(put("/api/layout", at("@anna/todo")).await.0, 202);
    // Once it is there it may stay, also when it is not shared any more.
    hub.sql("DELETE FROM person_shares").await;
    assert_eq!(put("/api/layout", at("@anna/todo").replace(r#""y":0"#, r#""y":2"#)).await.0, 202);
    // One on another server is asked for where those come from.
    hub.boards.brings(Dora);
    assert_eq!(code(&put("/api/layout", at("@dora@far.example/plan")).await), (400, "invalid_layout"));
    assert_eq!(put("/api/layout", at("@dora@far.example/todo")).await.0, 202);
    for body in ["", r#"{ "version": 1, "mode": "loud" }"#, r#"{ "version": 1, "css": "x" }"#] {
        assert_eq!(code(&put("/api/theme", body.into()).await), (400, "invalid_theme"), "{body}");
    }
    assert_eq!(messages(&hub).await.len(), 3);

    let hub = Hub::with_people().await;
    assert_eq!(code(&hub.asks("cara", "PUT", "/api/layout", r#"{ "page": null }"#).await), (409, "pages_off"));
}

#[tokio::test]
async fn a_copy_gets_a_free_name_and_a_place() {
    let hub = Hub::with_people().await;
    hub.clock.set(Some(hub.clock.now()));
    hub.has_tiles("cara", &["todo", "other"]);
    hub.asks("cara", "PUT", "/api/data/other", "1").await;
    hub.asks("cara", "DELETE", "/api/widgets/other", "").await;
    assert_eq!(takes(&hub, "todo").await.as_deref(), Some("todo-2"));
    // Something is kept of a tile that left, which is not for another one.
    assert_eq!(takes(&hub, "other").await.as_deref(), Some("other-2"));
    let pinned = json!([{ "widget": "todo-2", "x": 0, "y": 0, "w": 4, "h": 3 }, { "widget": "other-2", "x": 4, "y": 0, "w": 4, "h": 3 }]);
    assert_eq!(json_of(&hub, "published", "board.json")["pinned"], pinned);
    assert_eq!(stored(&hub, "draft", "widgets/todo-2/index.html").unwrap(), "<p>todo");
    assert_eq!(messages(&hub).await[0], "Add widgets/other-2/ from the library");

    let board = hub.boards.board("cara", View::Published).await.unwrap();
    let whose = hub.kit.look_at_all(move |everyone| origins::whose(everyone, "cara", &tile("cara", "todo-2").name, &board.tiles["todo-2"].manifest));
    assert_eq!(whose.await.unwrap().author, Some(Author::Gallery { name: "Ben".into() }));

    // A page that did not see it yet does not take it off, and a moment later one does.
    let empty = async || hub.asks("cara", "PUT", "/api/layout", r#"{ "pinned": [] }"#).await.1["outcome"].clone();
    let kept = empty().await;
    assert_eq!(kept["message"], r#"Kept "todo-2", "other-2", which was put on the board a moment ago."#);
    assert_eq!(kept["messageSaid"]["code"], "hubboard.kept");
    hub.clock.move_by(3_000);
    assert_eq!(empty().await["message"], "");
    assert_eq!(json_of(&hub, "draft", "board.json")["pinned"], json!([]));
}

#[tokio::test]
async fn a_board_has_no_more_than_200_tiles() {
    let hub = Hub::with_people().await;
    let names: Vec<_> = (0..200).map(|n| format!("t{n}")).collect();
    hub.has_tiles("cara", &names.iter().map(String::as_str).collect::<Vec<_>>());
    let full = async |hub: &Hub| hub.boards.change(&session("cara"), Edit::Take(copy("todo"))).await.err().map(|refusal| (refusal.code().to_owned(), refusal.to_string())).unwrap();
    assert_eq!(full(&hub).await.0, "too_many_widgets");
    assert_eq!(hub.asks("cara", "DELETE", "/api/widgets/t0", "").await.0, 202);

    // Tiles of others can fill it as well. A tile that found no place there would never be seen.
    let shared: Vec<_> = (0..200).map(|n| json!({ "widget": format!("@anna/t{n}"), "x": 0, "y": n, "w": 2, "h": 1 })).collect();
    let board = json!({ "version": 1, "pinned": shared }).to_string();
    hub.has("cara", View::Draft, &[("board.json", &board)]);
    hub.has("cara", View::Published, &[("board.json", &board)]);
    let hub = hub.again();
    let (code, message) = full(&hub).await;
    assert!(code == "board_full" && message.contains("A board has at most 200 tiles. Take one off first."), "{message}");
}

#[tokio::test]
async fn a_tile_that_is_removed_can_be_brought_back_with_what_it_held() {
    let hub = Hub::with_people().await;
    hub.clock.set(Some("2026-11-25T14:03:59Z".parse().unwrap()));
    takes(&hub, "todo").await;
    hub.asks("cara", "PUT", "/api/data/todo", r#"{ "items": [] }"#).await;
    let first = hub.asks("cara", "GET", "/api/history", "").await.1["head"].as_str().unwrap().to_owned();
    let before = whole(&hub, "published");

    let (status, removed) = hub.asks("cara", "DELETE", "/api/widgets/todo", "").await;
    assert_eq!((status, &removed["outcome"]["edit"], &removed["outcome"]["widget"]), (202, &json!("remove"), &json!("todo")));
    assert_eq!(json_of(&hub, "draft", "board.json")["pinned"], json!([]));
    assert_eq!(stored(&hub, "published", "widgets/todo/widget.json"), None);
    assert_eq!(code(&hub.asks("cara", "DELETE", "/api/widgets/todo", "").await), (404, "unknown_widget"));

    let removal = removed["revision"].as_str().unwrap();
    let history = hub.asks("cara", "GET", "/api/history", "").await.1;
    assert_eq!(history["removedWidgets"], json!({ "todo": { "removed": removal, "title": "Todo" } }));
    assert_eq!(history["commits"][0]["widgets"], json!(["todo"]));
    let past = hub.asks("cara", "GET", "/api/widgets/todo/history", "").await.1;
    let commit = |sha: &str, message: &str, version: Value| json!({ "sha": sha, "message": message, "at": "2026-11-25T14:03:59.000Z", "author": "Cara", "dataVersion": version });
    let commits = [commit(removal, "Remove widgets/todo/", Value::Null), commit(&first, "Add widgets/todo/ from the library", json!(1))];
    assert_eq!(past, json!({ "widget": "todo", "title": "Todo", "onBoard": false, "dataVersion": null, "commits": commits }));

    // By the state that removed it, the one before is meant.
    let body = json!({ "sha": &removal[..7] }).to_string();
    let (status, back) = hub.asks("cara", "POST", "/api/widgets/todo/history/restore", body).await;
    assert_eq!((status, &back["outcome"]["sha"], &back["outcome"]["type"]), (202, &json!(removal), &json!("restore")));
    assert_eq!(whole(&hub, "published"), before);
    assert_eq!(hub.asks("cara", "GET", "/api/data/todo", "").await.1["data"], json!({ "items": [] }));
    assert_eq!(messages(&hub).await[0], format!("Restore widgets/todo/ from 2026-11-25 14:03 UTC ({})", &first[..7]));
    let past = hub.asks("cara", "GET", "/api/widgets/todo/history", "").await.1;
    assert_eq!((&past["onBoard"], &past["dataVersion"], past["commits"].as_array().unwrap().len()), (&json!(true), &json!(1), 3));
}

#[tokio::test]
async fn the_last_20_states_are_kept_and_going_back_is_a_new_one() {
    let hub = Hub::with_people().await;
    hub.has_tiles("cara", &["todo"]);
    let arrange = async |y: u32| {
        let body = json!({ "pinned": [{ "widget": "todo", "x": 0, "y": y, "w": 4, "h": 3 }] }).to_string();
        hub.asks("cara", "PUT", "/api/layout", body).await.1["revision"].as_str().unwrap().to_owned()
    };
    let gone = arrange(0).await;
    let earlier = arrange(1).await;
    for y in 2..21 {
        arrange(y).await;
    }
    assert_eq!(messages(&hub).await.len(), 20);
    let back = async |sha: &str| hub.asks("cara", "POST", "/api/history/restore", json!({ "sha": sha }).to_string()).await;
    let unknown = back(&gone).await;
    assert_eq!((code(&unknown), unknown.1["error"]["message"].as_str().unwrap()), ((404, "unknown_commit"), &*format!("the history has no state {gone}")));
    assert_eq!(code(&back(&earlier[..6]).await), (404, "unknown_commit"));
    for wrong in ["HEAD", "abc", ""] {
        assert_eq!(code(&back(wrong).await), (400, "invalid_body"), "{wrong}");
    }
    let (status, said) = back(&earlier[..12]).await;
    assert_eq!((status, &said["outcome"]["sha"]), (202, &json!(earlier)));
    assert_eq!(json_of(&hub, "draft", "board.json")["pinned"][0]["y"], 1);
    let messages = messages(&hub).await;
    assert!(messages.len() == 20 && messages[0].starts_with("Restore the board from ") && messages[0].ends_with(&format!(" UTC ({})", &earlier[..7])), "{messages:?}");

    for (name, expected) in [("Todo", (400, "invalid_widget_name")), ("nothing", (404, "unknown_widget"))] {
        assert_eq!(code(&hub.asks("cara", "GET", &format!("/api/widgets/{name}/history"), "").await), expected);
    }
    assert_eq!(code(&hub.asks("cara", "POST", "/api/widgets/nothing/history/restore", json!({ "sha": earlier }).to_string()).await), (404, "unknown_commit"));
}

/// It may have been published by nobody.
#[tokio::test]
async fn what_is_in_the_draft_alone_never_gets_out() {
    let hub = Hub::with_people().await;
    hub.has("cara", View::Published, &[("board.json", r#"{ "version": 1, "pinned": [] }"#)]);
    hub.has_tiles_in("cara", View::Draft, &["secret"]);
    hub.asks("cara", "PUT", "/api/theme", r#"{ "version": 1, "mode": "dark" }"#).await;
    takes(&hub, "todo").await;
    let tiles = async |view| hub.boards.board("cara", view).await.unwrap().tiles.keys().map(|tile| tile.to_string()).collect::<Vec<_>>();
    assert_eq!((tiles(View::Draft).await, tiles(View::Published).await), (vec!["secret".to_owned(), "todo".into()], vec!["todo".to_owned()]));
}

#[tokio::test]
async fn a_file_that_cannot_be_changed_stays_as_it_is() {
    let hub = Hub::with_people().await;
    for view in [View::Draft, View::Published] {
        hub.has("cara", view, &[("board.json", "{ no"), ("widgets/todo/widget.json", r#"{ "version": 1, "title": "T" }"#), ("widgets/todo/index.html", "")]);
    }
    let (status, said) = hub.asks("cara", "PUT", "/api/layout", r#"{ "pinned": [] }"#).await;
    assert_eq!((status, &said["revision"], &said["outcome"]["ok"], &said["outcome"]["messageSaid"]["code"]), (202, &Value::Null, &json!(false), &json!("hubboard.unreadable")));
    assert_eq!(stored(&hub, "published", "board.json").unwrap(), "{ no");
    // The copy is there, though nobody can say where on the board.
    let taken = answer(hub.boards.change(&session("cara"), Edit::Take(copy("new"))).await.unwrap()).await;
    assert_eq!((&taken["outcome"]["ok"], &taken["outcome"]["messageSaid"]["code"], &taken["outcome"]["widget"]), (&json!(true), &json!("hubboard.unplaced"), &json!("new")));
    assert_eq!(taken["widget"], "new");
    assert_eq!(hub.asks("cara", "DELETE", "/api/widgets/todo", "").await.1["outcome"]["ok"], true);
}

/// A disk that damages files is not to lose them for good with the next change.
#[tokio::test]
async fn a_damaged_file_comes_back_from_a_copy_or_keeps_the_board_as_it_is() {
    let hub = Hub::with_people().await;
    takes(&hub, "todo").await;
    let before = whole(&hub, "published");
    let damage = |hub: &Hub, place: &str| {
        // The store and the other view may have the same file.
        let file = hub.data().join("users/cara").join(place);
        std::fs::remove_file(&file).unwrap();
        std::fs::write(file, "damaged").unwrap();
    };
    for view in ["draft", "published"] {
        damage(&hub, &format!("snapshots/{view}/widgets/todo/index.html"));
    }
    let hub = hub.again();
    hub.asks("cara", "PUT", "/api/theme", r#"{ "version": 1, "mode": "dark" }"#).await;
    assert_eq!(whole(&hub, "published")[2..], before[2..]);
    assert_eq!((hub.boards.files(&"cara".into()).await.unwrap().files.len(), hub.boards.files(&"ben".into()).await.unwrap().files.len()), (4, 0));
    let log = hub.log();
    let found = log.iter().filter(|line| line.starts_with("warn  boards.damaged account=@cara") && line.contains("found=1 lost=\"\"")).count();
    assert_eq!((found, log.len()), (2, 4), "{log:?}");

    // Now there is no copy at all.
    for view in ["draft", "published"] {
        damage(&hub, &format!("snapshots/{view}/widgets/todo/index.html"));
        damage(&hub, &format!("snapshots/{view}/widgets/todo/widget.json"));
    }
    std::fs::remove_dir_all(hub.data().join("users/cara/hub-history")).unwrap();
    _ = std::fs::remove_dir_all(hub.data().join("snapshots"));
    let hub = hub.again();
    let refused = hub.asks("cara", "PUT", "/api/theme", r#"{ "version": 1, "mode": "light" }"#).await;
    assert_eq!(code(&refused), (409, "board_damaged"));
    // Whoever takes the board along gets the rest, and learns which is missing.
    let along = hub.boards.files(&"cara".into()).await.unwrap();
    assert_eq!(along.files.keys().map(ToString::to_string).collect::<Vec<_>>(), ["board.json", "theme.json"]);
    assert_eq!(along.damaged.iter().collect::<Vec<_>>(), ["widgets/todo/index.html", "widgets/todo/widget.json"]);
    assert!(refused.1["error"]["message"].as_str().unwrap().contains("widgets/todo/index.html, widgets/todo/widget.json"), "{refused:?}");
    assert_eq!(hub.asks("cara", "DELETE", "/api/widgets/todo", "").await.0, 202);
    assert_eq!(hub.asks("cara", "PUT", "/api/theme", r#"{ "version": 1, "mode": "light" }"#).await.0, 202);
    hub.log();
}

#[tokio::test]
async fn so_much_is_kept_of_a_board_and_its_history_makes_room_first() {
    let hub = Hub::new(&[("MODE", "server"), ("UPLOADS_LIMIT_MB", "1")]);
    hub.add_people().await;
    let page = |letter: &str| {
        let mut take = copy("todo");
        take.files[1].content = letter.repeat(150_000);
        take
    };
    let takes = async |take: Take| hub.boards.change(&session("cara"), Edit::Take(take)).await;
    takes(page("a")).await.unwrap();
    takes(page("b")).await.unwrap();
    // The two views have it twice, and the history once.
    hub.asks("cara", "DELETE", "/api/widgets/todo", "").await;
    assert_eq!(messages(&hub).await.len(), 3);
    takes(page("c")).await.unwrap();
    assert!(messages(&hub).await.len() < 4);
    let refused = takes(page("d")).await.err().unwrap();
    assert_eq!(refused.code(), "board_full");
    assert!(refused.to_string().contains("may keep at most 1 MB, and this change would make it 2 MB; remove a tile to make room"), "{refused}");
    assert_eq!(hub.asks("cara", "DELETE", "/api/widgets/todo-2", "").await.0, 202);
}

#[tokio::test]
async fn sixty_changes_a_minute_are_made_on_the_hub() {
    let hub = Hub::with_people().await;
    hub.clock.set(Some(hub.clock.now()));
    let put = async || hub.asks("cara", "PUT", "/api/layout", r#"{ "pinned": [] }"#).await;
    for _ in 0..60 {
        assert_eq!(put().await.0, 202);
    }
    assert_eq!(code(&put().await), (429, "too_many_requests"));
    hub.clock.move_by(60_001);
    assert_eq!(put().await.0, 202);
}

#[tokio::test]
async fn only_the_person_at_the_board_changes_it() {
    let hub = Hub::with_people().await;
    let paths = [("PUT", "/api/layout"), ("PUT", "/api/theme"), ("DELETE", "/api/widgets/todo"), ("POST", "/api/history/restore"), ("GET", "/api/widgets/todo/history")];
    for (method, path) in paths {
        assert_eq!(hub.asks("", method, path, "{}").await.0, 401, "{path}");
        for token in ["bw_1", "br_chat", "bc_1", "ba_1"] {
            assert_eq!(hub.asks(token, method, path, "{}").await.0, 403, "{path} {token}");
        }
    }
    // The folder of a hub without accounts is changed there.
    let (hub, _folder) = Hub::of_folder(&[]);
    for (method, path) in paths {
        assert_eq!(hub.asks("", method, path, "{}").await.0, 404, "{path}");
    }
}

/// A workspace makes the change itself, and says how it went.
#[tokio::test]
async fn a_board_of_a_workspace_is_changed_there() {
    let hub = Hub::with_people().await;
    hub.has_tiles("anna", &["todo"]);
    hub.asks("anna", "PUT", "/api/data/gone", "1").await;
    let layout = r#"{"pinned":[{"widget":"todo","x":0,"y":0,"w":4,"h":3}]}"#;
    assert_eq!(code(&hub.asks("anna", "PUT", "/api/layout", layout).await), (409, "workspace_offline"));
    assert_eq!(code(&hub.asks("anna", "DELETE", "/api/widgets/todo", "").await), (409, "workspace_board"));
    // One that is away has its board all the same, and so has an account that has only a token.
    hub.sql("DELETE FROM workspace_tokens").await;
    assert_eq!(code(&hub.asks("anna", "PUT", "/api/layout", layout).await), (409, "workspace_offline"));

    let hub = Hub::new(&[("MODE", "server"), ("PAGES", "on")]);
    hub.add_people().await;
    hub.has_tiles("anna", &["todo"]);
    let mut runner = hub.answers("bw_1", "GET", "/api/workspace/triggers", "").await;
    hears(&mut runner, ": connected").await;
    let asked = async |runner: &mut _| -> Value { serde_json::from_str(hears(runner, "event: trigger").await.split_once("data: ").unwrap().1.trim()).unwrap() };
    let (status, said) = hub.asks("anna", "PUT", "/api/layout", layout).await;
    let trigger = asked(&mut runner).await;
    assert_eq!((status, &said), (202, &json!({ "trigger": trigger["id"] })));
    assert_eq!(trigger, json!({ "id": trigger["id"], "type": "board-edit", "layout": serde_json::from_str::<Value>(layout).unwrap() }));
    hub.asks("anna", "PUT", "/api/layout", r#"{ "page": null }"#).await;
    assert_eq!(asked(&mut runner).await["page"], Value::Null);
    hub.asks("anna", "PUT", "/api/theme", r#"{ "version": 1, "mode": "dark" }"#).await;
    assert_eq!(asked(&mut runner).await["theme"]["mode"], "dark");

    // Only what it said of its commits can be gone back to, by the whole name.
    hub.asks("bw_1", "PUT", "/api/workspace/history", crate::sent::commits()).await;
    let restore = async |path: &str, sha: &str| hub.asks("anna", "POST", path, json!({ "sha": sha }).to_string()).await;
    let unknown = restore("/api/history/restore", "abc1").await;
    assert_eq!((code(&unknown), unknown.1["error"]["message"].as_str().unwrap()), ((404, "unknown_commit"), "the history has no commit abc1"));
    restore("/api/history/restore", "abc122").await;
    assert_eq!(asked(&mut runner).await["sha"], "abc122");
    assert_eq!(code(&restore("/api/widgets/todo/history/restore", "abc122").await), (404, "unknown_commit"));
    assert_eq!(code(&restore("/api/widgets/plan/history/restore", "abc122").await), (404, "unknown_widget"));
    restore("/api/widgets/todo/history/restore", "abc123").await;
    let trigger = asked(&mut runner).await;
    assert_eq!((&trigger["sha"], &trigger["widget"]), (&json!("abc123"), &json!("todo")));
    let past = hub.asks("anna", "GET", "/api/widgets/old/history", "").await.1;
    assert_eq!((&past["title"], &past["onBoard"], &past["commits"][0]["dataVersion"]), (&json!("Old"), &json!(false), &Value::Null));
    let past = hub.asks("anna", "GET", "/api/widgets/todo/history", "").await.1;
    assert_eq!((&past["title"], &past["onBoard"], &past["dataVersion"]), (&json!("T"), &json!(true), &json!(1)));

    // It says under which name it has the copy, and the hub notes where that is from.
    let mut take = copy("todo");
    take.besides.insert("playbook".into(), json!("# Todo"));
    let changed = hub.boards.change(&session("anna"), Edit::Take(take)).await.unwrap();
    let is_taking = |who, entry| hub.boards.is_taking(who, entry);
    assert_eq!((is_taking("anna", "le_abcdefghijkl"), is_taking("anna", "le_another00000"), is_taking("cara", "le_abcdefghijkl")), (true, false, false));
    let trigger = asked(&mut runner).await;
    assert_eq!(
        (&trigger["type"], &trigger["entry"], &trigger["name"], &trigger["avoid"], &trigger["place"], &trigger["playbook"]),
        (&json!("library-take"), &json!("le_abcdefghijkl"), &json!("todo"), &json!([]), &json!(true), &json!("# Todo"))
    );
    assert_eq!(trigger["files"][1], json!({ "path": "index.html", "content": "<p>todo" }));
    let result = format!("/api/workspace/triggers/{}/result", trigger["id"].as_str().unwrap());
    assert_eq!(hub.asks("bw_1", "POST", &result, r#"{ "ok": true, "widget": "todo-2" }"#).await.0, 200);
    assert_eq!(changed.tile().await.as_deref(), Some("todo-2"));
    assert!(!is_taking("anna", "le_abcdefghijkl"));
    let noted = hub.kit.look_at_all(|everyone| Ok(everyone.db().query_row("SELECT count(*) FROM widget_origins WHERE widget = 'todo-2'", [], |row| row.get::<_, u32>(0))?));
    assert_eq!(noted.await.unwrap(), 1);
}

//! A board that goes from the hub into a workspace, and back.

use std::sync::Arc;

use serde_json::{Value, json};
use tilee_boards::origins::Origin;
use tilee_boards::{Edit, Take, View};
use tilee_kit::secrets;
use tilee_rules::taken::File;
use tilee_storage::{Back, WorkspaceMode};
use tilee_workspaces::MovedToHub;

use crate::hub::{Hub, code, hears, session};

const PUBLISHED: &str = "/api/workspace/snapshot/published";
const DRAFT: &str = "/api/workspace/snapshot/draft";
const MANIFEST: &str = r#"{ "version": 1, "title": "Notes" }"#;
const PAGE: &str = "<p>one\r\n<p>two\r\n";

/// Cara pairs a workspace of her own, which has the token `bw_cara` and has used it.
async fn pairs(hub: &Hub) {
    let token = secrets::hash("bw_cara");
    let moved = hub.kit.change_all(move |everyone| {
        everyone.set_workspace_token("cara", &token, true)?;
        everyone.db().execute("UPDATE workspace_tokens SET first_used_at = created_at", [])?;
        Ok(everyone.move_workspace("cara", WorkspaceMode::Byo)?)
    });
    moved.await.unwrap();
}

/// Cara goes back to a board on the hub. Nobody is told yet.
async fn goes_back(hub: &Hub) -> Back {
    let moved = hub.kit.change_all(|everyone| {
        everyone.end_workspace_token("cara", None)?;
        Ok(everyone.move_workspace("cara", WorkspaceMode::Hub)?)
    });
    moved.await.unwrap().unwrap().back.unwrap()
}

/// Everything is over that was begun beside a request.
async fn told(hub: &Hub, back: Back) {
    hub.kit.tell(&MovedToHub { account: "cara".into(), back });
    hub.kit.work.settled().await;
}

/// Cara's board is on the hub, with one tile that she made.
async fn with_notes() -> Hub {
    let hub = Hub::with_people().await;
    for view in [View::Draft, View::Published] {
        hub.has("cara", view, &[("board.json", r#"{"version":1,"pinned":[]}"#), ("widgets/notes/widget.json", MANIFEST), ("widgets/notes/index.html", PAGE)]);
    }
    hub
}

async fn handed(hub: &Hub) -> Value {
    let (status, said) = hub.asks("bw_cara", "GET", "/api/workspace/handover", "").await;
    assert_eq!(status, 200, "{said}");
    said["handover"].clone()
}

/// The workspace sends a board that is made from the hand-over `takes`.
async fn sends(hub: &Hub, path: &str, files: &Value, takes: &Value, not_taken: Value) -> (u16, Value) {
    let body = json!({ "commit": "abc123", "files": files, "notTaken": not_taken }).to_string();
    hub.asks_with("bw_cara", "PUT", path, &[("x-board-handover", takes.as_str().unwrap_or_default())], body).await
}

/// What Cara's settings say of the hand-over: whether it waits, what was not held, how many more boards are refused, and what
/// is kept for her.
async fn stands(hub: &Hub) -> [Value; 4] {
    let (status, said) = hub.asks("cara", "GET", "/api/me/workspace", "").await;
    assert_eq!((status, &said["mode"]), (200, &json!("byo")), "{said}");
    ["handover", "handoverNotHeld", "handoverTriesLeft", "handoverLeft"].map(|field| said[field].clone())
}

fn paths(files: &Value) -> Vec<&str> {
    files.as_array().unwrap().iter().map(|file| file["path"].as_str().unwrap()).collect()
}

#[tokio::test]
async fn a_workspace_takes_over_the_board_that_the_hub_kept() {
    let hub = with_notes().await;
    hub.asks("cara", "PUT", "/api/theme", r#"{ "version": 1, "mode": "dark" }"#).await;
    assert_eq!(hub.asks("bw_1", "GET", "/api/workspace/handover", "").await, (200, json!({ "handover": null })));
    assert_eq!(hub.asks("cara", "GET", "/api/workspace/handover", "").await.0, 403);
    pairs(&hub).await;
    // It is the workspace's from now on, and the hub changes nothing any more.
    assert_eq!(code(&hub.asks("cara", "PUT", "/api/theme", r#"{ "version": 1 }"#).await), (409, "workspace_offline"));
    let handed = handed(&hub).await;
    assert_eq!(handed["files"].as_object().unwrap().keys().collect::<Vec<_>>(), ["board.json", "theme.json", "widgets/notes/index.html", "widgets/notes/widget.json"]);
    assert_eq!((&handed["files"]["widgets/notes/index.html"], &handed["left"], &handed["fromOthers"]), (&json!(PAGE), &json!({}), &json!([])));

    assert_eq!(stands(&hub).await, [json!(true), json!([]), json!(0), Value::Null]);

    // Until then nothing else takes its place.
    let empty = json!({ "board.json": "{}" });
    for takes in [Value::Null, json!("0".repeat(40))] {
        for path in [DRAFT, PUBLISHED] {
            assert_eq!(code(&sends(&hub, path, &empty, &takes, json!([])).await), (409, "handover_pending"));
        }
    }
    // The draft is the workspace's own folder, which may have something else already.
    assert_eq!(sends(&hub, DRAFT, &empty, &handed["id"], json!([])).await.0, 200);

    let mut page = hub.answers("cara", "GET", "/api/events", "").await;
    let mut files = handed["files"].clone();
    files["widgets/notes/index.html"] = PAGE.replace("\r\n", "\n").into();
    files["widgets/more/widget.json"] = MANIFEST.into();
    assert_eq!(sends(&hub, PUBLISHED, &files, &handed["id"], json!([])).await, (200, json!({ "ok": true })));
    let heard = hears(&mut page, "event: workspace").await;
    assert!(heard.contains("event: history"), "{heard}");
    assert_eq!(hub.asks("bw_cara", "GET", "/api/workspace/handover", "").await.1, json!({ "handover": null }));
    assert_eq!(hub.asks("cara", "GET", "/api/history", "").await.1["commits"], json!([]));
    assert_eq!(code(&hub.asks("cara", "GET", "/api/me/workspace/left", "").await), (404, "not_found"));
    assert_eq!(stands(&hub).await, [json!(false), json!([]), json!(0), Value::Null]);
    // From now on every board is taken as it is.
    assert_eq!(sends(&hub, PUBLISHED, &empty, &Value::Null, json!([])).await.0, 200);
    assert!(!hub.data().join("users/cara/hub-history").exists());
}

#[tokio::test]
async fn what_a_workspace_does_not_take_is_kept_for_its_person_for_30_days() {
    let hub = with_notes().await;
    hub.clock.set(Some("2026-11-01T10:00:00Z".parse().unwrap()));
    pairs(&hub).await;
    let handed = handed(&hub).await;
    let mut files = handed["files"].clone();
    files.as_object_mut().unwrap().remove("widgets/notes/index.html");
    hub.news();
    let reason = "it has the value of the secret API_KEY,\nwhich the workspace cannot publish";
    assert_eq!(sends(&hub, PUBLISHED, &files, &handed["id"], json!([{ "path": "widgets/notes/index.html", "reason": reason }])).await.0, 200);
    let news = hub.news();
    assert!(news[1].contains("but not all of it: widgets/notes/index.html. These files are kept for you until 2026-12-01"), "{news:?}");

    let left = hub.answers("cara", "GET", "/api/me/workspace/left", "").await;
    assert_eq!(left.headers()["content-disposition"], "attachment; filename=\"board-not-taken-2026-11-01.json\"");
    let left = hub.asks("cara", "GET", "/api/me/workspace/left", "").await.1;
    let file = json!({ "path": "widgets/notes/index.html", "reason": reason.replace('\n', " "), "text": PAGE });
    let expected = json!({ "handover": handed["id"], "at": "2026-11-01T10:00:00.000Z", "until": "2026-12-01T10:00:00.000Z", "by": "workspace", "files": [file] });
    assert_eq!(left, expected);
    let mut named = expected;
    named.as_object_mut().unwrap().remove("handover");
    named["files"][0].as_object_mut().unwrap().remove("text");
    assert_eq!(stands(&hub).await, [json!(false), json!([]), json!(0), named]);
    assert_eq!(hub.asks("ben", "GET", "/api/me/workspace/left", "").await.0, 404);
    assert_eq!(hub.asks("bw_cara", "GET", "/api/me/workspace/left", "").await.0, 403);
    hub.clock.move_by(30 * 86_400_000 - 1);
    assert_eq!(hub.asks("cara", "GET", "/api/me/workspace/left", "").await.0, 200);
    hub.clock.move_by(1);
    assert_eq!(hub.asks("cara", "GET", "/api/me/workspace/left", "").await.0, 404);
    assert!(!hub.data().join("users/cara/handover-left.json").exists());
    assert_eq!(hub.log(), ["info  workspace.handover-left account=@cara files=1"]);
}

#[tokio::test]
async fn a_board_without_what_was_handed_over_is_refused_three_times() {
    let hub = with_notes().await;
    pairs(&hub).await;
    let handed = handed(&hub).await;
    let files = json!({ "board.json": handed["files"]["board.json"], "widgets/notes/widget.json": "{}" });
    hub.news();
    for left in [2, 1, 0] {
        let refused = sends(&hub, PUBLISHED, &files, &handed["id"], json!([])).await;
        assert_eq!(code(&refused), (409, "handover_not_held"));
        let not_held = json!([{ "path": "widgets/notes/index.html", "why": "missing" }, { "path": "widgets/notes/widget.json", "why": "different" }]);
        assert_eq!(refused.1["error"]["notHeld"], not_held);
        assert_eq!(stands(&hub).await, [json!(true), not_held, json!(left), Value::Null]);
        let message = refused.1["error"]["message"].as_str().unwrap();
        assert!(message.contains("(widgets/notes/index.html: the workspace did not upload it, and 1 more)") && message.contains(&format!("after {left} more such")), "{message}");
    }
    // The person is told once.
    let news = hub.news();
    assert!(news.len() == 1 && news[0].contains("it did not keep widgets/notes/index.html, widgets/notes/widget.json as"), "{news:?}");
    assert_eq!(sends(&hub, PUBLISHED, &files, &handed["id"], json!([])).await.0, 200);
    let left = hub.asks("cara", "GET", "/api/me/workspace/left", "").await.1;
    assert_eq!((&left["by"], paths(&left["files"])), (&json!("tries"), vec!["widgets/notes/index.html", "widgets/notes/widget.json"]));
    assert_eq!(left["files"][1]["reason"], "the workspace uploaded another text of it");
    assert!(!hub.data().join("users/cara/handover.json").exists());
    assert_eq!(hub.log(), ["info  workspace.handover-waits account=@cara files=2", "info  workspace.handover-left account=@cara files=2"]);

    for (wrong, message) in [
        (json!({}), "notTaken must be a list of at most 500 { \"path\", \"reason\" }"),
        (json!([{ "path": "board.json", "reason": "" }, { "path": "../x", "reason": "" }]), "notTaken[1] must be { \"path\": a snapshot's path, \"reason\": \"...\" }"),
    ] {
        let refused = sends(&hub, PUBLISHED, &files, &Value::Null, wrong).await;
        assert_eq!((code(&refused), refused.1["error"]["message"].as_str().unwrap()), ((400, "invalid_body"), message));
    }
}

/// A tile that is somebody else's work stays that through everything, as long as nobody changed it.
#[tokio::test]
async fn a_tile_as_it_was_taken_is_judged_when_it_is_handed_over() {
    let hub = with_notes().await;
    let takes = async |name: &str, manifest: &str| {
        let file = |path: &str, content: &str| File { path: path.into(), content: content.into() };
        let take = Take {
            id: "take-1".into(),
            origin: Origin::Starter { entry: "st_x".into() },
            version: 1,
            title: name.into(),
            name: name.try_into().unwrap(),
            files: vec![file("widget.json", manifest), file("index.html", "<p>taken")],
            place: true,
            project: None,
            playbook: None,
        };
        hub.boards.change(&session("cara"), Edit::Take(take)).await.unwrap();
    };
    takes("plain", r#"{ "version": 1, "title": "Plain" }"#).await;
    takes("reader", r#"{ "version": 1, "title": "Reader", "queries": { "all": { "sql": "select * from notes" } } }"#).await;
    // It went, and came back.
    let removed = hub.asks("cara", "DELETE", "/api/widgets/plain", "").await.1;
    hub.asks("cara", "POST", "/api/widgets/plain/history/restore", json!({ "sha": removed["revision"] }).to_string()).await;
    pairs(&hub).await;
    let handed = handed(&hub).await;
    assert_eq!(handed["fromOthers"], json!(["plain", "reader"]));
    assert_eq!(handed["left"].as_object().unwrap().keys().collect::<Vec<_>>(), ["reader"]);
    assert!(handed["files"].get("widgets/plain/index.html").is_some() && handed["files"].get("widgets/reader/index.html").is_none());
    assert_eq!(sends(&hub, PUBLISHED, &handed["files"], &handed["id"], json!([])).await.0, 200);
    let left = hub.asks("cara", "GET", "/api/me/workspace/left", "").await.1;
    assert_eq!((&left["by"], paths(&left["files"])), (&json!("workspace"), vec!["widgets/reader/index.html", "widgets/reader/widget.json"]));
    hub.log();
}

#[tokio::test]
async fn a_board_that_was_never_on_the_hub_is_not_waited_for() {
    let hub = Hub::with_people().await;
    pairs(&hub).await;
    assert_eq!(handed(&hub).await, Value::Null);
    assert_eq!(sends(&hub, PUBLISHED, &json!({}), &Value::Null, json!([])).await.0, 200);
}

/// The hub goes on from what the workspace published. What its builder had not published is not to get out by a change here.
#[tokio::test]
async fn a_board_comes_back_as_it_was_published() {
    let hub = with_notes().await;
    pairs(&hub).await;
    let handed = handed(&hub).await;
    let id = &handed["id"];
    let mut files = handed["files"].clone();
    files["widgets/new/widget.json"] = MANIFEST.into();
    files["widgets/new/index.html"] = "<p>".into();
    sends(&hub, PUBLISHED, &files, id, json!([])).await;
    files["widgets/secret/widget.json"] = MANIFEST.into();
    files["widgets/secret/index.html"] = "<p>".into();
    files["playbooks/new.md"] = "# New".into();
    sends(&hub, DRAFT, &files, id, json!([])).await;

    let tiles = async |hub: &Hub, view| hub.boards.board("cara", view).await.unwrap().tiles.keys().map(|tile| tile.to_string()).collect::<Vec<_>>();
    let back = goes_back(&hub).await;
    assert_eq!((back, tiles(&hub, View::Draft).await), (Back::Taken, vec!["new".into(), "notes".into(), "secret".into()]));
    told(&hub, back).await;
    assert_eq!((tiles(&hub, View::Draft).await, tiles(&hub, View::Published).await), (vec!["new".into(), "notes".into()], vec!["new".into(), "notes".into()]));
    let history = hub.asks("cara", "GET", "/api/history", "").await.1;
    assert_eq!((&history["commits"][0]["message"], history["commits"].as_array().unwrap().len()), (&json!("The board as it was published by the workspace"), 1));
    assert_eq!(hub.asks("cara", "DELETE", "/api/widgets/new", "").await.0, 202);

    // Nobody was there when it came back again: the next hub does it, or the next change.
    works_there_for_a_while(&hub).await;
    let hub = hub.again();
    hub.kit.work.settled().await;
    assert_eq!(tiles(&hub, View::Draft).await, ["one"]);
    works_there_for_a_while(&hub).await;
    assert_eq!(hub.asks("cara", "PUT", "/api/theme", r#"{ "version": 1, "mode": "dark" }"#).await.0, 202);
    assert_eq!(tiles(&hub, View::Draft).await, ["one"]);
    let messages = hub.asks("cara", "GET", "/api/history", "").await.1["commits"].clone();
    assert_eq!(messages.as_array().unwrap().len(), 2);
}

/// A look of the person's own goes along both ways, with the theme that names it.
#[tokio::test]
async fn a_look_goes_into_the_workspace_and_comes_back() {
    let hub = with_notes().await;
    let look = r##"{ "title": "Slate", "base": "lines", "light": { "bg": "#ffffff", "surface": "#ffffff", "fg": "#101820", "muted": "#303840", "border": "#303840" }, "dark": { "bg": "#101820", "surface": "#101820", "fg": "#ffffff", "muted": "#d0d8e0", "border": "#d0d8e0" } }"##;
    hub.boards.change(&session("cara"), Edit::Look { name: "slate".try_into().unwrap(), text: Some(look.into()), wear: None }).await.unwrap();
    assert_eq!(hub.asks("cara", "PUT", "/api/theme", r#"{ "version": 1, "style": "lines", "look": "slate" }"#).await.0, 202);
    pairs(&hub).await;
    let handed = handed(&hub).await;
    assert_eq!(handed["files"]["looks/slate.json"], look);
    sends(&hub, PUBLISHED, &handed["files"], &handed["id"], json!([])).await;
    let back = goes_back(&hub).await;
    told(&hub, back).await;
    let board = hub.asks("cara", "GET", "/api/board", "").await.1;
    assert_eq!((&board["theme"]["look"], &board["looks"][0]["title"], &board["theme"]["wears"]["dark"]["bg"]), (&json!("slate"), &json!("Slate"), &json!("#101820")));
}

/// Cara has a workspace again, which publishes one tile and begins another one, and goes back.
async fn works_there_for_a_while(hub: &Hub) {
    pairs(hub).await;
    let handed = handed(hub).await;
    sends(hub, PUBLISHED, &handed["files"], &handed["id"], json!([])).await;
    sends(hub, PUBLISHED, &files_of(&["one"]), &Value::Null, json!([])).await;
    sends(hub, DRAFT, &files_of(&["one", "two"]), &Value::Null, json!([])).await;
    assert_eq!(goes_back(hub).await, Back::Taken);
}

fn files_of(tiles: &[&str]) -> Value {
    let files = tiles.iter().flat_map(|tile| [(format!("widgets/{tile}/widget.json"), json!(MANIFEST)), (format!("widgets/{tile}/index.html"), json!("<p>"))]);
    files.chain([("board.json".to_owned(), json!(r#"{"version":1,"pinned":[]}"#))]).collect()
}

/// No workspace took it over meanwhile, so it is as the hub had it, with all its states.
#[tokio::test]
async fn a_board_that_waited_comes_back_as_it_was() {
    let hub = with_notes().await;
    hub.asks("cara", "PUT", "/api/theme", r#"{ "version": 1, "mode": "dark" }"#).await;
    pairs(&hub).await;
    let id = handed(&hub).await["id"].clone();
    sends(&hub, DRAFT, &files_of(&["other"]), &id, json!([])).await;
    let back = goes_back(&hub).await;
    assert_eq!(back, Back::Waited);
    told(&hub, back).await;
    let board = hub.asks("cara", "GET", "/api/board", "").await.1;
    assert_eq!((board["widgets"].as_object().unwrap().keys().map(String::as_str).collect::<Vec<_>>(), &board["hasUnpublishedChanges"]), (vec!["notes"], &json!(false)));
    assert_eq!(hub.asks("cara", "GET", "/api/history", "").await.1["commits"][0]["message"], "Change the look of the board");
}

#[tokio::test]
async fn an_upload_on_its_way_when_the_workspace_goes_is_not_kept() {
    let hub = Arc::new(with_notes().await);
    pairs(&hub).await;
    let handed = handed(&hub).await;
    let body = json!({ "files": handed["files"] }).to_string();
    let goes = Arc::clone(&hub);
    let body = axum::body::Body::from_stream(futures_util::stream::once(async move {
        goes_back(&goes).await;
        Ok::<_, std::io::Error>(body)
    }));
    let refused = hub.asks_with("bw_cara", "PUT", PUBLISHED, &[("x-board-handover", handed["id"].as_str().unwrap())], body).await;
    assert_eq!(code(&refused), (401, "invalid_token"));
}

#[tokio::test]
async fn an_operator_ends_a_wait_that_does_not_end_by_itself() {
    let hub = with_notes().await;
    pairs(&hub).await;
    let (code, said) = hub.admin(&["end-handover", "cara"]).await;
    assert!(code == 0 && said.contains("Ended the hand-over of \"cara\"") && said.contains("(3 files) is kept for \"cara\" until 20"), "{said}");
    assert_eq!(hub.asks("cara", "GET", "/api/board", "").await.1["widgets"].as_object().unwrap().len(), 1);
    let left = hub.asks("cara", "GET", "/api/me/workspace/left", "").await.1;
    assert_eq!((&left["by"], left["files"].as_array().unwrap().len()), (&json!("administrator"), 3));
    assert_eq!(sends(&hub, PUBLISHED, &json!({}), &Value::Null, json!([])).await.0, 200);
    let (code, said) = hub.admin(&["end-handover", "cara"]).await;
    assert!(code == 0 && said.contains("nothing to end"), "{said}");
    assert_eq!((hub.admin(&["end-handover", "nobody"]).await.0, hub.admin(&["end-handover"]).await.0), (1, 2));
}

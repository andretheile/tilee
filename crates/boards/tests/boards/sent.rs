//! What a workspace sends: its board, and what it says of its commits.

use std::sync::Arc;
use std::task::Poll;

use axum::body::Body;
use futures_util::stream;
use serde_json::{Value, json};
use tilee_boards::View;

use crate::hub::{Hub, code, hears, tile};

pub const DRAFT: &str = "/api/workspace/snapshot/draft";
pub const PUBLISHED: &str = "/api/workspace/snapshot/published";

/// A board of these tiles, each with its page.
pub fn board(tiles: &[(&str, &str)]) -> String {
    let files = tiles.iter().flat_map(|(name, page)| {
        let described = json!({ "version": 1, "title": name }).to_string();
        [(format!("widgets/{name}/widget.json"), described), (format!("widgets/{name}/index.html"), (*page).to_owned())]
    });
    json!({ "commit": "abc123", "files": files.collect::<std::collections::BTreeMap<_, _>>() }).to_string()
}

#[tokio::test]
async fn a_board_takes_the_place_of_the_one_before() {
    let hub = Hub::with_people().await;
    let mut page = hub.answers("anna", "GET", "/api/events", "").await;
    assert_eq!(hub.asks("bw_1", "PUT", DRAFT, board(&[("todo", "<p>1"), ("plan", "<p>")])).await, (200, json!({ "ok": true })));
    assert_eq!(hub.news(), ["anna's draft: [plan todo], was [], beside []"]);
    let first = hears(&mut page, "event: board").await;
    assert!(first.ends_with("event: board\ndata: {\"view\":\"draft\"}\n\n") && !first.contains("event: widget"), "{first}");

    // Only the page of a tile is another one.
    hub.asks("bw_1", "PUT", PUBLISHED, board(&[("todo", "<p>1"), ("plan", "<p>")])).await;
    hears(&mut page, r#"{"view":"published"}"#).await;
    hub.asks("bw_1", "PUT", PUBLISHED, board(&[("todo", "<p>2"), ("plan", "<p>")])).await;
    let second = hears(&mut page, "event: board").await;
    let revision = hub.boards.board("anna", View::Published).await.unwrap().tiles["todo"].revision.clone();
    assert_eq!(
        second,
        format!("event: widget\ndata: {{\"name\":\"todo\",\"revision\":\"{revision}\",\"view\":\"published\"}}\n\nevent: board\ndata: {{\"view\":\"published\"}}\n\n")
    );

    // As long as it differs from the draft anyway, a page has nothing else to learn.
    hub.asks("bw_1", "PUT", PUBLISHED, board(&[("todo", "<p>3"), ("plan", "<p>")])).await;
    hub.asks("anna", "PUT", "/api/data/todo", "1").await;
    let third = hears(&mut page, "event: data").await;
    assert!(third.contains("event: widget") && !third.contains("event: board"), "{third}");

    // It is on the disk, and read from there by the next hub.
    let there = std::fs::read_to_string(hub.data().join("users/anna/snapshots/published/widgets/todo/index.html")).unwrap();
    assert_eq!(there, "<p>3");
}

#[tokio::test]
async fn what_a_tile_held_is_kept_for_a_while_after_it_left() {
    let hub = Hub::with_people().await;
    hub.has_tiles("anna", &["todo", "plan"]);
    hub.asks("anna", "PUT", "/api/data/plan", "1").await;
    let held = async || hub.boards.contents(&tile("anna", "plan"), true).await.unwrap().data.map(|data| data.get().to_owned());
    let send = async |view: &str| assert_eq!(hub.asks("bw_1", "PUT", view, board(&[("todo", "<p>")])).await.0, 200);
    // It is still on the other view.
    send(DRAFT).await;
    hub.clock.move_by(8 * 86_400_000);
    send(DRAFT).await;
    assert_eq!(held().await, Some("1".into()));
    send(PUBLISHED).await;
    hub.clock.move_by(6 * 86_400_000);
    send(PUBLISHED).await;
    assert_eq!(held().await, Some("1".into()));
    hub.clock.move_by(2 * 86_400_000);
    send(PUBLISHED).await;
    assert_eq!(held().await, None);
}

#[tokio::test]
async fn what_is_refused_changes_nothing() {
    let hub = Hub::new(&[("MODE", "server"), ("UPLOADS_LIMIT_MB", "1")]);
    hub.add_people().await;
    hub.has_tiles("anna", &["todo"]);
    let put = async |path: &str, body: String| hub.asks("bw_1", "PUT", path, body).await;
    assert_eq!(code(&put("/api/workspace/snapshot/other", board(&[])).await), (404, "unknown_snapshot"));
    assert_eq!(code(&put(PUBLISHED, json!({ "files": { "playbooks/todo.md": "" } }).to_string()).await), (400, "invalid_path"));
    assert_eq!(hub.asks("anna", "PUT", DRAFT, board(&[])).await.0, 403);

    // What it keeps on the hub is no more than a megabyte, and that is told once.
    let large = "x".repeat(600_000);
    assert_eq!(put(DRAFT, board(&[("todo", &large)])).await.0, 200);
    hub.news();
    let full = put(PUBLISHED, board(&[("todo", &large)])).await;
    assert_eq!(code(&full), (413, "workspace_uploads_full"));
    assert!(full.1["error"]["message"].as_str().unwrap().contains("may take at most 1 MB on the hub, and this one would make it 2 MB"), "{full:?}");
    put(PUBLISHED, board(&[("todo", &large)])).await;
    let news = hub.news();
    assert!(news.len() == 1 && news[0].starts_with("anna is told: The last change to your board was not taken") && news[0].contains("would take 2 MB"), "{news:?}");
    assert_eq!(hub.boards.board("anna", View::Published).await.unwrap().tiles["todo"].page(), Some("<p>"));

    // What another area keeps counts too. An account that has too much may still send what is smaller.
    hub.boards.space().counts(|_| Box::pin(async { Ok(1_000_000) }));
    assert_eq!(code(&put(DRAFT, board(&[("todo", &format!("{large}y"))])).await), (413, "workspace_uploads_full"));
    assert_eq!(put(DRAFT, board(&[("todo", &large[1..])])).await.0, 200);
}

#[tokio::test]
async fn so_much_comes_in_at_once_and_so_often() {
    let hub = Hub::with_people().await;
    hub.clock.set(Some(hub.clock.now()));
    let hub = Arc::new(hub);
    let (arrives, mut arrived) = tokio::sync::mpsc::unbounded_channel();
    let waits = |n: u32| {
        let (hub, arrives) = (Arc::clone(&hub), arrives.clone());
        // It is read only once it has its place.
        let body = stream::poll_fn(move |_| {
            _ = arrives.send(n);
            Poll::<Option<Result<&[u8], std::io::Error>>>::Pending
        });
        tokio::spawn(async move { hub.asks("bw_1", "PUT", DRAFT, Body::from_stream(body)).await })
    };
    let waiting = [waits(1), waits(2)];
    let mut there = std::collections::BTreeSet::new();
    while there.len() < 2 {
        there.insert(arrived.recv().await.unwrap());
    }
    let refused = hub.answers("bw_1", "PUT", DRAFT, "{").await;
    assert_eq!((refused.status().as_u16(), refused.headers()["retry-after"].to_str().unwrap()), (503, "10"));
    for waiting in waiting {
        waiting.abort();
        _ = waiting.await;
    }
    hub.clock.move_by(60_001);
    for _ in 0..30 {
        assert_eq!(hub.asks("bw_1", "PUT", DRAFT, board(&[])).await.0, 200);
    }
    assert_eq!(code(&hub.asks("bw_1", "PUT", DRAFT, board(&[])).await), (429, "too_many_requests"));
}

#[tokio::test]
async fn nothing_stays_of_an_account_that_was_deleted_meanwhile() {
    let hub = Arc::new(Hub::with_people().await);
    for (path, body) in [(DRAFT, board(&[("todo", "<p>")])), ("/api/workspace/history", commits())] {
        let deletes = Arc::clone(&hub);
        let body = stream::once(async move {
            deletes.sql("UPDATE users SET suspended_at = '2026-01-01T00:00:00.000Z' WHERE id = 'anna'").await;
            Ok::<_, std::io::Error>(body)
        });
        assert_eq!(code(&hub.asks("bw_1", "PUT", path, Body::from_stream(body)).await), (401, "invalid_token"));
        assert!(!hub.data().join("users/anna").exists(), "{path}");
        hub.sql("UPDATE users SET suspended_at = NULL WHERE id = 'anna'").await;
    }
    assert!(hub.news().is_empty());
}

pub fn commits() -> String {
    let commit = |sha: &str, more: Value| {
        let mut commit = json!({ "sha": sha, "message": "Add a tile", "at": "2026-12-24T08:00:00+01:00", "author": "Anna" });
        commit.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        commit
    };
    json!({
        "head": "abc123",
        "commits": [commit("abc123", json!({ "widgets": ["todo"] })), commit("abc122", json!({}))],
        "widgets": { "todo": [commit("abc123", json!({ "dataVersion": 2 }))], "old": [commit("abc122", json!({}))] },
        "removedWidgets": { "old": { "removed": "abc123", "title": "Old" }, "unknown": { "removed": "abc123", "title": "U" } },
    })
    .to_string()
}

#[tokio::test]
async fn the_page_shows_what_the_workspace_says_of_its_commits() {
    let hub = Hub::with_people().await;
    let nothing = json!({ "head": null, "commits": [], "removedWidgets": {}, "workspace": { "online": false, "lastSeen": null } });
    assert_eq!(hub.asks("anna", "GET", "/api/history", "").await, (200, nothing));
    let mut page = hub.answers("anna", "GET", "/api/events", "").await;
    for _ in 0..2 {
        assert_eq!(hub.asks("bw_1", "PUT", "/api/workspace/history", commits()).await, (200, json!({ "ok": true })));
    }
    let history = hub.asks("anna", "GET", "/api/history", "").await.1;
    assert_eq!((&history["head"], &history["commits"][0]["widgets"], &history["commits"][1]["at"]), (&json!("abc123"), &json!(["todo"]), &json!("2026-12-24T08:00:00+01:00")));
    assert_eq!(history["removedWidgets"], json!({ "old": { "removed": "abc123", "title": "Old" } }));
    // The same once more is no news.
    hub.has_tiles("anna", &["todo"]);
    hub.asks("anna", "PUT", "/api/data/todo", "1").await;
    assert_eq!(hears(&mut page, "event: data").await.matches("event: history").count(), 1);

    let refused = async |change: Value| {
        let mut commits: Value = serde_json::from_str(&commits()).unwrap();
        commits.as_object_mut().unwrap().extend(change.as_object().unwrap().clone());
        let answer = hub.asks("bw_1", "PUT", "/api/workspace/history", commits.to_string()).await;
        assert_eq!(code(&answer), (400, "invalid_body"));
        answer.1["error"]["message"].as_str().unwrap().to_owned()
    };
    assert_eq!(refused(json!({ "head": "HEAD" })).await, "head: must be a commit sha");
    assert_eq!(
        refused(json!({ "commits": [{ "sha": "abcd", "message": "", "at": "yesterday", "author": "" }] })).await,
        "commits[0].at: must be an ISO 8601 date and time with a time zone"
    );
}

#[tokio::test]
async fn boards_that_have_the_same_page_share_it_on_the_disk() {
    use std::os::unix::fs::MetadataExt as _;

    let hub = Hub::with_people().await;
    hub.asks("bw_1", "PUT", DRAFT, board(&[("todo", "<p>")])).await;
    hub.has_tiles("ben", &["todo"]);
    assert!(hub.kit.work.round("snapshots").await);
    let file = |who: &str| std::fs::metadata(hub.data().join(format!("users/{who}/snapshots/draft/widgets/todo/index.html"))).unwrap().ino();
    assert_eq!(file("anna"), file("ben"));
    let log = hub.log();
    assert!(log.len() == 1 && log[0].starts_with("info  snapshots.collected removed=0 bytes=0 leftovers=0 shared="), "{log:?}");

    // Beside the hub, an operator has removed what no board has any more.
    hub.has_tiles("ben", &[]);
    hub.asks("bw_1", "PUT", DRAFT, board(&[("todo", "<p>other")])).await;
    let (code, said) = hub.admin(&["gc-snapshots"]).await;
    let expected = "store: 1 files kept; removed 2 that no board uses (33 bytes) and 0 leftovers of interrupted uploads\nsharing: on";
    assert_eq!((code, &*said), (0, expected));
    assert_eq!(hub.admin(&["gc-snapshots", "now"]).await.0, 2);
}

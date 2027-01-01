//! Files that a workspace gives: what is taken, who gets it at the tiles' address, and when it goes.

use std::fs;
use std::sync::{Arc, Mutex};

use axum::body::{Body, Bytes};
use serde_json::{Value, json};
use tilee_boards::{Address, View};
use tilee_channels::{Channel, Message, To};
use tilee_kit::archive::{How, With};
use tilee_kit::clients::Client;
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Deleted, Kit, Time, secrets};
use tilee_stand_ins::TelegramStandIn;
use tilee_storage::Visitor;
use tilee_tiles::ShownAnew;

use crate::hub::{Got, Hub, TILES, tile};

const FILES: &str = "/api/workspace/files";
const PNG: &[u8] = b"\x89PNG\r\n\x1a\nwhatever";
const OWNER_DRAFT: (&str, View) = ("todo", View::Draft);
const LINK: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const HOUR: i64 = 60 * 60_000;
const DAY: i64 = 24 * HOUR;

/// Anna's board: `todo` in both views, on her page, shared with Ben and behind a link; `new` only in the draft.
async fn hub() -> Hub {
    with(&[]).await
}

async fn with(env: &[(&str, &str)]) -> Hub {
    let hub = Hub::with(env).await;
    hub.has("anna", View::Draft, "{}", &[("todo", "<p>draft</p>"), ("new", "<p>new</p>")]);
    hub.has("anna", View::Published, "{}", &[("todo", "<p>published</p>")]);
    hub.has("ben", View::Draft, "{}", &[]);
    hub.sql(&format!(
        "INSERT INTO pages (user_id, enabled, about, indexing, background, listed, updated_at) VALUES ('anna', 1, '', 0, 0, 0, '2026-01-01T00:00:00.000Z');
         INSERT INTO page_shares (owner_id, widget) VALUES ('anna', 'todo');
         INSERT INTO person_shares (owner_id, widget, person_id, access, shared_at) VALUES ('anna', 'todo', 'ben', 'view', '2026-01-01T00:00:00.000Z');
         INSERT INTO public_links (owner_id, widget, token, hash, created_at) VALUES ('anna', 'todo', 'secret', '{LINK}', '2026-01-01T00:00:00.000Z');"
    ))
    .await;
    hub
}

async fn gives(hub: &Hub, headers: &[(&str, &str)], bytes: &[u8]) -> (u16, Value) {
    let length = bytes.len().to_string();
    let got = hub.answers_with(&[&[("content-length", &*length)], headers].concat(), "bw_anna", "POST", FILES, bytes.to_vec()).await;
    (got.status, serde_json::from_slice(&got.body).unwrap())
}

async fn gives_to_tile(hub: &Hub, tile: &str, key: &str, bytes: &[u8]) -> (u16, Value) {
    gives(hub, &[("x-file-widget", tile), ("x-file-key", key)], bytes).await
}

/// The files that Anna has, as her page lists them.
async fn listed(hub: &Hub) -> Value {
    let (status, all) = hub.asks("anna", "GET", "/api/files", "").await;
    assert_eq!(status, 200, "{all}");
    assert_eq!(hub.asks("bw_anna", "GET", FILES, "").await, (200, all.clone()));
    all
}

/// How many pictures of tiles there are, and in about how many days each of those goes that do.
async fn left(hub: &Hub) -> (usize, Vec<i64>) {
    let all = listed(hub).await;
    let pictures: Vec<_> = all["files"].as_array().unwrap().iter().filter(|file| file["kind"] == "widget").collect();
    let goes = |file: &&Value| serde_json::from_value::<Option<Time>>(file["expiresAt"].clone()).unwrap();
    let mut days: Vec<_> = pictures.iter().filter_map(|file| Some((goes(file)?.0 - hub.clock.now().0 + DAY / 2) / DAY)).collect();
    days.sort_unstable();
    (pictures.len(), days)
}

/// The names of the files that are on the disk of an account.
fn on_disk(hub: &Hub, account: &str) -> Vec<String> {
    let mut names: Vec<_> =
        fs::read_dir(hub.data().join("users").join(account).join("given")).map_or(Vec::new(), |files| files.map(|file| file.unwrap().file_name().into_string().unwrap()).collect());
    names.sort();
    names
}

/// What is on its way from anybody.
fn arriving(hub: &Hub) -> usize {
    fs::read_dir(hub.data().join("given-arriving")).unwrap().count()
}

/// Where the document at this address finds the picture that it knows by a key.
async fn picture(hub: &Hub, address: Address, key: &str) -> String {
    let settings = hub.gets(&hub.frame(address), &[]).await.settings();
    settings["pictures"][key].as_str().unwrap_or_else(|| panic!("{settings}")).strip_prefix(TILES).unwrap().to_owned()
}

fn own((name, view): (&str, View)) -> Address {
    Address::Own { tile: tile("anna", name), view }
}

/// Where the chat finds a file for a session.
fn of_chat(kit: &Kit, id: &Value, session: &str) -> String {
    format!("/f/{}", kit.seal_steadily("given", &json!({ "k": "cf", "o": "anna", "id": id, "s": secrets::hash(session) })))
}

fn code((status, body): &(u16, Value)) -> (u16, &str, &str) {
    (*status, body["error"]["code"].as_str().unwrap_or_default(), body["error"]["message"].as_str().unwrap_or_default())
}

#[track_caller]
fn refused(got: &Got) -> (u16, String) {
    assert_eq!((got.header("content-security-policy"), got.header("cache-control")), ("default-src 'none'; frame-ancestors 'none'; sandbox", "no-store"));
    assert_eq!((got.header("cross-origin-resource-policy"), got.header("x-content-type-options"), got.header("x-robots-tag")), ("cross-origin", "nosniff", "noindex, nofollow"));
    (got.status, got.text())
}

#[tokio::test]
async fn a_file_for_the_person_is_saved_by_a_browser_and_never_shown() {
    let hub = hub().await;
    let (status, given) = gives(&hub, &[("x-file-name", "Gr%C3%B6%C3%9Fe.html")], b"<script>1</script>").await;
    let id = given["id"].as_str().unwrap();
    assert_eq!((status, &given), (201, &json!({ "id": id, "ref": format!("file:{id}"), "name": "Größe.html", "size": 18, "picture": false, "type": "application/octet-stream" })));
    let all = listed(&hub).await;
    let [created, expires] = ["createdAt", "expiresAt"].map(|at| all["files"][0][at].as_str().unwrap().parse::<Time>().unwrap());
    assert_eq!(expires.0 - created.0, 30 * DAY);
    let file = json!({
        "id": id, "ref": format!("file:{id}"), "kind": "chat", "name": "Größe.html", "size": 18, "picture": false, "type": "application/octet-stream", "widget": null, "key": null,
        "createdAt": created.to_string(), "expiresAt": expires.to_string(), "expired": false,
    });
    assert_eq!((&all["files"], &all["used"], &all["limit"]), (&json!([file]), &json!(18), &json!(100 * 1024 * 1024)));
    // With the boards.
    assert!(all["kept"].as_u64().unwrap() > 18, "{all}");
    assert_eq!((on_disk(&hub, "anna"), arriving(&hub)), (vec![id.to_owned()], 0));

    let address = of_chat(&hub.kit, &given["id"], "anna");
    for destination in ["document", "empty"] {
        let got = hub.gets(&address, &[("sec-fetch-dest", destination)]).await;
        assert_eq!((got.status, &*got.body), (200, &b"<script>1</script>"[..]));
        assert_eq!(got.header("content-disposition"), "attachment; filename=\"Gr__e.html\"; filename*=UTF-8''Gr%C3%B6%C3%9Fe.html");
        assert_eq!((got.header("content-type"), got.header("cache-control")), ("application/octet-stream", "no-store"));
        assert_eq!((got.header("content-security-policy"), got.header("access-control-allow-origin")), ("default-src 'none'; frame-ancestors 'none'; sandbox", ""));
    }
    let framed = hub.gets(&address, &[("sec-fetch-dest", "IFrame")]).await;
    assert_eq!(refused(&framed), (403, "A file cannot be shown inside a frame.".into()));

    // For whoever is signed in as its owner, and for as long as they are.
    let not_valid = (403, "This file address is not valid or has expired.".to_owned());
    for address in [of_chat(&hub.kit, &given["id"], "ben"), of_chat(&hub.kit, &given["id"], "nobody"), "/f/nonsense".into()] {
        assert_eq!(refused(&hub.gets(&address, &[]).await), not_valid, "{address}");
    }
    let gone = (404, "File not found.".to_owned());
    assert_eq!(refused(&hub.gets(&of_chat(&hub.kit, &json!("0".repeat(24)), "anna"), &[]).await), gone);
    assert_eq!(refused(&hub.gets(&format!("{address}?a=1"), &[]).await), gone);
    hub.sql("DELETE FROM sessions WHERE user_id = 'anna'").await;
    assert_eq!(refused(&hub.gets(&address, &[]).await), not_valid);
}

#[tokio::test]
async fn a_picture_is_what_was_drawn_of_it() {
    let hub = hub().await;
    let (status, given) = gives(&hub, &[("x-file-name", "cat.png")], PNG).await;
    let drawn = json!({ "id": given["id"], "ref": format!("file:{}", given["id"].as_str().unwrap()), "name": "cat.png", "size": 6, "picture": true, "type": "image/png", "width": 1, "height": 1, "frames": 1 });
    assert_eq!((status, &given), (201, &drawn));
    let address = of_chat(&hub.kit, &given["id"], "anna");
    let got = hub.gets(&address, &[("sec-fetch-dest", "image")]).await;
    assert_eq!((got.status, got.text().as_str(), got.header("content-type")), (200, "drawn\n", "image/png"));
    assert_eq!((got.header("content-disposition"), got.header("cache-control")), ("", "private, max-age=31536000, immutable"));
    assert_eq!((got.header("content-security-policy"), got.header("cross-origin-resource-policy")), ("default-src 'none'; sandbox", "cross-origin"));
    let alone = hub.gets(&address, &[("sec-fetch-dest", "document")]).await;
    assert_eq!(refused(&alone), (403, "A picture is shown on its board or in the chat, not on its own.".into()));

    // What begins like a picture and is none can still be saved by a person. A tile has pictures only.
    let broken = br#"GIF89asay {"refusal":"frames","found":900}"#;
    let (status, given) = gives(&hub, &[("x-file-name", "a.gif")], broken).await;
    let why = "it has 900 frames; an animated picture has at most 200";
    assert_eq!((status, &given["picture"], &given["size"], &given["type"]), (201, &json!(false), &json!(broken.len()), &json!("application/octet-stream")));
    assert_eq!(given["notPicture"], format!("kept as a download, not shown as a picture: {why}"));
    let of_tile = gives_to_tile(&hub, "todo", "cover", broken).await;
    assert_eq!(code(&of_tile), (400, "image_too_large", &*format!("not kept as a picture of \"todo\": {why}")));
    let text = gives_to_tile(&hub, "todo", "cover", b"text").await;
    assert_eq!(code(&text), (400, "unsupported_image", "not kept as a picture of \"todo\": it is not a PNG, JPEG, WebP or GIF picture"));
    assert_eq!((on_disk(&hub, "anna").len(), arriving(&hub)), (2, 0));
}

#[tokio::test]
async fn whoever_sees_a_tile_sees_its_pictures_and_nobody_else() {
    let hub = hub().await;
    assert_eq!(gives_to_tile(&hub, "todo", "cover.png", PNG).await.0, 201);
    let everybody = [
        own(OWNER_DRAFT),
        own(("todo", View::Published)),
        Address::Shared { tile: tile("anna", "todo"), viewer: "ben".into() },
        Address::OnPage { tile: tile("anna", "todo"), visitor: Visitor::Anonymous },
        Address::Linked { link: LINK.into() },
    ];
    let mut addresses = Vec::new();
    for address in everybody {
        let of = picture(&hub, address.clone(), "cover.png").await;
        // So that a browser which has the document and the picture keeps both.
        assert_eq!(picture(&hub, address, "cover.png").await, of);
        assert_eq!(hub.gets(&of, &[("sec-fetch-dest", "image")]).await.text(), "drawn\n");
        addresses.push(of);
    }
    let served = async || {
        let mut served = Vec::new();
        for address in &addresses {
            served.push(hub.gets(address, &[]).await.status == 200);
        }
        served
    };
    hub.sql("DELETE FROM page_shares").await;
    assert_eq!(served().await, [true, true, true, false, true]);
    hub.sql("DELETE FROM person_shares; DELETE FROM public_links").await;
    assert_eq!(served().await, [true, true, false, false, false]);
    hub.sql("UPDATE users SET suspended_at = '2026-01-01T00:00:00.000Z' WHERE id = 'anna'").await;
    assert_eq!(served().await, [false; 5]);
}

#[tokio::test]
async fn a_workspace_gets_the_pictures_of_its_own_tiles() {
    let hub = hub().await;
    let of_tile = gives_to_tile(&hub, "todo", "cover.png", PNG).await.1;
    let of_chat = gives(&hub, &[("x-file-name", "cat.png")], PNG).await.1;
    let path = |given: &Value| format!("{FILES}/{}", given["id"].as_str().unwrap());
    let got = hub.answers("bw_anna", "GET", &path(&of_tile), "").await;
    assert_eq!((got.status, got.text().as_str(), got.header("content-type")), (200, "drawn\n", "image/png"));
    for (who, path, status) in [("bw_anna", path(&of_chat), 404), ("bw_ben", path(&of_tile), 404), ("anna", path(&of_tile), 403), ("bw_anna", format!("{FILES}/x"), 404)] {
        assert_eq!(hub.asks(who, "GET", &path, "").await.0, status, "{who} {path}");
    }
}

#[tokio::test]
async fn another_picture_is_another_revision_and_everybody_hears_of_it() {
    let hub = hub().await;
    let heard = Arc::new(Mutex::new(Vec::new()));
    let hears = Arc::clone(&heard);
    hub.kit.live.watch(move |topic, event| hears.lock().unwrap().push((topic.clone(), event.clone())));
    let anew = Arc::new(Mutex::new(0));
    let counts = Arc::clone(&anew);
    hub.kit.on(move |ShownAnew(of)| {
        assert_eq!(*of, tile("anna", "todo"));
        *counts.lock().unwrap() += 1;
    });
    let revision = async |view: &str| hub.asks("anna", "GET", &format!("/api/board?view={view}"), "").await.1["widgets"]["todo"]["revision"].as_str().unwrap().to_owned();
    let to_others = async || {
        let published = hub.boards.board("anna", View::Published).await.unwrap();
        hub.area.to_others(&[(tile("anna", "todo"), published)]).await.unwrap().remove(0).revision
    };
    let before = [revision("draft").await, revision("published").await];
    assert_eq!(to_others().await, before[1]);

    let first = gives_to_tile(&hub, "todo", "cover", PNG).await.1;
    assert_eq!((&first["ref"], &first["widget"], &first["key"], &first["name"]), (&Value::Null, &json!("todo"), &json!("cover"), &json!("cover")));
    hub.kit.work.settled().await;
    let after = [revision("draft").await, revision("published").await];
    assert_eq!(to_others().await, after[1]);
    assert!(after.iter().all(|revision| !before.contains(revision) && revision.len() == 12), "{after:?}");
    let account = Topic::Account("anna".into());
    let of = |view: &str, revision: &str| (account.clone(), Event::new("widget", &json!({ "name": "todo", "revision": revision, "view": view })));
    assert_eq!(std::mem::take(&mut *heard.lock().unwrap()), [(account.clone(), Event::changed("given-files")), of("draft", &after[0]), of("published", &after[1])]);

    // One takes the place of another under its key, which has another address.
    let (old, second) = (picture(&hub, own(OWNER_DRAFT), "cover").await, gives_to_tile(&hub, "todo", "cover", PNG).await.1);
    hub.kit.work.settled().await;
    let replaced = revision("draft").await;
    assert!(replaced != after[0] && replaced != before[0]);
    assert_eq!(on_disk(&hub, "anna"), [second["id"].as_str().unwrap()]);
    assert_eq!(refused(&hub.gets(&old, &[]).await).0, 404);
    assert_ne!(picture(&hub, own(OWNER_DRAFT), "cover").await, old);

    for (who, path) in [("anna", "/api/files"), ("bw_anna", FILES)] {
        let id = gives_to_tile(&hub, "todo", "cover", PNG).await.1["id"].as_str().unwrap().to_owned();
        assert_eq!(hub.asks("ben", "DELETE", &format!("/api/files/{id}"), "").await.0, 404);
        assert_eq!(hub.asks(who, "DELETE", &format!("{path}/{id}"), "").await, (200, json!({ "ok": true })));
        assert_eq!(code(&hub.asks(who, "DELETE", &format!("{path}/{id}"), "").await), (404, "not_found", "there is no such file"));
    }
    hub.kit.work.settled().await;
    assert_eq!((revision("draft").await, revision("published").await), before.into());
    assert_eq!((on_disk(&hub, "anna"), *anew.lock().unwrap()), (Vec::new(), 6));
}

#[tokio::test]
async fn what_cannot_be_kept_is_refused_before_any_of_it_is_read() {
    let hub = hub().await;
    // Whoever reads this has waited in vain.
    let unread = || Body::from_stream(futures_util::stream::pending::<Result<Bytes, std::io::Error>>());
    let gives = async |headers: &[(&str, &str)]| {
        let got = hub.answers_with(headers, "bw_anna", "POST", FILES, unread()).await;
        (got.status, serde_json::from_slice::<Value>(&got.body).unwrap())
    };
    let together = "x-file-widget and x-file-key must be provided together";
    let names = "widget names are lowercase letters, digits and hyphens, at most 40 characters";
    let keys = "picture keys are lowercase letters, digits, dots, hyphens and underscores, at most 64 characters";
    for (headers, expected) in [
        (&[("x-file-widget", "todo")][..], (400, "invalid_body", together)),
        (&[("x-file-key", "a")], (400, "invalid_body", together)),
        (&[("x-file-widget", "To do"), ("x-file-key", "a")], (400, "invalid_widget_name", names)),
        (&[("x-file-widget", "todo"), ("x-file-key", "../a")], (400, "invalid_key", keys)),
        (&[], (411, "length_required", "a given file declares its length (Content-Length)")),
        (&[("content-length", "31457280")], (413, "file_too_large", "the file is 30 MB; a given file has at most 20 MB")),
        (&[("content-length", "9"), ("x-file-widget", "plan"), ("x-file-key", "a")], (404, "unknown_widget", "there is no widget \"plan\" in the workspace")),
    ] {
        assert_eq!(code(&gives(headers).await), expected);
    }
    // It has its place until it is over, and there are two of them.
    let slow = [0, 1].map(|_| gives(&[("content-length", "9")]));
    tokio::select! {
        _ = futures_util::future::join_all(slow) => panic!("they never come"),
        third = async {
            while arriving(&hub) < 2 {
                tokio::task::yield_now().await;
            }
            gives(&[("content-length", "9")]).await
        } => assert_eq!(code(&third), (503, "busy", "the hub takes in as many given files as it can at once; give it again in a moment")),
    }
    // A file that was just being made when nobody waited for it any longer goes a moment later.
    while arriving(&hub) > 0 {
        tokio::task::yield_now().await;
    }
    assert!(on_disk(&hub, "anna").is_empty());
}

#[tokio::test]
async fn a_file_is_as_long_as_it_says() {
    let hub = hub().await;
    for (length, expected) in [
        ("5", (400, "invalid_body", "the body is longer than its Content-Length; nothing was kept")),
        ("7", (400, "incomplete", "the body ended before it was whole; nothing was kept, and its declared length counts toward the account's day")),
    ] {
        let got = hub.answers_with(&[("content-length", length)], "bw_anna", "POST", FILES, "123456").await;
        assert_eq!(code(&(got.status, serde_json::from_slice(&got.body).unwrap())), expected);
    }
    assert_eq!((arriving(&hub), on_disk(&hub, "anna")), (0, Vec::new()));
}

#[tokio::test]
async fn an_account_gives_so_much_a_day_and_keeps_so_much() {
    let hub = with(&[("GIVEN_FILES_MB_PER_DAY", "1"), ("UPLOADS_LIMIT_MB", "1")]).await;
    let half = vec![b'a'; 500_000];
    let first = gives(&hub, &[], &half).await.1;
    hub.clock.move_by(6 * HOUR);
    assert_eq!(gives(&hub, &[], &half).await.0, 201);
    let full = gives(&hub, &[], &half).await;
    let (status, why, says) = code(&full);
    assert_eq!((status, why), (413, "workspace_uploads_full"));
    assert!(says.contains(" may take 1.0 MB (1.0 MB used, 0.5 MB more needed); make room with `bin/board file list`"), "{says}");
    let all = listed(&hub).await;
    assert_eq!((&all["used"], &all["limit"]), (&json!(1_000_000), &json!(1024 * 1024)));

    // What was removed was given all the same.
    assert_eq!(hub.asks("anna", "DELETE", &format!("/api/files/file:{}", first["id"].as_str().unwrap()), "").await.0, 200);
    let length = half.len().to_string();
    let refused = hub.answers_with(&[("content-length", &length)], "bw_anna", "POST", FILES, half.clone()).await;
    // Until the first of them is a day ago.
    assert_eq!((refused.status, refused.header("retry-after")), (429, "64800"));
    let says = "an account gives at most 1.0 MB of files a day; try again later (Retry-After)";
    assert_eq!(code(&(429, serde_json::from_slice(&refused.body).unwrap())), (429, "day_full", says));
    hub.clock.move_by(18 * HOUR);
    assert_eq!(gives(&hub, &[], &half).await.0, 201);
}

#[tokio::test]
async fn a_tile_has_twenty_pictures_and_gets_them_back_when_it_is_restored_within_thirty_days() {
    let hub = hub().await;
    for number in 0..20 {
        assert_eq!(gives_to_tile(&hub, "todo", &format!("p{number}"), PNG).await.0, 201);
    }
    let says = "widget \"todo\" keeps 20 pictures already (the most); replace one under its key with --as <key>";
    assert_eq!(code(&gives_to_tile(&hub, "todo", "more", PNG).await), (400, "too_many_pictures", says));
    assert_eq!(gives_to_tile(&hub, "todo", "p7", PNG).await.0, 201);
    assert_eq!(gives_to_tile(&hub, "new", "only", PNG).await.0, 201);
    assert_eq!(gives(&hub, &[], b"text").await.0, 201);

    let board = |tiles: &[&str]| {
        let mut files = json!({});
        for tile in tiles {
            files[format!("widgets/{tile}/widget.json")] = r#"{ "version": 1, "title": "T" }"#.into();
            files[format!("widgets/{tile}/index.html")] = "<p>".into();
        }
        json!({ "commit": "abc1234", "files": files }).to_string()
    };
    let puts = async |view: &str, tiles: &[&str]| {
        let answer = hub.asks("bw_anna", "PUT", &format!("/api/workspace/snapshot/{view}"), board(tiles)).await;
        assert_eq!(answer.0, 200, "{answer:?}");
        hub.kit.work.settled().await;
        left(&hub).await
    };
    // A tile that is still in the other view is not gone.
    assert_eq!(puts("draft", &["new"]).await, (21, vec![]));
    assert_eq!(puts("draft", &["todo"]).await, (21, vec![30]));
    assert_eq!(puts("published", &[]).await, (21, vec![30]));

    // They take their room, but nobody sees them.
    let used = listed(&hub).await["used"].clone();
    hub.clock.move_by(DAY);
    let shown = picture(&hub, own(OWNER_DRAFT), "p7").await;
    assert_eq!(hub.gets(&shown, &[]).await.status, 200);
    assert_eq!(puts("draft", &[]).await, (21, [vec![29], vec![30; 20]].concat()));
    assert_eq!((refused(&hub.gets(&shown, &[]).await).0, &listed(&hub).await["used"]), (404, &used));
    // Their time goes on while other things change, and is over once the tile is back.
    hub.clock.move_by(DAY);
    assert_eq!(puts("draft", &["other"]).await, (21, [vec![28], vec![29; 20]].concat()));
    assert_eq!(puts("draft", &["todo"]).await, (21, vec![28]));
    assert_eq!(hub.gets(&picture(&hub, own(OWNER_DRAFT), "p7").await, &[]).await.status, 200);

    // One that is not back within that time gets none.
    assert_eq!(puts("draft", &[]).await, (21, [vec![28], vec![30; 20]].concat()));
    hub.clock.move_by(30 * DAY - HOUR);
    assert!(hub.kit.work.round("given-files").await);
    assert_eq!((left(&hub).await, on_disk(&hub, "anna").len()), ((20, vec![0; 20]), 20));
    hub.clock.move_by(HOUR);
    assert_eq!(listed(&hub).await["used"], 0);
    assert!(hub.kit.work.round("given-files").await);
    assert_eq!((left(&hub).await, on_disk(&hub, "anna")), ((0, vec![]), vec![]));
    assert_eq!(puts("draft", &["todo"]).await, (0, vec![]));
}

#[tokio::test]
async fn a_file_of_the_chat_is_there_for_thirty_days() {
    let hub = hub().await;
    let given = gives(&hub, &[("x-file-name", "a.csv")], b"1,2").await.1;
    let cover = gives_to_tile(&hub, "todo", "cover", PNG).await.1["id"].as_str().unwrap().to_owned();
    let address = |hub: &Hub| of_chat(&hub.kit, &given["id"], "anna");
    hub.clock.move_by(30 * DAY - HOUR);
    assert_eq!(hub.gets(&address(&hub), &[]).await.status, 200);
    hub.clock.move_by(HOUR);
    let over = async || {
        assert_eq!(refused(&hub.gets(&address(&hub), &[]).await).0, 404);
        let all = listed(&hub).await;
        let file = all["files"].as_array().unwrap().iter().find(|file| file["id"] == given["id"]).unwrap();
        assert_eq!((&file["expired"], &file["size"], &file["name"], &all["used"]), (&json!(true), &json!(0), &json!("a.csv"), &json!(6)));
    };
    over().await;
    assert_eq!(on_disk(&hub, "anna").len(), 2);
    assert!(hub.kit.work.round("given-files").await);
    over().await;
    assert_eq!(on_disk(&hub, "anna"), [cover]);
}

#[tokio::test]
async fn the_chat_shows_what_an_answer_names() {
    let hub = hub().await;
    let id = async |headers: &[(&str, &str)], bytes: &[u8]| gives(&hub, headers, bytes).await.1["id"].as_str().unwrap().to_owned();
    let (table, plot) = (id(&[("x-file-name", "a.csv")], b"1,2").await, id(&[("x-file-name", "plot.png")], PNG).await);
    let cover = gives_to_tile(&hub, "todo", "cover", PNG).await.1["id"].as_str().unwrap().to_owned();
    let text = format!("Here: ![plot](file:{plot}), file:{table}, file:{plot}, file:{cover} and file:{}", "0".repeat(24));
    let said = |id: &str, role: &str| json!({ "id": id, "conversation": "assistant", "role": role, "text": text, "at": Time(0), "run": null });
    let messages = [said("msg_1", "user"), said("msg_2", "agent")];
    let keep = "INSERT INTO messages (id, conversation, role, message) SELECT ?1 ->> '$.id', ?1 ->> '$.conversation', ?1 ->> '$.role', ?1";
    hub.kit.change("anna", move |own| Ok(messages.iter().try_for_each(|message| own.db().execute(keep, [message.to_string()]).map(drop))?)).await.unwrap();

    let reads = async || {
        let (status, state) = hub.asks("anna", "GET", "/api/chat?conversation=assistant", "").await;
        assert_eq!((status, &state["messages"][0].get("files")), (200, &None), "a person's own words show nothing");
        state["messages"][1]["files"].as_array().unwrap().clone()
    };
    let all = reads().await;
    let shown: Vec<_> = all.iter().map(|file| json!([file["id"], file["name"], file["size"], file["picture"], file["type"], file.get("expired")])).collect();
    assert_eq!(shown, [json!([plot, "plot.png", 6, true, "image/png", null]), json!([table, "a.csv", 3, false, "application/octet-stream", null])]);
    let address = |file: &Value| file["url"].as_str().unwrap().to_owned();
    assert_eq!((hub.gets(&address(&all[0]), &[]).await.body, hub.gets(&address(&all[1]), &[]).await.body), (b"drawn\n".to_vec(), b"1,2".to_vec()));

    // It is still said that there was one when it is gone, and where it was holds no longer than its session.
    hub.clock.move_by(30 * DAY);
    let over = &reads().await[1];
    assert_eq!((&over["name"], &over["size"], &over["expired"], &over["url"]), (&json!("a.csv"), &json!(0), &json!(true), &Value::Null));
}

#[tokio::test]
async fn nonsense_takes_nothing_from_what_there_is() {
    let hub = hub().await;
    assert_eq!(gives_to_tile(&hub, "todo", "cover", PNG).await.0, 201);
    let cover = picture(&hub, own(OWNER_DRAFT), "cover").await;
    let ip: Client = "192.0.2.1".parse::<std::net::IpAddr>().unwrap().into();
    let asks = async |address: &str| hub.gets_as(ip, address, &[]).await;
    for _ in 0..600 {
        assert_eq!(asks("/f/x").await.status, 403);
    }
    let too_many = asks("/f/x").await;
    assert_eq!((refused(&too_many), too_many.header("retry-after")), ((429, "Too many requests. Try again in a minute.".into()), "60"));
    for _ in 0..1200 {
        assert_eq!(asks(&cover).await.status, 200);
    }
    assert_eq!(asks(&cover).await.status, 429);
    assert_eq!(hub.gets_as("192.0.2.2".parse::<std::net::IpAddr>().unwrap(), &cover, &[]).await.status, 200);
}

#[tokio::test]
async fn what_a_stopped_hub_left_goes_when_it_starts() {
    let hub = hub().await;
    let given = gives(&hub, &[], b"text").await.1["id"].as_str().unwrap().to_owned();
    let folder = hub.data().join("users/anna/given");
    fs::write(folder.join("0123"), "of no row").unwrap();
    fs::write(hub.data().join("given-arriving/a.part"), "half").unwrap();
    let again = hub.starts_again().await;
    again.kit.work.settled().await;
    assert_eq!((on_disk(&again, "anna"), arriving(&again)), (vec![given], 0));
    again.kit.tell(&Deleted { account: "anna".into() });
}

#[tokio::test]
async fn an_archive_only_counts_them_and_one_from_elsewhere_takes_the_place_of_what_was_given_before() {
    let hub = hub().await;
    for key in ["a", "b"] {
        assert_eq!(gives_to_tile(&hub, "todo", key, PNG).await.0, 201);
    }
    let taken = tilee_tiles::archive().take(&hub.kit, "anna", With::default()).await.unwrap();
    let about = taken.about(With::default(), hub.kit.clock.now());
    assert_eq!((about.stays, about.is_content), (vec![("givenFiles", 2)], true));
    let written = taken.write().unwrap();
    assert!(written.is_empty());

    hub.clock.move_by(HOUR);
    let since = hub.kit.clock.now();
    let newer = gives(&hub, &[], b"text").await.1["id"].as_str().unwrap().to_owned();
    let puts = async |is_restore| {
        let how = How::new(&hub.kit, "anna".into(), is_restore, With::default(), Some(since));
        tilee_tiles::archive().read(written.clone()).unwrap().put(&hub.kit, how).await.unwrap();
        on_disk(&hub, "anna")
    };
    assert_eq!(puts(true).await.len(), 3);
    assert_eq!(puts(false).await, [newer]);
    assert_eq!(listed(&hub).await["files"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn what_an_answer_names_goes_along_with_it() {
    let telegram = TelegramStandIn::start().await;
    let folder = tempfile::tempdir().unwrap();
    let token = folder.path().join("token");
    fs::write(&token, telegram.token()).unwrap();
    let hub = with(&[("TELEGRAM_TOKEN_FILE", token.to_str().unwrap()), ("TELEGRAM_API_URL", &telegram.url())]).await;
    hub.sql("INSERT INTO channel_links (user_id, channel, chat_id, since) VALUES ('anna', 'telegram', '7', '2026-01-01T00:00:00.000Z')").await;
    let mut names = Vec::new();
    for (name, bytes) in [("plan.png", PNG), ("notes.txt", b"Water the plants"), ("old.txt", b"Old")] {
        names.push(gives(&hub, &[("x-file-name", name)], bytes).await.1["ref"].as_str().unwrap().to_owned());
    }
    let of_tile = gives_to_tile(&hub, "todo", "cat", PNG).await.1["id"].as_str().unwrap().to_owned();
    hub.sql(&format!("UPDATE given_files SET expires_at = 1 WHERE id = '{}'", &names[2]["file:".len()..])).await;

    let [plan, notes, old] = &names[..] else { unreachable!() };
    let answer = Message::new(format!("See {plan}, {notes}, {old} and file:{of_tile}.")).with_named_files();
    let channels = hub.channels.clone();
    hub.kit.change_all(move |everyone| channels.tell(everyone, "anna", To::These(&[Channel::Telegram]), &answer)).await.unwrap();
    hub.kit.work.settled().await;
    for _ in 0..3 {
        hub.kit.work.round("telegram").await;
        hub.kit.work.settled().await;
    }
    assert_eq!(telegram.said_to(7).pop().unwrap().text, "See [plan.png], [notes.txt], [old.txt] and [cat].");
    let given: Vec<_> = telegram.given_to(7).into_iter().map(|given| (given.method, given.name, given.kind)).collect();
    let as_is = |method: &str, name: &str, kind: &str| (method.to_owned(), name.to_owned(), kind.to_owned());
    assert_eq!(given, [as_is("sendPhoto", "plan.png", "image/png"), as_is("sendDocument", "notes.txt", "application/octet-stream")]);
    assert_eq!(hub.log(), ["info  telegram.ready bot=t.me/tilee_test_bot"]);
}

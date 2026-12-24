//! A copy on its way: the builder has it checked, the workspace brings it, its owner sees it and offers it.

use serde_json::{Value, json};

use crate::hub::{CONSENT, Copy, Hub};

fn offer(tile: &str, shown: &Value) -> Value {
    json!({ "widget": tile, "consent": CONSENT, "shown": shown })
}

#[tokio::test]
async fn a_copy_is_offered_as_its_owner_was_shown_it() {
    let hub = Hub::new().await;
    let nothing = hub.asks("anna", "GET", "/api/library/prepared/runs", Value::Null).await;
    assert_eq!((nothing.0, &nothing.1["error"]["code"], &nothing.1["entry"], &nothing.1["tileChangedAt"]), (404, &json!("not_prepared"), &Value::Null, &Value::Null));
    hub.brings("anna", "runs", &Copy::of("Runs")).await;
    let shown = hub.gets("anna", "/api/library/prepared/runs").await;
    assert_eq!(
        (&shown["title"], &shown["commit"], &shown["example"], &shown["preparedAt"], &shown["problems"], &shown["entry"], &shown["changes"], &shown["project"]),
        (&json!("Runs"), &json!("abc1234"), &json!({ "runs": [3] }), &json!("2026-12-24T12:00:00.000Z"), &json!([]), &Value::Null, &Value::Null, &Value::Null)
    );
    // Nobody else sees it.
    assert_eq!(hub.refuses("ben", "GET", "/api/library/prepared/runs", Value::Null).await, "404 not_prepared");

    // They saw another copy, or another text.
    let (status, refused) = hub.asks("anna", "POST", "/api/library", offer("runs", &json!("0".repeat(64)))).await;
    assert_eq!((status, &refused["error"]["code"], &refused["prepared"]["shown"]), (409, &json!("changed"), &shown["shown"]));
    let (status, refused) = hub.asks("anna", "POST", "/api/library", json!({ "widget": "runs", "consent": "0", "shown": shown["shown"] })).await;
    assert_eq!((status, &refused["error"]["code"], &refused["consent"]["version"]), (409, &json!("consent_outdated"), &json!(CONSENT)));

    let (status, entry) = hub.asks("anna", "POST", "/api/library", offer("runs", &shown["shown"])).await;
    assert_eq!((status, &entry["version"], &entry["mine"], entry["files"].as_array().unwrap().len()), (201, &json!(1), &json!(true), 2));
    let standing = hub.gets("anna", "/api/library/standing/runs").await;
    assert_eq!(
        standing,
        json!({ "entry": { "id": entry["id"], "version": 1, "offeredAt": "2026-12-24T12:00:00.000Z", "same": true, "removed": false }, "preparedAt": "2026-12-24T12:00:00.000Z" })
    );
}

#[tokio::test]
async fn a_new_version_says_what_it_changes_and_keeps_the_entry() {
    let hub = Hub::new().await;
    let id = hub.offers("anna", "runs", &Copy::of("Runs")).await;
    let manifest = json!({ "version": 1, "title": "Runs", "description": "Fetches the runs", "size": { "w": 4, "h": 3 }, "dataVersion": 2,
        "refresh": { "command": "./refresh.py", "every": "1h", "secrets": ["RUNS_KEY"] } });
    let next = Copy::of("Runs").with("widget.json", &manifest.to_string()).with("refresh.py", "get('https://api.example.org/runs')\n").with("playbook.md", "Ask how far.\n");
    hub.brings("anna", "runs", &next).await;
    let shown = hub.gets("anna", "/api/library/prepared/runs").await;
    assert_eq!(
        shown["changes"],
        json!({ "since": 1, "page": false, "scripts": [{ "path": "refresh.py", "kind": "refresh", "change": "added" }], "secretsAdded": ["RUNS_KEY"], "secretsRemoved": [],
            "hostsAdded": ["api.example.org"], "dataVersion": { "from": 1, "to": 2 }, "card": true, "example": false, "playbook": true })
    );
    // The builder is told the same before anything is prepared.
    let check = json!({ "widget": "runs", "files": next.0 });
    let checked = hub.does("br_builder", "POST", "/api/library/check", check).await;
    assert_eq!(
        (&checked["offered"]["version"], &checked["offered"]["changes"]["page"], &checked["problems"], &checked["project"]),
        (&json!(1), &json!(false), &json!([]), &Value::Null)
    );

    assert_eq!(hub.offers("anna", "runs", &next).await, id);
    let entry = hub.gets("ben", &format!("/api/library/{id}")).await;
    assert_eq!((&entry["version"], &entry["description"]), (&json!(2), &json!("Fetches the runs")));
    // Of the version before only the record stays.
    let versions = hub.kit.look_at_all(|all| {
        Ok(all.db().query_row("SELECT json_group_array(json_array(version, files, consent, offered_by)) FROM library_versions", [], |row| row.get::<_, String>(0))?)
    });
    let versions: Value = serde_json::from_str(&versions.await.unwrap()).unwrap();
    assert_eq!((&versions[0], &versions[1][3]), (&json!([1, "[]", CONSENT, "anna"]), &json!("anna")));
}

#[tokio::test]
async fn nobody_waves_a_fault_through() {
    let hub = Hub::new().await;
    hub.has_board("anna", &[("runs", json!({ "version": 1, "title": "Runs" }))]).await;
    hub.does("anna", "PUT", "/api/data/runs", json!({ "club": "The Harbour Runners" })).await;
    let copy = Copy::of("Runs").with("index.html", "<p>The Harbour Runners</p>\n<p>mail anna@example.org</p>").with("notes.txt", "x");
    // The builder may send any file, and is told which does not belong there.
    let checked = hub.does("br_builder", "POST", "/api/library/check", json!({ "widget": "runs", "files": copy.0 })).await;
    let reasons = |problems: &Value| {
        problems.as_array().unwrap().iter().map(|problem| (problem["file"].as_str().unwrap().to_owned(), problem["line"].clone(), problem["reason"].clone())).collect::<Vec<_>>()
    };
    let private = [("index.html".to_owned(), json!(1), json!("owner_data")), ("index.html".to_owned(), json!(2), json!("email"))];
    assert_eq!(reasons(&checked["problems"])[..2], private);
    assert_eq!(reasons(&checked["problems"])[2].2, "not_allowed");

    hub.brings("anna", "runs", &Copy(copy.0[..3].to_vec())).await;
    let shown = hub.gets("anna", "/api/library/prepared/runs").await;
    assert_eq!(reasons(&shown["problems"]), private);
    let (status, refused) = hub.asks("anna", "POST", "/api/library", offer("runs", &shown["shown"])).await;
    assert_eq!((status, &refused["error"]["code"], reasons(&refused["problems"])), (422, &json!("not_offerable"), private.to_vec()));
    // What the tile holds decides, as it is now.
    hub.does("anna", "PUT", "/api/data/runs", json!({ "club": "Others" })).await;
    assert_eq!(reasons(&hub.gets("anna", "/api/library/prepared/runs").await["problems"]), private[1..]);
}

#[tokio::test]
async fn a_workspace_brings_only_what_a_copy_may_have() {
    let hub = Hub::new().await;
    let brings = async |tile: &str, files: Value, commit: &str| {
        hub.refuses("bw_anna", "PUT", &format!("/api/workspace/offers/{tile}"), json!({ "commit": commit, "files": files, "hash": "0".repeat(64) })).await
    };
    let file = |path: &str, bytes: usize| json!({ "path": path, "content": "x".repeat(bytes) });
    assert_eq!(brings("Runs", json!([]), "abc1234").await, "400 invalid_widget_name");
    assert_eq!(brings("runs", json!([]), "HEAD").await, "400 invalid_body");
    assert_eq!(brings("runs", json!([file("notes.txt", 1)]), "abc1234").await, "400 invalid_path");
    assert_eq!(brings("runs", json!([file("index.html", 1), file("index.html", 1)]), "abc1234").await, "400 invalid_path");
    assert_eq!(brings("runs", json!([file("index.html", 256 * 1024 + 1)]), "abc1234").await, "413 too_large");
    let all = ["index.html", "example.json", "playbook.md"].map(|path| file(path, 200 * 1024));
    assert_eq!(brings("runs", json!(all), "abc1234").await, "413 too_large");
    assert_eq!(brings("runs", json!(vec![file("index.html", 1); 9]), "abc1234").await, "400 invalid_body");

    hub.brings("anna", "runs", &Copy::of("Runs")).await;
    let known = hub.gets("bw_anna", "/api/workspace/offers").await;
    assert_eq!((known["offers"].as_array().unwrap().len(), &known["offers"][0]["widget"]), (1, &json!("runs")));
    assert_eq!(hub.gets("bw_ben", "/api/workspace/offers").await, json!({ "offers": [] }));
    hub.does("bw_anna", "DELETE", "/api/workspace/offers/runs", Value::Null).await;
    assert_eq!(hub.gets("bw_anna", "/api/workspace/offers").await, json!({ "offers": [] }));
}

#[tokio::test]
async fn an_offer_is_withdrawn_by_its_owner_alone() {
    let hub = Hub::new().await;
    let id = hub.offers("anna", "runs", &Copy::of("Runs")).await;
    hub.sql(&format!("INSERT INTO library_vectors (entry_id, lang, text_hash, model, vector, embedded_at, entry_ref) VALUES ('{id}', '', '', '', x'00', '', '{id}')")).await;
    let path = format!("/api/library/{id}");
    assert_eq!(hub.refuses("ben", "DELETE", &path, Value::Null).await, "404 unknown_entry");
    assert_eq!(hub.refuses("anna", "DELETE", "/api/library/st_todo", Value::Null).await, "404 unknown_entry");
    assert_eq!(hub.does("anna", "DELETE", &path, Value::Null).await, json!({ "ok": true }));
    assert_eq!((hub.refuses("ben", "GET", &path, Value::Null).await.as_str(), hub.offered("ben").await), ("404 unknown_entry", vec![]));
    let vectors = hub.kit.look_at_all(|all| Ok(all.db().query_row("SELECT COUNT(*) FROM library_vectors", [], |row| row.get::<_, u32>(0))?));
    assert_eq!(vectors.await.unwrap(), 0);
}

#[tokio::test]
async fn an_account_offers_only_so_much() {
    let hub = Hub::new().await;
    for number in 0..10 {
        hub.offers("anna", &format!("tile-{number}"), &Copy::of("Runs")).await;
    }
    hub.brings("anna", "more", &Copy::of("Runs")).await;
    let shown = hub.gets("anna", "/api/library/prepared/more").await["shown"].clone();
    assert_eq!(hub.refuses("anna", "POST", "/api/library", offer("more", &shown)).await, "429 too_many_offers");
    hub.clock.move_by(61 * 60_000);
    let entries: Vec<_> = (10..50).map(|number| format!("('le_{number:012}', 'anna', 'other-{number}', 1, '')")).collect();
    hub.sql(&format!("INSERT INTO library_entries (id, user_id, widget, version, created_at) VALUES {}", entries.join(","))).await;
    assert_eq!(hub.refuses("anna", "POST", "/api/library", offer("more", &shown)).await, "409 too_many_entries");
    // There is room for another version of what is offered.
    hub.offers("anna", "tile-0", &Copy::of("Walks")).await;

    let copies: Vec<_> = (11..50).map(|number| format!("('anna', 'copy-{number}', '', '[]', '[]', '', '')")).collect();
    hub.sql(&format!("INSERT INTO library_prepared (user_id, widget, commit_sha, files, problems, hash, uploaded_at) VALUES {}", copies.join(","))).await;
    let another = json!({ "commit": "abc1234", "files": [], "hash": "0".repeat(64) });
    assert_eq!(hub.refuses("bw_anna", "PUT", "/api/workspace/offers/another", another).await, "409 too_many_prepared");
}

#[tokio::test]
async fn copies_are_looked_through_only_so_often_and_the_same_one_once() {
    let hub = Hub::new().await;
    let check = async |title: &str| hub.refuses("br_builder", "POST", "/api/library/check", json!({ "widget": "runs", "files": Copy::of(title).0 })).await;
    let twice = tokio::join!(check("0"), check("0"));
    assert_eq!(twice, ("200 ".into(), "200 ".into()));
    for number in 1..20 {
        assert_eq!(check(&number.to_string()).await, "200 ");
    }
    assert_eq!((check("20").await.as_str(), check("7").await.as_str()), ("429 rate_limited", "200 "));
}

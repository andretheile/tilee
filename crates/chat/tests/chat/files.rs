//! Files that go with a message, from the page to the workspace.

use std::fs;
use std::os::unix::fs::PermissionsExt as _;
use std::path::PathBuf;
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::http::{Request, header};
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tilee_kit::Deleted;

use crate::hub::{Hub, NOW, PAGE, Page, said, tile_chat};

const MB: usize = 1 << 20;
const PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";

async fn world() -> (Hub, Page) {
    let hub = Hub::new().await;
    hub.has_file_space().await;
    let runner = hub.runner().await;
    (hub, runner)
}

impl Hub {
    /// Anna's page uploads something, with its name as it goes over the wire.
    async fn uploads(&self, name: &str, kind: &str, bytes: impl Into<Body>) -> (u16, Value) {
        let request = Request::post("/api/chat/uploads").header(header::COOKIE, "__Host-board_session=annas").header(header::ORIGIN, PAGE);
        self.call(request.header("x-upload-name", name).header(header::CONTENT_TYPE, kind).body(bytes.into()).unwrap()).await
    }

    /// The same, which is taken: the id of the file.
    async fn uploaded(&self, name: &str) -> String {
        let (status, file) = self.uploads(name, "text/plain", "Water").await;
        assert_eq!(status, 201, "{file}");
        file["id"].as_str().unwrap().to_owned()
    }

    async fn waiting(&self) -> (Value, Value) {
        let state = self.asks("GET", "/api/chat/uploads", Value::Null).await.1;
        (state["waitingBytes"].clone(), state["reason"].clone())
    }

    /// The files of Anna's that the hub has.
    fn lying(&self) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(self.place("")).into_iter().flatten().map(|file| file.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }

    fn place(&self, id: &str) -> PathBuf {
        self.data.path().join("uploads/anna").join(id)
    }

    async fn passes(&self, seconds: u64) {
        self.kit.clock.set(Some(self.kit.clock.now() + Duration::from_secs(seconds)));
        assert!(self.kit.work.round("uploads").await);
    }
}

#[tokio::test]
async fn a_file_goes_with_its_message_and_is_the_workspaces_then() {
    let (hub, mut runner) = world().await;
    let state = json!({ "available": true, "reason": null, "maxFileBytes": MB, "maxFiles": 5, "waitingBytes": 0, "maxWaitingBytes": 3 * MB });
    assert_eq!(hub.asks("GET", "/api/chat/uploads", Value::Null).await, (200, state));
    let (status, file) = hub.uploads("L%C3%A4ufe%20(1).png", "Image/PNG; q=1", "Water").await;
    let id = file["id"].as_str().unwrap();
    assert_eq!((status, &file), (201, &json!({ "id": id, "name": "Läufe (1).png", "size": 5, "type": "image/png" })));
    assert_eq!(fs::metadata(hub.place(id)).unwrap().permissions().mode() & 0o777, 0o600);
    assert_eq!(hub.waiting().await, (json!(5), Value::Null));

    // A message may be nothing but files.
    let answer = hub.asks("POST", "/api/chat/messages", json!({ "text": " ", "attachments": [id], "previews": { id: PNG } })).await.1;
    let mut shown = file.clone();
    shown["preview"] = PNG.into();
    assert_eq!((&answer["message"]["text"], &answer["message"]["attachments"]), (&json!(""), &json!([shown])));
    let trigger = runner.hears().await;
    assert_eq!((&trigger["prompt"], &trigger["attachments"]), (&json!(""), &json!([file])));
    assert_eq!(hub.refused("POST", "/api/chat/messages", json!({ "text": "Again", "attachments": [id] })).await, (400, "unknown_upload".into()));

    let path = format!("/api/workspace/uploads/{id}");
    let asks = |method: &str, token: &str| Request::builder().method(method).uri(&path).header(header::AUTHORIZATION, format!("Bearer {token}")).body(Body::empty()).unwrap();
    // Nobody else gets it, and neither does its person any more.
    assert_eq!(hub.call(asks("GET", "bw_club")).await.0, 404);
    assert_eq!(hub.call(asks("GET", trigger["runToken"].as_str().unwrap())).await.0, 403);
    assert_eq!(hub.asks("GET", &path, Value::Null).await.0, 403);
    let handed = hub.answer(asks("GET", "bw_anna")).await;
    let says = ["content-type", "content-disposition", "cache-control", "x-content-type-options", "content-length", "x-upload-name", "x-upload-type"];
    let says = says.map(|name| handed.headers()[name].to_str().unwrap().to_owned());
    assert_eq!(says, ["application/octet-stream", "attachment", "no-store", "nosniff", "5", "L%C3%A4ufe%20(1).png", "image/png"]);
    assert_eq!(handed.into_body().collect().await.unwrap().to_bytes(), "Water");

    assert_eq!(hub.call(asks("DELETE", "bw_anna")).await, (200, json!({ "ok": true })));
    assert_eq!((hub.call(asks("DELETE", "bw_anna")).await.0, hub.call(asks("GET", "bw_anna")).await.0), (404, 404));
    assert_eq!((hub.lying(), hub.waiting().await.0), (vec![], json!(0)));
    assert_eq!(hub.reads("assistant").await["messages"][0]["attachments"], json!([shown]));
    assert!(!hub.log().concat().contains("ufe"));
}

#[tokio::test]
async fn a_tile_reads_a_file_by_itself() {
    let hub = Hub::new().await;
    let manifest = json!({ "version": 1, "title": "To do", "intake": { "command": "./intake.py", "files": ["xls"] } });
    let files = json!({ "widgets/todo/widget.json": manifest.to_string(), "widgets/todo/index.html": "<p>" });
    hub.puts("/api/workspace/snapshot/draft", json!({ "commit": "abc1234", "files": files })).await;
    let path = "/api/widgets/todo/intake";
    // It is said first that there is no such tile, and then why no file can go there now.
    assert_eq!(hub.refused("POST", "/api/widgets/nothing/intake", json!({ "upload": "up_a" })).await, (404, "unknown_widget".into()));
    assert_eq!(hub.refused("POST", path, json!({ "upload": "up_a" })).await, (409, "not_protected".into()));
    hub.has_file_space().await;
    let mut runner = hub.runner().await;
    let id = hub.uploaded("plan.xls").await;
    for wrong in [json!({}), json!({ "upload": id, "proposal": 1 }), json!({ "file": "/files/plan.xls" }), json!({ "upload": 1 })] {
        assert_eq!(hub.refused("POST", path, wrong).await, (400, "invalid_body".into()));
    }
    assert_eq!(hub.refused("POST", path, json!({ "proposal": 12 })).await, (404, "not_kept".into()));
    let other = hub.uploaded("plan.pdf").await;
    assert_eq!(hub.refused("POST", path, json!({ "upload": other })).await, (409, "no_reader".into()));
    hub.asks("POST", "/api/chat/messages", json!({ "text": "Look", "attachments": [other] })).await;
    runner.hears().await;
    for gone in ["up_a", &other] {
        assert_eq!(hub.refused("POST", path, json!({ "upload": gone })).await, (404, "unknown_upload".into()));
    }

    let (status, reading) = hub.asks("POST", path, json!({ "upload": id })).await;
    assert_eq!((status, &reading["state"], &reading["name"]), (202, &json!("reading"), &json!("plan.xls")));
    let trigger = runner.hears().await;
    let upload = json!({ "id": id, "name": "plan.xls", "size": 5, "type": "text/plain" });
    assert_eq!((&trigger["type"], &trigger["id"], &trigger["upload"]), (&json!("intake"), &reading["id"], &upload));
}

#[tokio::test]
async fn none_is_taken_without_a_place_for_it() {
    let hub = Hub::new().await;
    let refused = async |reason: &str| {
        assert_eq!(hub.waiting().await.1, reason);
        assert_eq!(hub.uploads("a", "", "a").await.1["error"]["code"], reason);
        hub.refused("POST", "/api/chat/messages", json!({ "text": "Hi", "attachments": ["up_a"] })).await
    };
    assert_eq!(refused("not_protected").await, (409, "not_protected".into()));
    hub.has_file_space().await;
    assert_eq!(refused("workspace_offline").await, (400, "unknown_upload".into()));
    let _runner = hub.runner().await;
    hub.puts("/api/workspace/usage", json!({ "files": 9, "database": 1, "limit": 9, "over": true })).await;
    assert_eq!(refused("over_allowance").await, (409, "over_allowance".into()));
    hub.kit.change("anna", |own| Ok(own.delete::<tilee_workbench::Usage>("")?)).await.unwrap();
    assert_eq!(refused("no_file_space").await, (409, "no_file_space".into()));
    assert!(hub.lying().is_empty());
}

#[tokio::test]
async fn a_file_that_is_too_large_or_breaks_off_leaves_nothing() {
    let (hub, _runner) = world().await;
    let code = async |body: Body| {
        let (status, body) = hub.uploads("a", "", body).await;
        (status, body["error"]["code"].as_str().unwrap_or_default().to_owned())
    };
    // Its size is not said before.
    let in_parts = |parts: usize| Body::from_stream(futures_util::stream::iter((0..parts).map(|_| Ok::<_, std::io::Error>(Bytes::from(vec![7; MB / 4])))));
    assert_eq!(code(in_parts(5)).await, (413, "too_large".into()));
    assert_eq!(code(vec![7; MB + 1].into()).await, (413, "too_large".into()));
    let breaks = futures_util::stream::iter([Ok(Bytes::from("half")), Err(std::io::Error::other("gone"))]);
    assert_eq!(code(Body::from_stream(breaks)).await, (400, "upload_incomplete".into()));
    assert_eq!((hub.lying(), hub.waiting().await.0), (vec![], json!(0)));

    for _ in 0..3 {
        assert_eq!(code(in_parts(4)).await.0, 201);
    }
    assert_eq!(code("a".into()).await, (409, "uploads_full".into()));
    assert_eq!((hub.lying().len(), hub.waiting().await.0), (3, json!(3 * MB)));
    let (status, refused) = hub.uploads("%20", "", "a").await;
    assert_eq!((status, &refused["error"]["code"]), (400, &json!("invalid_name")));
}

#[tokio::test]
async fn a_message_names_its_own_files_and_their_previews() {
    let (hub, _runner) = world().await;
    let text = hub.uploaded("a.txt").await;
    let picture = hub.uploads("a.png", "image/png", "Water").await.1["id"].as_str().unwrap().to_owned();
    let refused = async |body: Value| hub.refused("POST", "/api/chat/messages", body).await.1;
    assert_eq!(refused(json!({ "text": "", "attachments": [] })).await, "empty_message");
    assert_eq!(refused(json!({ "text": "", "attachments": ["1", "2", "3", "4", "5", "6"] })).await, "too_many_attachments");
    assert_eq!(refused(json!({ "text": "", "attachments": [text, text] })).await, "invalid_body");
    assert_eq!(refused(json!({ "text": "/help", "attachments": [text] })).await, "command_with_attachments");
    assert_eq!(refused(json!({ "text": "", "attachments": [text, "../anna"] })).await, "unknown_upload");
    assert_eq!(refused(json!({ "text": "", "attachments": [text], "previews": { &text: PNG } })).await, "invalid_preview");
    assert_eq!(refused(json!({ "text": "", "attachments": [text], "previews": { &picture: PNG } })).await, "invalid_preview");
    let long = format!("data:image/png;base64,iVBORw0KGgo{}", "A".repeat(64 * 1024));
    for preview in [json!("data:image/svg+xml;base64,PHN2Zz4="), json!("data:image/png;base64,R0lGODlhAQABAA=="), json!("data:image/png,a"), json!(1), json!(long)] {
        assert_eq!(refused(json!({ "text": "", "attachments": [picture], "previews": { &picture: preview } })).await, "invalid_preview");
    }
    let jpeg = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==";
    let (status, answer) = hub.asks("POST", "/api/chat/messages", json!({ "text": "Both", "attachments": [picture, text], "previews": { &picture: jpeg } })).await;
    assert_eq!((status, answer["message"]["attachments"].as_array().unwrap().len()), (202, 2));
}

#[tokio::test]
async fn a_file_that_waits_too_long_goes_and_its_message_says_so() {
    let (hub, mut runner) = world().await;
    let first = hub.run("assistant", "Count").await;
    runner.hears().await;
    let [unsent, one, two] = [hub.uploaded("0").await, hub.uploaded("one.txt").await, hub.uploaded("two.txt").await];
    hub.asks("POST", "/api/chat/messages", json!({ "text": "Both", "attachments": [one, two] })).await;
    hub.passes(3599).await;
    assert_eq!(hub.lying().len(), 3);
    hub.passes(1).await;
    assert!(hub.lying().len() == 2 && !hub.lying().contains(&unsent));
    hub.passes(23 * 3600).await;
    assert_eq!(hub.lying(), Vec::<String>::new());

    hub.ends(&first, "Done.").await;
    let trigger = runner.hears().await;
    assert_eq!((&trigger["prompt"], trigger.get("attachments")), (&json!("Both"), None));
    let why = "Not passed on to the agent, because it waited more than a day for your workspace: one.txt, two.txt. Attach them again if you still want the agent to have them.";
    assert_eq!(said(&hub.reads("assistant").await).last(), Some(&("attachment", why)));
}

#[tokio::test]
async fn a_round_removes_what_belongs_to_nothing() {
    let (hub, _runner) = world().await;
    hub.has("anna", tile_chat("todo")).await;
    let [kept, removed] = [hub.uploaded("a").await, hub.uploaded("b").await];
    let nobodys = hub.data.path().join("uploads/nobody");
    fs::create_dir(&nobodys).unwrap();
    fs::write(nobodys.join("up_a"), "a").unwrap();
    fs::write(hub.place("up_half"), "a").unwrap();
    hub.passes(0).await;
    assert!(!nobodys.exists());
    let mut both = vec![kept.clone(), removed.clone()];
    both.sort();
    assert_eq!(hub.lying(), both);

    // What a chat about a tile had goes with it, and all that an account had with that.
    let message = json!({ "text": "", "conversation": "assistant:todo", "attachments": [removed] });
    assert_eq!(hub.asks("POST", "/api/chat/messages", message).await.0, 202);
    assert_eq!(hub.asks("DELETE", "/api/chat/tiles/todo", Value::Null).await.0, 200);
    assert_eq!((hub.lying(), hub.waiting().await.0), (vec![kept], json!(5)));
    hub.kit.tell(&Deleted { account: "anna".into() });
    hub.kit.work.settled().await;
    assert!(!hub.place("").exists());
    assert_eq!(hub.kit.clock.now().to_string(), NOW);
}

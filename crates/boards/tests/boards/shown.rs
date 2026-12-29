//! Boards as their files make them, and what other areas add.

use futures_util::future::BoxFuture;
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Value, json};
use tilee_boards::{Part, Shown, To, Types, View};
use tilee_kit::live::{Event, Stream, Topic};
use tilee_kit::{Answer, Caller};
use tilee_rules::manifest::Manifest;
use tilee_rules::problems::Problems;
use tilee_rules::say;
use tilee_storage::Visitor;

use crate::hub::{Hub, code, hears, session, store, tile};

const BOARD: &[(&str, &str)] = &[
    ("board.json", r#"{ "version": 1, "title": "Home", "pinned": [{ "widget": "todo", "x": 0, "y": 0, "w": 4, "h": 3 }] }"#),
    ("theme.json", "{}"),
    ("widgets/todo/widget.json", r#"{ "version": 1, "title": "T", "dataVersion": 2 }"#),
    ("widgets/todo/index.html", "<p>"),
    ("playbooks/todo.md", "Water it.\n"),
    ("widgets/pageless/widget.json", r#"{ "version": 1, "title": "T" }"#),
    ("widgets/radio/widget.json", r#"{ "version": 1, "title": "R", "kind": "embed", "embed": { "url": "https://radio.example/live" } }"#),
];

#[tokio::test]
async fn a_board_is_what_its_files_say() {
    let hub = Hub::with_people().await;
    store(hub.data(), "anna", View::Draft, BOARD, r#"[{ "level": "warning", "file": "widgets/big/index.html", "message": "left out" }]"#);
    let board = hub.boards.board("anna", View::Draft).await.unwrap();
    let tiles: Vec<_> = board.tiles.iter().map(|(name, tile)| (&**name, tile.manifest.data_version, tile.revision.as_str(), tile.page())).collect();
    // The same revisions as ever: a page that is open knows its tiles by them.
    assert_eq!(tiles, [("radio", 1, "b92d303e1b85", None), ("todo", 2, "33f279946717", Some("<p>"))]);
    assert!(board.has("pageless") && !board.has("other"));
    assert!(board.layout.has("todo") && !board.layout.has("radio"));
    assert_eq!((board.playbook("todo").unwrap().text, board.playbook("pageless")), ("Water it.\n", None));
    let problems: Vec<_> = board.problems.iter().map(|problem| (problem.file.as_str(), problem.message.as_str())).collect();
    assert_eq!(problems, [("widgets/pageless/index.html", "file not found"), ("widgets/big/index.html", "left out")]);
    // It is read once.
    std::fs::remove_dir_all(hub.data().join("users/anna")).unwrap();
    assert!(std::ptr::eq(&*board, &*hub.boards.board("anna", View::Draft).await.unwrap()));

    let never_sent = hub.boards.board("ben", View::Draft).await.unwrap();
    assert!(never_sent.tiles.is_empty());
    assert_eq!(never_sent.problems[0].message, "nothing has been uploaded yet: the board appears once your AI has started");
}

#[tokio::test]
async fn a_board_has_what_the_assistant_knows_once_and_only_so_many_hours_of_windows() {
    let hub = Hub::with_people().await;
    let knows = r#"{ "version": 1, "title": "K", "kind": "memory" }"#;
    let refresh = |from: &str, until: &str| {
        let refresh = json!({ "command": "./refresh.mjs", "every": "1h", "window": { "from": from, "until": until, "every": "5m" } });
        json!({ "version": 1, "title": "R", "refresh": refresh }).to_string()
    };
    let (morning, evening) = (refresh("06:00", "12:00"), refresh("16:00", "20:00"));
    let files = [
        ("widgets/knows/widget.json", knows),
        ("widgets/knows-too/widget.json", knows),
        ("widgets/a/widget.json", &morning),
        ("widgets/a/index.html", "<p>"),
        ("widgets/b/widget.json", &evening),
        ("widgets/b/index.html", "<p>"),
    ];
    hub.has("anna", View::Draft, &files);
    let board = hub.boards.board("anna", View::Draft).await.unwrap();
    let windows: Vec<_> = board.tiles.iter().map(|(name, tile)| (&**name, tile.manifest.refresh.as_ref().map(|refresh| refresh.window.is_some()))).collect();
    assert_eq!(windows, [("a", Some(true)), ("b", Some(false)), ("knows", None)]);
    let problems: Vec<_> = board.problems.iter().filter(|problem| problem.file.starts_with("widgets/")).map(|problem| (problem.file.as_str(), problem.message.as_str())).collect();
    assert_eq!(problems.iter().map(|(file, _)| *file).collect::<Vec<_>>(), ["widgets/knows-too/widget.json", "widgets/b/widget.json"]);
    assert!(problems[1].1.starts_with("its \"refresh.window\" is not used"), "{problems:?}");
}

#[tokio::test]
async fn a_file_that_the_disk_damaged_is_left_out_and_said() {
    let hub = Hub::with_people().await;
    hub.has("anna", View::Draft, BOARD);
    let page = hub.data().join("users/anna/snapshots/draft/widgets/todo/index.html");
    std::fs::remove_file(&page).unwrap();
    std::fs::write(page, "other").unwrap();
    let board = hub.boards.board("anna", View::Draft).await.unwrap();
    assert!(board.has("todo") && !board.tiles.contains_key("todo"));
    assert_eq!(hub.log(), [r#"warn  snapshots.damaged account=@anna view=draft what=widgets/todo/index.html so="it is served without them until the next upload""#]);
    let last = board.problems.last().unwrap();
    assert_eq!((last.file.as_str(), last.message_said.as_ref().unwrap().code.as_str()), ("widgets/todo/index.html", "problem.damaged"));
}

#[tokio::test]
async fn without_accounts_it_is_what_the_folder_has_now() {
    let (hub, folder) = Hub::of_folder(BOARD);
    folder.has("widgets/My Tile/index.html", "");
    std::fs::remove_file(folder.0.path().join("theme.json")).unwrap();
    std::os::unix::fs::symlink("/etc/passwd", folder.0.path().join("widgets/pageless/index.html")).unwrap();
    let (_, check) = hub.asks("", "GET", "/api/check", "").await;
    let problems: Vec<_> = check["problems"].as_array().unwrap().iter().map(|problem| (problem["file"].as_str().unwrap(), problem["message"].as_str().unwrap())).collect();
    assert_eq!(
        problems,
        [
            ("theme.json", "file not found; using the default theme"),
            ("widgets/pageless/index.html", "links to a file outside the workspace"),
            ("widgets/My Tile", "is not a valid widget name: use lowercase letters, digits and hyphens, start with a letter or digit, at most 40 characters"),
        ]
    );
    assert_eq!(hub.asks("", "PUT", "/api/data/new", "1").await.0, 404);
    folder.has("widgets/new/index.html", "");
    let (status, stored) = hub.asks("", "PUT", "/api/data/new", "1").await;
    assert_eq!((status, &stored["by"]), (200, &Value::Null));

    let got = page(&hub, "", "?view=published").await;
    assert_eq!(json!([got["mode"], got["user"], got["widgets"]["todo"]["url"]]), json!(["local", "local", "http://localhost:4401/w/local/todo/"]));
    assert!(["view", "workspace", "frameHosts", "pages"].iter().all(|field| got.get(field).is_none()));
}

#[tokio::test]
async fn without_accounts_its_page_hears_what_somebody_writes_in_the_folder() {
    let (hub, folder) = Hub::of_folder(BOARD);
    let looks = async || assert!(hub.kit.work.round("folder").await);
    looks().await;
    let mut page = hub.answers("", "GET", "/api/events", "").await;
    folder.has("widgets/todo/index.html", "<p>new");
    looks().await;
    let heard = hears(&mut page, "event: widget").await;
    let revision = &hub.boards.board("local", View::Draft).await.unwrap().tiles["todo"].revision;
    assert!(heard.ends_with(&format!("event: widget\ndata: {{\"name\":\"todo\",\"revision\":\"{revision}\"}}\n\n")), "{heard}");
    // Without a change nothing is told; a new title is the board's.
    looks().await;
    folder.has("widgets/todo/widget.json", r#"{ "version": 1, "title": "New" }"#);
    looks().await;
    assert_eq!(hears(&mut page, "event: board").await, "event: board\ndata: {}\n\n");
}

/// What the page gets, without the ticket in an address.
async fn page(hub: &Hub, who: &str, query: &str) -> Value {
    let (status, mut board) = hub.asks(who, "GET", &format!("/api/board{query}"), "").await;
    assert_eq!(status, 200, "{board}");
    if let Some(url) = board.pointer_mut("/widgets/todo/url") {
        *url = json!(url.as_str().unwrap().split("&t=").next().unwrap());
    }
    board
}

#[tokio::test]
async fn a_page_gets_all_of_a_board() {
    let hub = Hub::with_people().await;
    hub.has("anna", View::Draft, BOARD);
    let got = page(&hub, "anna", "").await;
    let tile = json!({ "widget": "todo", "x": 0, "y": 0, "w": 4, "h": 3 });
    assert_eq!(got["board"], json!({ "version": 1, "title": "Home", "pinned": [tile] }));
    let of_the_hub = ["appName", "mode", "user", "widgetOrigin", "view", "hasUnpublishedChanges", "frameHosts", "pages"].map(|field| got[field].clone());
    assert_eq!(json!(of_the_hub), json!(["Tilee", "server", "anna", "http://localhost:4401", "draft", true, [], false]));
    assert_eq!((got["workspace"]["online"].clone(), got["theme"]["version"].clone()), (json!(false), json!(1)));
    let todo = &got["widgets"]["todo"];
    assert_eq!(*todo, json!({ "manifest": todo["manifest"], "revision": "33f279946717", "url": "http://localhost:4401/w/anna/todo/?v=draft" }));
    let radio = |got: &Value| json!([got["widgets"]["radio"]["embed"], got["widgets"]["radio"]["url"], got["frameHosts"]]);
    let shows = |allowed| json!({ "url": "https://radio.example/live", "host": "radio.example", "allowed": allowed });
    assert_eq!(radio(&got), json!([shows(false), "", []]));
    assert_eq!(got["problems"].as_array().unwrap().iter().map(|problem| &problem["file"]).collect::<Vec<_>>(), ["widgets/pageless/index.html"]);

    hub.sql("INSERT INTO embed_hosts (user_id, host, added_at) VALUES ('anna', 'radio.example', '2026-01-01T00:00:00.000Z')").await;
    assert_eq!(radio(&page(&hub, "anna", "?view=draft").await), json!([shows(true), "https://radio.example/live", ["radio.example"]]));
    // The page is loaded once for both views, so what one of them shows may be framed in the other.
    let published = page(&hub, "anna", "?view=published").await;
    assert_eq!((&published["widgets"], &published["frameHosts"], &published["view"]), (&json!({}), &json!(["radio.example"]), &json!("published")));
    assert_eq!(published["problems"][0]["messageSaid"]["code"], "problem.no_snapshot");

    let refused = hub.asks("anna", "GET", "/api/board?view=other", "").await;
    assert_eq!(code(&refused), (400, "invalid_view"));
}

/// Today, and then those who share tiles.
struct Today;
struct Shares;

#[derive(Serialize, JsonSchema)]
struct Now {
    now: Vec<Entry>,
}

#[derive(Serialize, JsonSchema)]
struct Entry {
    widget: String,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct Note {
    now_note: String,
}

#[derive(Serialize, JsonSchema)]
struct OfBen {
    manifest: Manifest,
    revision: String,
    url: String,
    shared: bool,
}

impl Part for Today {
    fn adds<'a>(&'a self, shown: &'a mut Shown) -> BoxFuture<'a, Answer<()>> {
        shown.now.push("@ben/list".into());
        shown.layout.add(Now { now: vec![Entry { widget: "@ben/list".into() }] });
        shown.answer.add(Note { now_note: if shown.to == (To::Page { visit: true }) { "Welcome".into() } else { String::new() } });
        Box::pin(async { Ok(()) })
    }

    fn says(&self, types: &mut Types<'_>) {
        types.layout_has::<Now>();
        types.answer_has::<Note>();
    }
}

impl Part for Shares {
    fn adds<'a>(&'a self, shown: &'a mut Shown) -> BoxFuture<'a, Answer<()>> {
        for tile in &shown.now {
            let manifest = Manifest::of(&json!({ "version": 1, "title": "List" }), "", &mut Problems::default()).unwrap();
            shown.frames.insert("list.example".into());
            shown.tiles.entry(tile.clone()).or_default().add(OfBen { manifest, revision: "1".into(), url: "https://list.example/".into(), shared: true });
        }
        Box::pin(async { Ok(()) })
    }

    fn says(&self, types: &mut Types<'_>) {
        types.tiles_may_have::<OfBen>();
    }
}

#[tokio::test]
async fn the_areas_further_down_add_what_they_know() {
    let hub = Hub::with_people().await;
    hub.has("anna", View::Draft, BOARD);
    hub.boards.adds(Today);
    hub.boards.adds(Shares);
    let got = page(&hub, "anna", "?visit=1").await;
    assert_eq!((&got["board"]["now"], &got["nowNote"]), (&json!([{ "widget": "@ben/list" }]), &json!("Welcome")));
    let list = &got["widgets"]["@ben/list"];
    assert_eq!(json!([list["manifest"]["title"], list["revision"], list["url"], list["shared"]]), json!(["List", "1", "https://list.example/", true]));
    assert_eq!((list.as_object().unwrap().len(), &got["frameHosts"]), (4, &json!(["list.example"])));
    assert_eq!(hub.boards.frames(session("anna")).await.unwrap(), ["list.example".to_owned()].into());

    // The page's types say so too, whatever the boards know of it themselves.
    let types = hub.boards.routes().as_typescript();
    let of = |name: &str| types.split_once(&format!("\nexport type {name} = {{")).unwrap().1.split("\n}").next().unwrap().to_owned();
    assert!(of("BoardLayout").ends_with("\n  now: Array<Entry>;"), "{types}");
    assert!(of("BoardResponse").ends_with("\n  nowNote: string;"), "{types}");
    assert!(of("WidgetInfo").contains("\n  url: string;\n") && of("WidgetInfo").ends_with("\n  withheld?: TileWithheld;\n  shared?: boolean;"), "{types}");
}

/// What a part adds and does not say.
struct Silent;

impl Part for Silent {
    fn adds<'a>(&'a self, shown: &'a mut Shown) -> BoxFuture<'a, Answer<()>> {
        shown.answer.add(Note { now_note: String::new() });
        Box::pin(async { Ok(()) })
    }
}

#[tokio::test]
#[should_panic(expected = "nowNote")]
async fn what_is_added_is_said_for_the_pages_types() {
    let hub = Hub::with_people().await;
    hub.boards.adds(Silent);
    _ = hub.boards.frames(session("anna")).await;
}

struct Connectors;

impl Part for Connectors {
    fn adds<'a>(&'a self, shown: &'a mut Shown) -> BoxFuture<'a, Answer<()>> {
        Box::pin(async move {
            assert_eq!((&*shown.caller.account, shown.view, shown.to), ("anna", View::Draft, To::Builder));
            shown.problems.error("widgets/todo/widget.json", say!("problem.file_missing"), "");
            Ok(())
        })
    }

    fn opens(&self, _: &Caller, stream: Stream) -> Stream {
        stream.line().tell(&Event::new("build", &json!({ "id": "b1" })));
        stream.hearing(Topic::Operators)
    }
}

#[tokio::test]
async fn whoever_builds_it_is_told_what_is_wrong() {
    let hub = Hub::with_people().await;
    let from_outside = [
        ("board.json", r#"{ "title": "Home" }"#),
        ("theme.json", "{}"),
        ("widgets/todo/widget.json", r#"{ "version": 1, "title": "T" }"#),
        ("widgets/todo/index.html", "<p>"),
        ("widgets/news/widget.json", r#"{ "version": 1, "title": "N", "from": { "source": "press", "version": "v1" } }"#),
        ("widgets/news/index.html", "<p>"),
    ];
    hub.has("anna", View::Draft, &from_outside);
    let check = async || hub.asks("bw_1", "GET", "/api/check", "").await.1;
    assert_eq!(check().await, json!({ "ok": true, "problems": [], "runtimeErrors": [], "viewers": 0 }));

    let fails =
        async |widget: &str, message: &str| hub.asks("anna", "POST", "/api/widget-errors", json!({ "widget": widget, "message": message, "stack": "at 1" }).to_string()).await;
    assert_eq!(fails("todo", "query \"a\": no table").await, (200, json!({ "ok": true })));
    for _ in 0..2 {
        fails("news", "Anna owes 5").await;
    }
    let errors = check().await["runtimeErrors"].clone();
    assert_eq!((errors.as_array().unwrap().len(), &errors[0]["message"], &errors[0]["stack"]), (2, &json!("query \"a\": no table"), &json!("at 1")));
    let not_told = "its page reported an error while it ran; the widget is published by its source, whose text is not shown";
    assert_eq!((&errors[1]["source"], &errors[1]["message"], &errors[1]["stack"]), (&json!("press"), &json!(not_told), &json!("")));

    hub.boards.works_again(&tile("anna", "todo"), View::Draft, "query \"a\"");
    assert_eq!(check().await["runtimeErrors"].as_array().unwrap().len(), 1);
    hub.clock.move_by(10 * 60_000 + 1);
    assert_eq!(check().await["ok"], true);

    hub.boards.adds(Connectors);
    let check = check().await;
    assert_eq!((&check["ok"], &check["problems"][0]["messageSaid"]["code"]), (&json!(false), &json!("problem.file_missing")));
}

#[tokio::test]
async fn its_pages_hear_what_happens() {
    let hub = Hub::with_people().await;
    hub.has_tiles("anna", &["todo"]);
    hub.boards.adds(Connectors);
    let mut stream = hub.answers("anna", "GET", "/api/events", "").await;
    let stored = hub.asks("anna", "PUT", "/api/data/todo", "[1]").await.1;
    let heard = hears(&mut stream, "event: data").await;
    assert!(
        heard.ends_with(&format!(
            "event: build\ndata: {{\"id\":\"b1\"}}\n\nevent: data\ndata: {{\"name\":\"todo\",\"data\":[1],\"updatedAt\":{},\"by\":{{\"id\":\"anna\",\"name\":\"Anna\"}}}}\n\n",
            stored["updatedAt"]
        )),
        "{heard}"
    );
    assert_eq!(hub.asks("anna", "GET", "/api/check", "").await.1["viewers"], 1);
}

#[tokio::test]
async fn a_visitor_sees_what_is_published_and_shared_with_them() {
    let hub = Hub::with_people().await;
    hub.has("anna", View::Published, BOARD);
    hub.sql("INSERT INTO person_shares (owner_id, widget, person_id, access, shared_at) VALUES ('anna', 'radio', 'ben', 'edit', '2026-01-01T00:00:00.000Z')").await;
    let seen = async |name| hub.boards.seen(Visitor::User { id: "ben".into() }, &tile("anna", name)).await.unwrap().map(|seen| (seen.tile().revision.clone(), json!(seen.access)));
    assert_eq!(seen("todo").await, Some(("33f279946717".into(), json!("edit"))));
    assert_eq!(seen("plan").await, None);
    // A site from elsewhere is shown to others once the owner allowed it, and has nothing that could be changed.
    assert_eq!(seen("radio").await, None);
    hub.sql("INSERT INTO embed_hosts (user_id, host, added_at) VALUES ('anna', 'radio.example', '2026-01-01T00:00:00.000Z')").await;
    assert_eq!(seen("radio").await, Some(("b92d303e1b85".into(), json!("view"))));
}

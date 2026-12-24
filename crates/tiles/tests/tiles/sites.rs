//! Sites: what a workspace sends, who sees it where, and what it may do there.

use std::fs;
use std::io;
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use tilee_boards::View;
use tilee_kit::live::{Event, Topic};
use tilee_kit::settings::Env;
use tilee_kit::{Console, Deleted, Kit, Log, Tuning};
use tilee_tiles::{ShownAnew, ToOthers};
use tilee_views::File;

use crate::hub::{Got, Hub, PAGE, TILES, tile};

const DRAFT: &str = "/api/workspace/sites/draft/budget";
const PUBLISHED: &str = "/api/workspace/sites/published/budget";
const PUBLIC: &str = "/sites/anna/budget/";
const MANIFEST: &str = r#"{"version":1,"title":"Budget","from":{"source":"ci","version":"1.0"}}"#;
const MINUTE: i64 = 60_000;
const DAY: i64 = 24 * 60 * MINUTE;

type Files<'a> = &'a [(&'a str, &'a [u8])];

/// The policy and the caching of every refusal where sites are.
const REFUSED: &str = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors https://tilee.example; sandbox";

fn site(page: &str) -> [(&str, &[u8]); 4] {
    [("index.html", page.as_bytes()), ("assets/main.js", b"fetch('./data.json')"), ("assets/font.woff2", &[0, 159, 146, 150]), ("data.json", b"{}")]
}

/// What a workspace sends: its first line, and the bytes of the files.
fn body(first: &Value, files: Files) -> Vec<u8> {
    let bytes = files.iter().flat_map(|(_, bytes)| bytes.iter().copied());
    first.to_string().into_bytes().into_iter().chain(*b"\n").chain(bytes).collect()
}

fn sent(files: Files) -> Vec<u8> {
    body(&first(files), files)
}

fn first(files: Files) -> Value {
    let list: Vec<_> = files.iter().map(|(path, bytes)| json!({ "path": path, "size": bytes.len() })).collect();
    json!({ "version": 1, "commit": "abc1234", "hash": "a".repeat(64), "site": MANIFEST, "files": list })
}

/// A hub with a tile that shows Anna's site `budget`, on her page.
async fn hub() -> Hub {
    let hub = Hub::with_people().await;
    let tile = r#"{ "version": 1, "title": "Budget", "kind": "site", "site": "budget" }"#;
    for view in View::BOTH {
        hub.has_files("anna", view, vec![File { path: "widgets/money/widget.json".into(), text: tile.into() }]);
    }
    hub.sql(
        "INSERT INTO pages (user_id, enabled, about, indexing, background, listed, updated_at) VALUES ('anna', 1, '', 0, 0, 0, '2026-01-01T00:00:00.000Z');
         INSERT INTO page_shares (owner_id, widget) VALUES ('anna', 'money');",
    )
    .await;
    hub
}

/// The same with the site in both views.
async fn with_site() -> Hub {
    let hub = hub().await;
    for (path, page) in [(DRAFT, "draft"), (PUBLISHED, "published")] {
        assert_eq!(hub.asks("bw_anna", "PUT", path, sent(&site(page))).await.0, 200);
    }
    hub
}

async fn on_board(hub: &Hub, view: &str) -> Value {
    hub.asks("anna", "GET", &format!("/api/board?view={view}"), "").await.1["widgets"]["money"].take()
}

/// Where Anna sees her site, without the origin.
async fn own(hub: &Hub, view: &str) -> String {
    on_board(hub, view).await["url"].as_str().unwrap().strip_prefix(TILES).unwrap().to_owned()
}

fn code((status, body): &(u16, Value)) -> (u16, &str) {
    (*status, body["error"]["code"].as_str().unwrap_or_default())
}

fn policy(base: &str, sandbox: &str) -> String {
    format!(
        "default-src 'none'; script-src {base} 'unsafe-inline'; style-src {base} 'unsafe-inline'; img-src {base} data: blob:; font-src {base} data:; connect-src {base}; \
         media-src {base} data: blob:; manifest-src {base}; worker-src blob:; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri {base}; frame-ancestors {PAGE}; \
         sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox{sandbox}"
    )
}

#[track_caller]
fn refused(got: &Got) -> u16 {
    assert!(got.status >= 400, "{}: {}", got.status, got.text());
    assert_eq!((got.header("content-security-policy"), got.header("cache-control"), got.header("x-robots-tag")), (REFUSED, "no-store", "noindex, nofollow"));
    assert_eq!((got.header("x-content-type-options"), got.header("access-control-allow-origin")), ("nosniff", "*"));
    got.status
}

#[tokio::test]
async fn a_workspace_sends_its_sites_whole_and_takes_them_away() {
    let hub = hub().await;
    let heard = Arc::new(Mutex::new(Vec::new()));
    let hears = Arc::clone(&heard);
    hub.kit.live.watch(move |topic, event| hears.lock().unwrap().push((topic.clone(), event.clone())));
    let anew = Arc::new(Mutex::new(Vec::new()));
    let hears = Arc::clone(&anew);
    hub.kit.on(move |ShownAnew(tile)| hears.lock().unwrap().push(tile.clone()));
    let (status, answer) = hub.asks("bw_anna", "PUT", DRAFT, sent(&site("one"))).await;
    assert_eq!((status, &answer["ok"], answer["version"].as_str().unwrap().len()), (200, &json!(true), 16));
    assert_eq!(hub.asks("bw_anna", "PUT", PUBLISHED, sent(&site("one"))).await, (200, answer));
    let hash = "a".repeat(64);
    assert_eq!(hub.asks("bw_anna", "GET", "/api/workspace/sites", "").await, (200, json!({ "draft": { "budget": hash }, "published": { "budget": hash } })));
    assert_eq!(hub.asks("bw_ben", "GET", "/api/workspace/sites", "").await.1, json!({ "draft": {}, "published": {} }));

    for _ in 0..2 {
        assert_eq!(hub.asks("bw_anna", "DELETE", DRAFT, "").await, (200, json!({ "ok": true })));
    }
    assert_eq!(hub.asks("bw_anna", "GET", "/api/workspace/sites", "").await.1["draft"], json!({}));
    // The board hears of each change, and of what is published whoever shows the tile to others.
    let of = |view: &str| (Topic::Account("anna".into()), Event::new("board", &json!({ "view": view })));
    assert_eq!(*heard.lock().unwrap(), [of("draft"), of("published"), of("draft")]);
    hub.kit.work.settled().await;
    assert_eq!(*anew.lock().unwrap(), [tile("anna", "money")]);
}

#[tokio::test]
async fn a_site_is_refused_whole_with_the_reason() {
    let hub = hub().await;
    let files = site("one");
    let with = |name: &str, what: Value| {
        let mut first = first(&files);
        first[name] = what;
        body(&first, &files)
    };
    let more = |path, bytes| sent(&[&files[..], &[(path, bytes)]].concat());
    let large = vec![0; 1024 * 1024 + 1];
    for (what, answer, says) in [
        (b"{}".to_vec(), (400, "invalid_body"), "the body starts with one line of JSON of at most 262144 bytes, then the files' bytes"),
        ([&vec![b' '; 262_145][..], b"\n"].concat(), (400, "invalid_body"), "the body starts with"),
        (b"{\n".to_vec(), (400, "invalid_body"), "the first line of the body must be JSON"),
        (b"{\"a\":\"\xff\"}\n".to_vec(), (400, "invalid_body"), "the first line of the body must be JSON"),
        (b"[]\n".to_vec(), (400, "invalid_body"), "the first line must be { \"version\": 1,"),
        (with("version", json!(2)), (400, "invalid_body"), "version must be 1"),
        (with("commit", json!("HEAD")), (400, "invalid_body"), "commit must be a commit sha"),
        (with("hash", json!("abc")), (400, "invalid_body"), "hash must be the hex of a hash of the site"),
        (with("site", Value::Null), (400, "invalid_body"), "site must be the text of site.json"),
        (with("site", json!("")), (400, "invalid_site"), "site.json is not valid JSON"),
        (with("site", json!(" ".repeat(20_000))), (413, "invalid_site"), "site.json has at most 16 KB"),
        (with("files", json!({})), (400, "invalid_body"), "files must be a list of"),
        (with("files", json!([{ "path": "index.html", "size": 3 }, { "path": "a.js", "size": -1 }])), (400, "invalid_body"), "files[1] must be { \"path\", \"size\" }"),
        (with("files", json!([{ "path": "index.html", "size": 3 }])), (400, "invalid_body"), "the files' sizes add up to 3 bytes, and 29 follow the first line"),
        (sent(&files)[..200].to_vec(), (400, "invalid_body"), "the body starts with"),
        (sent(&files).split_last().unwrap().1.to_vec(), (400, "invalid_body"), "the files' sizes add up to 29 bytes, and 28 follow the first line"),
        (more("../x.js", b""), (400, "invalid_path"), "\"../x.js\" starts with a dot"),
        (more("x.exe", b""), (400, "invalid_kind"), "\"x.exe\" is of a kind a site may not have"),
        (more("big.js", &large), (413, "file_too_large"), "\"big.js\" has 1048577 bytes; a file of a site has at most 1 MB"),
        (vec![b' '; 17 * 1024 * 1024 + 1], (413, "site_too_large"), "a site has at most 16 MB"),
    ] {
        // It counts for the times in an hour, also when it is refused.
        hub.clock.move_by(60 * MINUTE);
        let refused = hub.asks("bw_anna", "PUT", DRAFT, what).await;
        assert_eq!(code(&refused), answer, "{refused:?}");
        assert!(refused.1["error"]["message"].as_str().unwrap().starts_with(says), "{refused:?}");
    }
    assert_eq!(hub.asks("bw_anna", "GET", "/api/workspace/sites", "").await.1["draft"], json!({}));
    assert!(!hub.data().join("users/anna/sites").exists());

    for (path, answer) in [("latest/budget", (404, "unknown_view")), ("draft/Budget", (400, "invalid_site_name")), ("draft/..%2fbudget", (400, "invalid_site_name"))] {
        for method in ["PUT", "DELETE"] {
            assert_eq!(code(&hub.asks("bw_anna", method, &format!("/api/workspace/sites/{path}"), "").await), answer);
        }
    }
    for (method, path) in [("PUT", DRAFT), ("DELETE", DRAFT), ("GET", "/api/workspace/sites")] {
        assert_eq!(hub.asks("anna", method, path, "").await.0, 403);
    }
}

#[tokio::test]
async fn an_account_has_so_many_sites_and_sends_them_so_often() {
    let hub = hub().await;
    let put = async |name: &str| hub.asks("bw_anna", "PUT", &format!("/api/workspace/sites/draft/{name}"), sent(&site(name))).await;
    for name in ["a", "b", "c", "d", "e", "a"] {
        assert_eq!(put(name).await.0, 200);
    }
    let sixth = put("f").await;
    assert_eq!((code(&sixth), &sixth.1["error"]["message"]), ((409, "too_many_sites"), &json!("an account has at most 5 sites")));
    assert_eq!(fs::read_dir(hub.data().join("users/anna/sites/draft")).unwrap().count(), 5);
    assert_eq!(hub.asks("bw_anna", "PUT", PUBLISHED, sent(&site("one"))).await.0, 200);

    for _ in 8..29 {
        assert_eq!(put("a").await.0, 200);
    }
    hub.clock.move_by(90_000);
    assert_eq!(put("a").await.0, 200);
    let refused = hub.answers("bw_anna", "PUT", DRAFT, sent(&site("one"))).await;
    assert_eq!((refused.status, refused.header("retry-after")), (429, "3510"));
    let says = "an account's sites are taken at most 30 times an hour; try again in 59 minutes";
    assert_eq!(serde_json::from_slice::<Value>(&refused.body).unwrap(), json!({ "error": { "code": "too_many_uploads", "message": says } }));
    assert_eq!((hub.asks("bw_anna", "DELETE", DRAFT, "").await.0, hub.asks("bw_ben", "PUT", DRAFT, sent(&site("one"))).await.0), (200, 200));
}

#[tokio::test]
async fn sites_count_for_what_a_workspace_may_keep_on_the_hub() {
    let hub = Hub::with(&[("UPLOADS_LIMIT_MB", "1")]).await;
    let (half, more) = (vec![b' '; 500_000], vec![b' '; 700_000]);
    let page = |bytes: &[u8]| sent(&[("index.html", bytes)]);
    assert_eq!(hub.asks("bw_anna", "PUT", DRAFT, page(&half)).await.0, 200);
    assert_eq!(code(&hub.asks("bw_anna", "PUT", PUBLISHED, page(&more)).await), (413, "workspace_uploads_full"));
    assert_eq!(hub.asks("bw_anna", "PUT", DRAFT, page(&more)).await.0, 200, "it takes the place of the first");
    let files = |view: &str| fs::read_dir(hub.data().join("users/anna/sites").join(view)).map_or(0, |files| files.count());
    assert_eq!((files("draft"), files("published")), (1, 0));
}

#[tokio::test]
async fn nothing_is_left_of_a_site_that_came_too_late() {
    let hub = hub().await;
    fs::remove_dir_all(hub.data().join("users")).unwrap();
    hub.sql("UPDATE users SET suspended_at = '2026-01-01T00:00:00.000Z' WHERE id = 'anna'").await;
    assert_eq!(code(&hub.asks("bw_anna", "PUT", DRAFT, sent(&site("one"))).await), (401, "invalid_token"));
    assert!(!hub.data().join("users/anna/sites").exists());
}

#[tokio::test]
async fn a_board_says_where_its_sites_are_and_which_never_came() {
    let hub = hub().await;
    let missing = async || {
        let check = hub.asks("bw_anna", "GET", "/api/check", "").await.1;
        let problems = check["problems"].as_array().unwrap().iter().filter(|problem| problem["file"] == "widgets/money/widget.json");
        problems.map(|problem| problem["messageSaid"].clone()).collect::<Vec<_>>()
    };
    assert_eq!(missing().await, [json!({ "code": "problem.site_missing", "values": { "name": "budget" } })]);
    let before = on_board(&hub, "draft").await;
    assert_eq!((&before["url"], &before["site"]), (&json!(""), &json!({ "name": "budget", "public": null })));

    assert_eq!(hub.asks("bw_anna", "PUT", DRAFT, sent(&site("one"))).await.0, 200);
    assert_eq!(missing().await, Vec::<Value>::new());
    let draft = on_board(&hub, "draft").await;
    assert_ne!(draft["revision"], before["revision"]);
    assert_eq!((draft["revision"].as_str().unwrap().len(), &draft["site"]["public"]), (12, &Value::Null), "nothing is published yet");

    assert_eq!(hub.asks("bw_anna", "PUT", PUBLISHED, sent(&site("one"))).await.0, 200);
    let shows = json!({ "name": "budget", "public": format!("{TILES}{PUBLIC}"), "from": { "source": "ci", "version": "1.0" } });
    for view in ["draft", "published"] {
        let tile = on_board(&hub, view).await;
        assert_eq!((&tile["site"], &tile["revision"]), (&shows, &draft["revision"]), "{view}");
        assert!(tile["url"].as_str().unwrap().starts_with(&format!("{TILES}/site/anna/budget/{view}/")));
    }
}

#[tokio::test]
async fn an_owner_sees_each_version_of_their_site_at_an_address_of_its_own() {
    let hub = with_site().await;
    let draft = own(&hub, "draft").await;
    let page = hub.gets(&draft, &[("sec-fetch-dest", "iframe")]).await;
    assert_eq!((page.status, page.text().as_str(), page.header("content-type")), (200, "draft", "text/html; charset=utf-8"));
    assert_eq!(page.header("content-security-policy"), policy(&format!("{TILES}{draft}"), ""));
    assert_eq!((page.header("cache-control"), page.header("x-robots-tag")), ("private, max-age=604800, immutable", "noindex, nofollow"));
    for (name, value) in [
        ("x-content-type-options", "nosniff"),
        ("access-control-allow-origin", "*"),
        ("cross-origin-resource-policy", "cross-origin"),
        ("cross-origin-opener-policy", "same-origin"),
        ("referrer-policy", "no-referrer"),
        ("x-dns-prefetch-control", "off"),
    ] {
        assert_eq!(page.header(name), value);
    }
    let font = hub.gets(&format!("{draft}assets/font.woff2"), &[]).await;
    assert_eq!((font.body.as_slice(), font.header("content-type")), (&[0, 159, 146, 150][..], "font/woff2"));
    let held = hub.gets(&format!("{draft}assets/font.woff2"), &[("if-none-match", font.header("etag"))]).await;
    assert_eq!((held.status, held.body.len(), held.header("etag")), (304, 0, font.header("etag")));
    assert_eq!(hub.gets(&own(&hub, "published").await, &[]).await.text(), "published");
    let without_slash = hub.gets(&format!("{}?a=1", draft.trim_end_matches('/')), &[]).await;
    assert_eq!((without_slash.status, without_slash.header("location")), (308, format!("{draft}?a=1").as_str()));

    // It is the same all day, and holds for a week at least.
    hub.clock.move_by(1000);
    let (again, first) = (own(&hub, "draft").await, draft.clone());
    assert!(again == draft || again != first && hub.gets(&first, &[]).await.status == 200);
    hub.clock.move_by(7 * DAY - 2000);
    assert_eq!(hub.gets(&draft, &[]).await.status, 200);
    hub.clock.move_by(DAY + 2000);
    assert_eq!(refused(&hub.gets(&draft, &[]).await), 403);

    let draft = own(&hub, "draft").await;
    hub.sql("UPDATE users SET suspended_at = '2026-01-01T00:00:00.000Z' WHERE id = 'anna'").await;
    assert_eq!(refused(&hub.gets(&draft, &[]).await), 404);
    hub.sql("UPDATE users SET suspended_at = NULL").await;
    assert_eq!(hub.gets(&draft, &[]).await.status, 200);
    // Of the next version the board has another address.
    assert_eq!(hub.asks("bw_anna", "PUT", DRAFT, sent(&site("two"))).await.0, 200);
    assert_eq!(refused(&hub.gets(&draft, &[]).await), 404);
    assert_eq!(hub.gets(&own(&hub, "draft").await, &[]).await.text(), "two");
}

#[tokio::test]
async fn what_is_refused_where_sites_are_does_nothing_and_names_nothing() {
    let hub = with_site().await;
    let own = own(&hub, "draft").await;
    assert_eq!(refused(&hub.gets(&own, &[("sec-fetch-dest", "document")]).await), 403);
    let signed = own.split('/').nth(5).unwrap();
    let [version, until, signature] = signed.split('.').collect::<Vec<_>>()[..] else { panic!("{signed}") };
    let later = until.parse::<u64>().unwrap() + 86_400;
    for wrong in [
        own.replace("/anna/", "/ben/"),
        own.replace("/budget/", "/other/"),
        own.replace("/draft/", "/published/"),
        own.replace(version, "0000000000000000"),
        own.replace(until, &later.to_string()),
        own.replace(signature, &"A".repeat(43)),
        own.replace(signed, version),
        own.replace(signed, "."),
    ] {
        assert_eq!(refused(&hub.gets(&wrong, &[]).await), 403, "{wrong}");
    }
    let bad = [
        "%0d%0aX-Injected:%201",
        "a%00b",
        "%E0%A4%A",
        "%",
        "a%2Fb",
        "%C0%AF",
        "x%20'unsafe-eval'%3B%20sandbox%20allow-same-origin",
        "site.json",
        "assets",
        "assets/",
        ".",
        "assets%2Fmain.js",
        "/",
    ];
    for bad in bad {
        for path in [format!("{own}{bad}"), format!("{PUBLIC}{bad}"), format!("/site/{bad}"), format!("/sites/{bad}"), format!("/sites/{bad}/budget/")] {
            assert_eq!(refused(&hub.gets(&path, &[]).await), 404, "{path}");
        }
        for path in [format!("/site/{bad}/budget/draft/{signed}/"), format!("/site/anna/{bad}/draft/{signed}/"), format!("/site/anna/budget/{bad}/{signed}/")] {
            assert!(matches!(refused(&hub.gets(&path, &[]).await), 403 | 404), "{path}");
        }
    }
    for path in [&own, PUBLIC] {
        let request = axum::http::Request::post(path).header("host", "tiles.example").body(axum::body::Body::empty()).unwrap();
        assert_eq!(refused(&hub.sends(request).await), 404);
    }
}

#[tokio::test]
async fn everybody_sees_a_site_while_it_is_on_its_owners_page() {
    let hub = with_site().await;
    let shown = hub.gets(PUBLIC, &[("sec-fetch-dest", "document")]).await;
    assert_eq!((shown.status, shown.text().as_str()), (200, "published"));
    assert_eq!(shown.header("content-security-policy"), policy(&format!("{TILES}{PUBLIC}"), " allow-downloads"));
    assert_eq!((shown.header("cache-control"), shown.header("x-robots-tag")), ("no-cache", "noindex, nofollow"));
    assert_eq!(hub.gets(&format!("{PUBLIC}assets/main.js"), &[]).await.header("content-type"), "text/javascript; charset=utf-8");
    assert_eq!(hub.gets(&format!("{PUBLIC}%69ndex.html"), &[]).await.text(), "published");
    let without_slash = hub.gets("/sites/anna/budget", &[]).await;
    assert_eq!((without_slash.status, without_slash.header("location")), (308, PUBLIC));
    assert_eq!(refused(&hub.gets("/sites/ben/budget/", &[]).await), 404);
    assert_eq!(refused(&hub.gets("/sites/anna/other/", &[]).await), 404);

    hub.sql("UPDATE pages SET indexing = 1").await;
    let indexed = hub.gets(PUBLIC, &[]).await;
    assert_eq!((indexed.status, indexed.headers.contains_key("x-robots-tag")), (200, false));
    for (off, on) in [
        ("UPDATE pages SET enabled = 0", "UPDATE pages SET enabled = 1"),
        ("DELETE FROM page_shares", "INSERT INTO page_shares (owner_id, widget) VALUES ('anna', 'money')"),
        ("UPDATE users SET suspended_at = '2026-01-01T00:00:00.000Z' WHERE id = 'anna'", "UPDATE users SET suspended_at = NULL"),
    ] {
        hub.sql(off).await;
        for path in [PUBLIC, "/sites/anna/budget", "/sites/anna/budget/data.json"] {
            assert_eq!(refused(&hub.gets(path, &[]).await), 404, "{off}");
        }
        hub.sql(on).await;
        assert_eq!(hub.gets(PUBLIC, &[]).await.status, 200, "{on}");
    }
    // To take the published site away ends it too, whatever the draft has.
    assert_eq!(hub.asks("bw_anna", "DELETE", PUBLISHED, "").await.0, 200);
    assert_eq!(refused(&hub.gets(PUBLIC, &[]).await), 404);
    assert_eq!(on_board(&hub, "draft").await["site"]["public"], Value::Null);
}

#[tokio::test]
async fn whoever_asks_too_often_waits() {
    let hub = with_site().await;
    let own = own(&hub, "draft").await;
    let wrong = own.replace("/anna/", "/ben/");
    for _ in 0..1200 {
        assert_eq!(hub.gets(&wrong, &[]).await.status, 403);
    }
    for path in [&wrong, &own] {
        let waits = hub.gets(path, &[]).await;
        assert_eq!((refused(&waits), waits.header("retry-after"), waits.text().as_str()), (429, "60", "Too many requests; try again in a minute."));
    }
    assert_eq!(hub.gets(PUBLIC, &[]).await.status, 200, "it is counted by itself");
    hub.clock.move_by(MINUTE);
    assert_eq!(hub.gets(&own, &[]).await.status, 200);
}

#[tokio::test]
async fn a_change_that_was_cut_off_takes_no_site_away() {
    let hub = with_site().await;
    let own = own(&hub, "draft").await;
    let folder = hub.data().join("users/anna/sites/draft");
    fs::rename(folder.join("budget"), folder.join(".old-budget-x1")).unwrap();
    assert_eq!(hub.gets(&own, &[]).await.text(), "draft");
}

/// Where a command says what it does.
#[derive(Default)]
struct Said(Mutex<Vec<String>>);

impl Console for Said {
    fn out(&self, line: String) {
        self.0.lock().unwrap().push(line);
    }

    fn say(&self, line: String) {
        self.0.lock().unwrap().push(format!("({line})"));
    }

    fn read(&self, _: u64) -> io::Result<Vec<u8>> {
        Ok(Vec::new())
    }
}

/// The exit code of the operator's command, which is given beside the hub, and what it says.
async fn site_host(hub: &Hub, words: &[&str]) -> (u8, String) {
    let words: Vec<_> = ["site-host"].iter().chain(words).map(|&word| word.to_owned()).collect();
    let said = Arc::new(Said::default());
    let env: Env = [("MODE", "server"), ("PUBLIC_ORIGIN", PAGE), ("WIDGET_ORIGIN", TILES), ("DATA_DIR", hub.data().to_str().unwrap())].into_iter().collect();
    let kit = || Kit::open(&env, Tuning::default(), hub.clock.clone(), Log::new(Box::new(|line| panic!("{line}"))));
    let code = tilee_tiles::commands().run(&words, &env, Arc::clone(&said) as Arc<dyn Console>, kit).await;
    let said = said.0.lock().unwrap().join("\n");
    (code, said)
}

#[tokio::test]
async fn an_operator_gives_a_site_a_host_of_its_own() {
    let hub = with_site().await;
    const HOST: &str = "notes.example.org";
    assert_eq!(site_host(&hub, &[]).await, (0, "(No site has a host name of its own.)".to_owned()));
    assert!(hub.gets("/sites/anna/budget/", &[]).await.status == 200 && !hub.is_site(HOST));
    let (code, says) = site_host(&hub, &["@Anna", "budget", "Notes.Example.org."]).await;
    assert!(
        code == 0 && says.starts_with("(notes.example.org now answers with the site anna/budget, while that site is public: a tile of it on the page of anna, and the page on."),
        "{says}"
    );
    let since = hub.kit.clock.now().to_string();
    let file = hub.data().join("site-hosts.json");
    let stored: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    assert_eq!(stored["hosts"][0]["since"].as_str().unwrap()[..16], since[..16]);
    let since = stored["hosts"][0]["since"].as_str().unwrap();
    let text = format!(
        "{{\n  \"version\": 1,\n  \"hosts\": [\n    {{\n      \"host\": \"{HOST}\",\n      \"user\": \"anna\",\n      \"site\": \"budget\",\n      \"since\": \"{since}\"\n    }}\n  ]\n}}\n"
    );
    assert_eq!(fs::read_to_string(&file).unwrap(), text);

    assert!(hub.is_site(HOST) && !hub.is_site("example.org") && !hub.is_site("tiles.example"));
    let shown = hub.asks_host(HOST, "GET", "/").await;
    assert_eq!((shown.status, shown.text().as_str(), shown.header("cache-control")), (200, "published", "no-cache"));
    assert_eq!(shown.header("content-security-policy"), policy("https://notes.example.org/", " allow-downloads"));
    assert_eq!(hub.asks_host("Notes.example.ORG", "GET", "/data.json?a=1").await.text(), "{}");
    // Nothing else is there.
    for path in ["/sites/anna/budget/", "/w/anna/money/", "/site.json", "/assets/", "/%2e%2e/"] {
        assert_eq!(refused(&hub.asks_host(HOST, "GET", path).await), 404, "{path}");
    }
    assert_eq!(refused(&hub.asks_host(HOST, "POST", "/").await), 405);
    hub.sql("UPDATE pages SET enabled = 0").await;
    assert_eq!(refused(&hub.asks_host(HOST, "GET", "/").await), 404);
    hub.sql("UPDATE pages SET enabled = 1").await;

    for (words, code, said) in [
        (&["nobody", "budget", "x.example.org"][..], 1, "there is no user \"nobody\""),
        (&["anna", "Budget", "x.example.org"], 1, "\"Budget\" is not a site name"),
        (&["anna", "budget", "not a host"], 1, "\"not a host\" is not a host name such as"),
        (&["anna", "budget", "tiles.example"], 1, "tiles.example is the hub's own address"),
        (&["anna", "budget", "tilee.example"], 1, "tilee.example is the hub's own address"),
        (&["anna", "budget"], 2, ""),
        (&["--remove"], 2, ""),
        (&["--remove", "not a host"], 2, "site-host --remove needs exactly one host name"),
        (&["--remove", "x.example.org"], 0, "x.example.org is not given to any site"),
        (&["ben", "notes", HOST], 0, "notes.example.org now answers with the site ben/notes (it showed anna/budget before)"),
        (&["anna", "budget", "a.example.org:8443"], 0, "a.example.org:8443 now answers"),
    ] {
        let (was, says) = site_host(&hub, words).await;
        assert!(was == code && says.contains(said), "{words:?}: {was} {says}");
    }
    let listed = site_host(&hub, &[]).await.1;
    let begins: Vec<_> = listed.lines().map(|line| line.split_once("  since ").unwrap().0).collect();
    assert_eq!(begins, ["a.example.org:8443  anna/budget", "notes.example.org  ben/notes"]);
    assert_eq!(hub.asks_host("a.example.org:8443", "GET", "/").await.header("content-security-policy"), policy("https://a.example.org:8443/", " allow-downloads"));

    // Whoever asks by the name alone wants to know whether people of this server have something there.
    assert_eq!([HOST, "a.example.org", "a.example.org:8443", "example.org"].map(hub.area.is_name_of_a_site()), [true, true, false, false]);

    // It goes with its account, or when the operator takes it back.
    hub.kit.tell(&Deleted { account: "anna".into() });
    assert!(!hub.is_site("a.example.org:8443") && hub.is_site(HOST));
    assert_eq!(site_host(&hub, &["--remove", HOST]).await.0, 0);
    assert!(!hub.is_site(HOST));
}

#[tokio::test]
async fn others_see_a_site_where_everybody_does() {
    let hub = with_site().await;
    let shown = async || {
        let published = hub.boards.board("anna", View::Published).await.unwrap();
        let mut all = hub.area.to_others(&[(tile("anna", "money"), Arc::clone(&published)), (tile("anna", "gone"), published)]).await.unwrap();
        assert_eq!(all.pop(), Some(ToOthers { revision: String::new(), site: None }));
        all.pop().unwrap()
    };
    let first = shown().await;
    assert_eq!((first.site.as_deref(), first.revision.len()), (Some("https://tiles.example/sites/anna/budget/"), 12));
    hub.asks("bw_anna", "PUT", PUBLISHED, sent(&site("another"))).await;
    let second = shown().await;
    assert!(second.site == first.site && second.revision != first.revision);
    hub.sql("UPDATE pages SET enabled = 0").await;
    let hidden = shown().await;
    assert!(hidden.site.is_none() && ![first.revision, second.revision].contains(&hidden.revision));
}

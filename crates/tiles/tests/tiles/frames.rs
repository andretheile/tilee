//! Who gets which document of a tile, in which look, and for how long.

use std::sync::{Arc, Mutex};

use futures_util::future::{BoxFuture, ready};
use serde_json::{Value, json};
use tilee_boards::{Address, Elsewhere, Far, FarPage, View};
use tilee_kit::{Answer, Deleted};
use tilee_rules::addresses::{Person, Tile};
use tilee_storage::Visitor;

use crate::hub::{Hub, tile};

const PLAIN: &str = "{}";
/// Dark, with free values and the person's own picture.
const OWN: &str = r##"{ "style": "day", "mode": "dark", "accent": "#a1b2c3", "radius": 3, "tileOpacity": 0.7, "background": { "kind": "image" } }"##;
const LINK: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

fn own(owner: &str, name: &str, view: View) -> Address {
    Address::Own { tile: tile(owner, name), view }
}

fn on_page(name: &str) -> Address {
    Address::OnPage { tile: tile("anna", name), visitor: Visitor::Anonymous }
}

/// Anna's board, where `todo` is another one in the draft than what is published. `todo` is on her page, `plan` is shared
/// with Ben and has a link.
async fn hub() -> Hub {
    let hub = Hub::with_people().await;
    hub.has("anna", View::Draft, OWN, &[("todo", "<p>draft</p>"), ("new", "<p>new</p>")]);
    hub.has("anna", View::Published, OWN, &[("todo", "<p>published</p>"), ("plan", "<p>plan</p>")]);
    hub.has("ben", View::Draft, r##"{ "mode": "light", "accent": "#d4e5f6" }"##, &[]);
    hub.sql(
        "INSERT INTO pages (user_id, enabled, about, indexing, background, listed, updated_at) VALUES ('anna', 1, '', 0, 0, 0, '2026-01-01T00:00:00.000Z');
         INSERT INTO page_shares (owner_id, widget) VALUES ('anna', 'todo');
         INSERT INTO person_shares (owner_id, widget, person_id, access, shared_at) VALUES ('anna', 'plan', 'ben', 'view', '2026-01-01T00:00:00.000Z');",
    )
    .await;
    hub.sql(&format!("INSERT INTO public_links (owner_id, widget, token, hash, created_at) VALUES ('anna', 'plan', 'secret', '{LINK}', '2026-01-01T00:00:00.000Z')")).await;
    hub
}

#[tokio::test]
async fn a_person_sees_each_view_of_their_own_board() {
    let hub = hub().await;
    let draft = hub.gets(&hub.frame(own("anna", "todo", View::Draft)), &[]).await;
    assert_eq!((draft.status, draft.text().ends_with("<p>draft</p>")), (200, true));
    let settings = draft.settings();
    assert_eq!((&settings["name"], &settings["shellOrigin"], &settings["theme"]["mode"]), (&json!("todo"), &json!("https://tilee.example"), &json!("dark")));
    assert_eq!((draft.header("content-type"), draft.header("cache-control")), ("text/html; charset=utf-8", "private, no-cache"));
    assert_eq!((draft.header("cross-origin-resource-policy"), draft.header("referrer-policy"), draft.header("x-content-type-options")), ("same-site", "no-referrer", "nosniff"));
    let policy = draft.header("content-security-policy");
    assert!(policy.contains("frame-ancestors https://tilee.example") && policy.contains("sandbox allow-scripts"), "{policy}");

    let published = hub.gets(&hub.frame(own("anna", "todo", View::Published)), &[]).await;
    assert!(published.text().ends_with("<p>published</p>"));
    // Each view has its own tiles, and what is no tile is not there.
    assert_eq!(hub.gets(&hub.frame(own("anna", "new", View::Published)), &[]).await.refused(), 404);
    assert_eq!(hub.gets(&hub.frame(own("ben", "todo", View::Draft)), &[]).await.refused(), 404);

    // A browser that has it is told so, until the tile is another one.
    let has = async |etag: &str| hub.gets(&hub.frame(own("anna", "todo", View::Draft)), &[("if-none-match", etag)]).await;
    let held = has(draft.header("etag")).await;
    assert_eq!((held.status, held.body.len(), held.header("content-security-policy")), (304, 0, policy));
    assert_eq!(has(published.header("etag")).await.status, 200);
    assert_eq!(hub.gets(&hub.frame(own("anna", "todo", View::Draft)), &[("accept-encoding", "br")]).await.header("vary"), "Accept-Encoding");
}

#[tokio::test]
async fn a_frame_has_the_language_of_its_page_and_not_its_region() {
    let hub = Hub::with_people().await;
    let strings = r#"<script type="application/json" data-board-strings>{ "en": { "hello": "Hello" }, "de": { "hello": "Hallo" } }</script>"#;
    hub.has("anna", View::Draft, PLAIN, &[("todo", &format!("<h1>{{{{t.hello}}}}</h1>{strings}"))]);
    let frame = hub.frame(own("anna", "todo", View::Draft));
    let shows = async |locale: &str| hub.gets(&format!("{frame}&locale={locale}"), &[]).await;
    let german = shows("de-AT").await;
    assert_eq!((german.text().ends_with("<h1>Hallo</h1>"), &german.settings()["lang"]), (true, &json!("de")));
    assert_eq!(german.header("etag"), shows("de-CH").await.header("etag"));
    let french = shows("fr").await;
    assert_eq!((french.text().ends_with("<h1>Hello</h1>"), &french.settings()["lang"]), (true, &json!("en")));
    let unsaid = hub.gets(&frame, &[]).await;
    assert_eq!((unsaid.text().ends_with("<h1>Hello</h1>"), unsaid.settings().get("lang")), (true, None));
}

#[tokio::test]
async fn somebody_elses_tile_looks_like_the_board_it_is_on_until_the_share_ends() {
    let hub = hub().await;
    let shared = |viewer: &str| hub.frame(Address::Shared { tile: tile("anna", "plan"), viewer: viewer.into() });
    let shown = hub.gets(&shared("ben"), &[]).await;
    // What is published, in the light or dark of the one who looks, and with nothing of theirs that others do not have.
    assert!(shown.text().ends_with("<p>plan</p>"));
    let theme = &shown.settings()["theme"];
    assert_eq!((&theme["mode"], &theme["dark"]["accent"], &theme["dark"]["radius"]), (&json!("light"), &json!("#26303d"), &json!(16.0)));
    // The address alone is no right.
    assert_eq!(hub.gets(&shared("someone"), &[]).await.refused(), 404);
    hub.sql("DELETE FROM person_shares").await;
    assert_eq!(hub.gets(&shared("ben"), &[]).await.refused(), 404);
}

/// Dora on another server, who shares `todo` with Ben: this page, in this version.
struct Dora(Arc<Mutex<Option<(&'static str, &'static str)>>>);

impl Elsewhere for Dora {
    fn tile<'a>(&'a self, _: &'a Arc<str>, _: &'a Tile) -> BoxFuture<'a, Answer<Option<Far>>> {
        unreachable!("a frame shows the page")
    }

    fn page<'a>(&'a self, viewer: &'a Arc<str>, tile: &'a Tile) -> BoxFuture<'a, Answer<Option<FarPage>>> {
        let page = self.0.lock().unwrap().filter(|_| **viewer == *"ben" && tile.to_string() == "@dora@far.example/todo");
        Box::pin(ready(Ok(page.map(|(html, version)| FarPage { html: html.into(), version: version.into() }))))
    }
}

#[tokio::test]
async fn a_tile_on_another_server_is_shown_as_the_page_that_came_from_there() {
    let hub = hub().await;
    let page = Arc::new(Mutex::new(Some(("<p>first</p>", "1"))));
    let from_dora = |viewer: &str| {
        let owner = Person { handle: "dora".try_into().unwrap(), server: Some("far.example".try_into().unwrap()) };
        hub.frame(Address::Elsewhere { tile: Tile { owner, name: "todo".try_into().unwrap() }, viewer: viewer.into() })
    };
    assert_eq!(hub.gets(&from_dora("ben"), &[]).await.refused(), 404, "nobody brings any");
    hub.boards.brings(Dora(Arc::clone(&page)));
    let first = hub.gets(&from_dora("ben"), &[]).await;
    assert!(first.text().ends_with("<p>first</p>"));
    // As with everybody else's tile, it learns light or dark and nothing that is the viewer's own.
    let theme = &first.settings()["theme"];
    assert_eq!((&theme["mode"], &theme["dark"]["accent"]), (&json!("light"), &json!("#26303d")));
    assert_eq!(hub.gets(&from_dora("ben"), &[("if-none-match", first.header("etag"))]).await.status, 304);
    *page.lock().unwrap() = Some(("<p>second</p>", "2"));
    assert!(hub.gets(&from_dora("ben"), &[("if-none-match", first.header("etag"))]).await.text().ends_with("<p>second</p>"));
    assert_eq!(hub.gets(&from_dora("anna"), &[]).await.refused(), 404);
    *page.lock().unwrap() = None;
    assert_eq!(hub.gets(&from_dora("ben"), &[]).await.refused(), 404);
}

#[tokio::test]
async fn a_persons_own_css_is_in_their_own_tiles_and_in_nobody_elses() {
    let hub = hub().await;
    let css = ".t-button { rotate: 2deg }";
    let theme = json!({ "style": "day", "css": { "page": ".board-bar { rotate: 3deg }", "tiles": css } }).to_string();
    for view in [View::Draft, View::Published] {
        hub.has("anna", view, &theme, &[("todo", "<p>todo</p>"), ("plan", "<p>plan</p>")]);
    }
    hub.has("ben", View::Draft, &theme, &[]);
    let shows = async |address: Address| hub.gets(&hub.frame(address), &[]).await.text();
    let anna = shows(own("anna", "todo", View::Draft)).await;
    assert!(anna.contains(css) && !anna.contains("rotate: 3deg"), "{anna}");
    let to_ben = Address::Shared { tile: tile("anna", "plan"), viewer: "ben".into() };
    for address in [to_ben, on_page("todo"), Address::Linked { link: LINK.into() }] {
        let shown = shows(address).await;
        assert!(shown.contains("<p>") && !shown.contains("rotate: 2deg") && !shown.contains("rotate: 3deg"), "{shown}");
    }
}

#[tokio::test]
async fn a_visitor_sees_what_a_page_shows_as_long_as_it_is_on() {
    let hub = hub().await;
    let theme = |got: crate::hub::Got| got.settings()["theme"].clone();
    let shown = hub.gets(&hub.frame(on_page("todo")), &[]).await;
    assert!(shown.text().ends_with("<p>published</p>"));
    // The owner's look, but for a picture that the page does not show.
    let (shown, owners): (Value, Value) = (theme(shown), theme(hub.gets(&hub.frame(own("anna", "todo", View::Published)), &[]).await));
    assert_eq!((&shown["dark"]["radius"], shown == owners), (&owners["dark"]["radius"], false));
    hub.sql("UPDATE pages SET background = 1").await;
    assert_ne!(theme(hub.gets(&hub.frame(on_page("todo")), &[]).await), owners, "there is no picture yet");
    let picture = include_bytes!("../images/small.png");
    assert_eq!(hub.asks("anna", "PUT", "/api/assets/background", &picture[..]).await.0, 200);
    assert_eq!(theme(hub.gets(&hub.frame(on_page("todo")), &[]).await), owners);

    assert_eq!(hub.gets(&hub.frame(on_page("plan")), &[]).await.refused(), 404, "it is not on the page");
    hub.sql("UPDATE pages SET enabled = 0").await;
    assert_eq!(hub.gets(&hub.frame(on_page("todo")), &[]).await.refused(), 404);
}

#[tokio::test]
async fn a_link_shows_its_tile_until_it_is_taken_back() {
    let hub = hub().await;
    let linked = hub.frame(Address::Linked { link: LINK.into() });
    let shown = hub.gets(&linked, &[]).await;
    assert!(shown.text().ends_with("<p>plan</p>"));
    assert_eq!(shown.settings()["theme"]["mode"], json!("dark"));
    hub.sql("DELETE FROM public_links").await;
    assert_eq!(hub.gets(&linked, &[]).await.refused(), 404);
}

#[tokio::test]
async fn nothing_of_a_suspended_or_deleted_account_is_shown() {
    let hub = hub().await;
    let shared = Address::Shared { tile: tile("anna", "plan"), viewer: "ben".into() };
    let all = [own("anna", "todo", View::Draft), shared, on_page("todo"), Address::Linked { link: LINK.into() }].map(|address| hub.frame(address));
    for (frame, page) in all.iter().zip(["draft", "plan", "published", "plan"]) {
        assert!(hub.gets(frame, &[]).await.text().ends_with(&format!("<p>{page}</p>")));
    }
    hub.sql("UPDATE users SET suspended_at = '2026-01-02T00:00:00.000Z' WHERE id = 'anna'").await;
    for frame in &all {
        assert_eq!(hub.gets(frame, &[]).await.refused(), 404, "{frame}");
    }
    hub.sql("DELETE FROM users WHERE id = 'anna'").await;
    hub.kit.tell(&Deleted { account: "anna".into() });
    for frame in &all {
        assert_eq!(hub.gets(frame, &[]).await.refused(), 404, "{frame}");
    }
}

#[tokio::test]
async fn an_address_is_whole_and_made_here() {
    let hub = hub().await;
    let frame = hub.frame(own("anna", "todo", View::Draft));
    for wrong in ["/w/anna/todo/", "/w/anna/todo/?v=draft&t=other", "/s/other/", "/v/other/", "/p/a.b.c/"] {
        let got = hub.gets(wrong, &[]).await;
        assert_eq!((got.refused(), got.text().contains("not valid or has expired")), (403, true), "{wrong}");
    }
    for nothing in ["/", "/board.json", "/w/anna/", "/w/anna/todo/widget.json", "/api/board", "/api/health"] {
        assert_eq!(hub.gets(nothing, &[]).await.refused(), 404, "{nothing}");
    }
    let (path, query) = frame.split_once('?').unwrap();
    let without_slash = hub.gets(&format!("{}?{query}", path.trim_end_matches('/')), &[]).await;
    assert_eq!((without_slash.status, without_slash.header("location")), (308, frame.as_str()));
}

#[tokio::test]
async fn a_tile_is_no_page_of_its_own() {
    let hub = hub().await;
    let frame = hub.frame(own("anna", "todo", View::Draft));
    let alone = hub.gets(&frame, &[("sec-fetch-dest", "document")]).await;
    assert_eq!((alone.refused(), alone.text().as_str()), (403, "A widget is shown on its board or page, not on its own."));
    assert_eq!(hub.gets(&frame, &[("sec-fetch-dest", "iframe")]).await.status, 200);
}

#[tokio::test]
async fn one_who_asks_too_often_waits_and_nobody_else_does() {
    let hub = hub().await;
    let (mine, page) = (hub.frame(own("anna", "todo", View::Draft)), hub.frame(on_page("todo")));
    let [ben, other] = [[192, 0, 2, 1], [192, 0, 2, 2]].map(std::net::Ipv4Addr::from);
    // What a stranger makes up counts as well.
    for number in 0..120 {
        assert_eq!(hub.gets_as(ben, if number % 2 == 0 { &page } else { "/v/none/" }, &[]).await.status, if number % 2 == 0 { 200 } else { 403 });
    }
    let refused = hub.gets_as(ben, &page, &[]).await;
    assert_eq!((refused.refused(), refused.header("retry-after")), (429, "60"));
    assert_eq!((hub.gets_as(other, &page, &[]).await.status, hub.gets_as(ben, &mine, &[]).await.status), (200, 200));
    for _ in 1..1200 {
        assert_eq!(hub.gets(&mine, &[]).await.status, 200);
    }
    let refused = hub.gets(&mine, &[]).await;
    assert!(refused.refused() == 429 && refused.text().starts_with("This board asked for its tiles too often"));
    hub.clock.move_by(60_001);
    assert_eq!((hub.gets(&mine, &[]).await.status, hub.gets_as(ben, &page, &[]).await.status), (200, 200));
}

#[tokio::test]
async fn a_local_hub_has_its_folder_and_no_secret_in_an_address() {
    let folder = tempfile::tempdir().unwrap();
    let tile = folder.path().join("widgets/todo");
    std::fs::create_dir_all(&tile).unwrap();
    std::fs::write(tile.join("widget.json"), r#"{ "version": 1, "title": "T" }"#).unwrap();
    std::fs::write(tile.join("index.html"), "<p>mine</p>").unwrap();
    let hub = Hub::new(&[("MODE", "local"), ("WORKSPACE_DIR", folder.path().to_str().unwrap())]);
    let got = hub.gets("/w/local/todo/", &[]).await;
    assert_eq!((got.status, got.text().ends_with("<p>mine</p>")), (200, true));
    for nothing in ["/w/someone/todo/", "/w/local/ghost/", "/w/local/..%2F..%2Fboard.json/", "/w/local/%2E%2E/", "/w/..%2Flocal/todo/"] {
        assert_eq!(hub.gets(nothing, &[]).await.refused(), 404, "{nothing}");
    }
    // What is being edited is shown as it is at the moment, also before its description is right.
    std::fs::write(tile.join("index.html"), "<p>edited</p>").unwrap();
    std::fs::write(tile.join("widget.json"), "{").unwrap();
    assert!(hub.gets("/w/local/todo/", &[]).await.text().ends_with("<p>edited</p>"));
    assert_eq!(hub.asks("", "GET", "/api/assets", "").await.0, 404);
}

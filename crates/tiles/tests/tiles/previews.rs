//! What somebody sees of a tile before they have it.

use serde_json::{Value, json};
use tilee_boards::View;
use tilee_kit::secrets;

use crate::hub::{Hub, TILES};

/// A browser holds it for a day without asking, and so may anybody on the way.
const FOR_ALL: &str = "public, max-age=86400, immutable";

/// Anna's workspace brings a tile for others, with this page. Where she sees it before she offers it.
async fn brings(hub: &Hub, page: &str) -> String {
    let manifest = json!({ "version": 1, "title": "Runs", "description": "Counts the runs", "size": { "w": 4, "h": 3 } });
    let files = json!([{ "path": "index.html", "content": page }, { "path": "widget.json", "content": manifest.to_string() }, { "path": "example.json", "content": "{}" }]);
    let copy = json!({ "commit": "abc1234", "hash": secrets::hash(&files.to_string()), "files": files });
    assert_eq!(hub.asks("bw_anna", "PUT", "/api/workspace/offers/runs", copy.to_string()).await.0, 200);
    let (status, shown) = hub.asks("anna", "GET", "/api/library/prepared/runs?lang=de", "").await;
    assert_eq!(status, 200, "{shown}");
    shown["preview"].as_str().unwrap().strip_prefix(TILES).unwrap().to_owned()
}

#[tokio::test]
async fn a_preview_looks_like_the_board_of_whoever_looks_while_it_is_there_and_they_are_signed_in() {
    let hub = Hub::with_people().await;
    hub.has("anna", View::Draft, r#"{ "mode": "dark" }"#, &[]);
    let first = brings(&hub, "<p>first</p>").await;
    let shown = hub.gets(&first, &[]).await;
    let settings = shown.settings();
    assert_eq!((&settings["name"], &settings["theme"]["mode"], &settings["lang"]), (&json!("runs"), &json!("dark"), &json!("de")));
    assert!(shown.text().ends_with("<p>first</p>"));
    assert_eq!(shown.header("cache-control"), "no-store");
    assert!(shown.header("content-security-policy").contains("sandbox allow-scripts"));
    assert_eq!(hub.gets(&format!("{first}?locale=en-GB"), &[]).await.settings()["lang"], "en", "as the page around it");
    let without_slash = hub.gets(first.strip_suffix('/').unwrap(), &[]).await;
    assert_eq!((without_slash.status, without_slash.header("location")), (308, first.as_str()));

    let second = brings(&hub, "<p>second</p>").await;
    assert_eq!((hub.gets(&first, &[]).await.refused(), hub.gets(&second, &[]).await.status), (404, 200));
    assert_eq!(hub.gets(&second.replace("/l/", "/s/"), &[]).await.refused(), 403);
    assert_eq!(hub.gets("/l/made-up/", &[]).await.refused(), 403);
    hub.sql("DELETE FROM sessions WHERE user_id = 'anna'").await;
    assert_eq!(hub.gets(&second, &[]).await.refused(), 403);
}

#[tokio::test]
async fn a_preview_says_when_scripts_are_not_fetched_for_it() {
    let hub = Hub::with_people().await;
    let today = &hub.kit.clock.now().to_string()[..10];
    hub.sql(&format!("INSERT INTO tile_library_days (user_id, day, shown_fetches, shown_bytes) VALUES ('anna', '{today}', 1000000, 0)")).await;
    let address = brings(&hub, r#"<body><script src="https://cdn.jsdelivr.net/npm/one@1.0.0/one.js"></script></body>"#).await;
    for (locale, says) in [("", "gerade nicht geholt"), ("?locale=en", "not fetched for previews at the moment")] {
        let text = hub.gets(&format!("{address}{locale}"), &[]).await.text();
        assert!(text.contains(says) && text.ends_with("</div></body>"), "{text}");
    }
    assert_eq!(hub.log(), ["warn  library.bound bound=Today whose=Shown account=@anna"]);
    let address = brings(&hub, "<body></body>").await;
    assert!(!hub.gets(&address, &[]).await.text().contains("data-tilee-preview-notice"));
}

#[tokio::test]
async fn an_account_that_asks_too_often_for_previews_waits() {
    let hub = Hub::with_people().await;
    let address = brings(&hub, "<p>runs</p>").await;
    for _ in 0..1200 {
        assert_eq!(hub.gets(&address, &[]).await.status, 200);
    }
    let refused = hub.gets(&address, &[]).await;
    assert_eq!((refused.refused(), refused.header("retry-after")), (429, "60"));
}

/// Where a visitor sees the starter that shows the weather.
async fn weather(hub: &Hub) -> String {
    let (_, list) = hub.asks("", "GET", "/api/visitors/gallery", "").await;
    let of = |entry: &&Value| entry["id"] == "st_weather";
    list["entries"].as_array().unwrap().iter().find(of).unwrap()["preview"].as_str().unwrap().strip_prefix(TILES).unwrap().to_owned()
}

#[tokio::test]
async fn visitors_all_see_the_same_and_anybody_may_keep_it() {
    let hub = Hub::with(&[("REGISTRATION", "open")]).await;
    let weather = weather(&hub).await;
    let shown = hub.gets(&weather, &[]).await;
    let settings = shown.settings();
    assert_eq!((&settings["name"], &settings["theme"]["mode"], &settings["lang"]), (&json!("weather"), &json!("light"), &Value::Null));
    assert_eq!(shown.header("cache-control"), FOR_ALL);
    assert!(shown.header("content-security-policy").contains("sandbox allow-scripts"));
    let german = hub.gets(&format!("{weather}?locale=de-CH"), &[]).await;
    assert_eq!(german.settings()["lang"], "de");
    assert_ne!(german.header("etag"), shown.header("etag"));
    let held = hub.gets(&weather, &[("if-none-match", shown.header("etag"))]).await;
    assert_eq!((held.status, held.header("cache-control"), held.body.len()), (304, FOR_ALL, 0));

    // Each tile has one address, and a refusal is kept by nobody.
    let next = weather.replace("/weather/", "/weather/1");
    for nothing in [format!("{weather}?u=anna"), format!("{weather}?locale=de&v=2"), weather.trim_end_matches('/').into(), weather.replace("weather", "%77eather"), next] {
        assert_eq!(hub.gets(&nothing, &[]).await.refused(), 404, "{nothing}");
    }
}

#[tokio::test]
async fn one_who_asks_too_often_for_what_visitors_see_waits() {
    let hub = Hub::with(&[("REGISTRATION", "open")]).await;
    for _ in 0..120 {
        assert_eq!(hub.gets("/gallery/s/none/1/", &[]).await.refused(), 404);
    }
    assert_eq!(hub.gets("/gallery/s/none/1/", &[]).await.refused(), 429);
}

#[tokio::test]
async fn a_server_with_invitations_shows_visitors_no_tiles() {
    let hub = Hub::with(&[("REGISTRATION", "open")]).await;
    let address = weather(&hub).await;
    assert_eq!(Hub::with_people().await.gets(&address, &[]).await.refused(), 404);
}

//! What somebody without an account sees of the gallery.

use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode, header};
use serde_json::{Value, json};
use tower_service::Service as _;

use crate::hub::{Copy, Hub, TILES};

const LIST: &str = "/api/visitors/gallery";

fn entry<'a>(list: &'a Value, id: &str) -> &'a Value {
    list["entries"].as_array().unwrap().iter().find(|entry| entry["id"] == id).unwrap()
}

/// What stands in the address of a preview after `/gallery/`.
fn named(entry: &Value) -> &str {
    entry["preview"].as_str().unwrap().strip_prefix(&format!("{TILES}/gallery/")).unwrap().strip_suffix('/').unwrap()
}

#[tokio::test]
async fn a_visitor_sees_what_came_with_the_product_and_nothing_of_the_people_here() {
    let hub = Hub::for_visitors().await;
    let offered = hub.offers("anna", "runs", &Copy::of("Runs")).await;
    hub.sql("INSERT INTO library_starters (name, taken) VALUES ('weather', 7)").await;
    let (status, list) = hub.asks("", "GET", LIST, Value::Null).await;
    let ids: Vec<_> = list["entries"].as_array().unwrap().iter().map(|entry| entry["id"].as_str().unwrap()).collect();
    assert_eq!((status, ids.iter().all(|id| id.starts_with("st_") || id.starts_with("gi_product_"))), (200, true), "{ids:?}");
    for word in ["taken", "mine", "onBoard", "proposal", "offeredAt", "size", "anna", "Anna", &offered] {
        assert!(!list.to_string().contains(&format!("\"{word}\"")), "{word}");
    }
    let weather = entry(&list, "st_weather");
    let version = weather["version"].as_u64().unwrap();
    assert_eq!((&weather["starter"], &weather["by"], &weather["preview"]), (&json!(true), &json!({ "name": "Tilee" }), &json!(format!("{TILES}/gallery/s/weather/{version}/"))));
    assert_ne!(weather["example"], Value::Null);
    let german = hub.gets("", &format!("{LIST}?lang=de")).await;
    assert_ne!(entry(&german, "st_weather")["title"], weather["title"]);
    assert_eq!(entry(&german, "st_weather")["preview"], weather["preview"]);
    let packing = entry(&list, "gi_product_packing-list");
    assert_eq!((&packing["gallery"], &packing["starter"]), (&json!({ "id": "product", "host": null }), &json!(false)));
    // One that is made for most of a board's width says so, for where it stands open.
    for (id, wide) in [("st_weather", None), ("gi_product_packing-list", None), ("gi_product_wochen-whiteboard", Some(&json!(true)))] {
        assert_eq!((entry(&list, id).get("wide"), hub.gets("ben", &format!("/api/library/{id}")).await.get("wide")), (wide, wide), "{id}");
    }
    let (tile, page) = hub.gallery.visited(named(packing)).await.unwrap().unwrap();
    assert_eq!((&*tile, page), ("packing-list", hub.gets("ben", "/api/library/gi_product_packing-list").await["files"][0]["content"].as_str().unwrap().to_owned()));

    // Only what is there, in this version, at the one address that names it.
    let next = version + 1;
    for named in [
        format!("e/{offered}/1"),
        format!("s/{offered}/1"),
        format!("g/{offered}/1"),
        "s/runs/1".into(),
        "g/gi_product_none/1".into(),
        "g/st_weather/1".into(),
        format!("s/weather/{next}"),
        format!("s/weather/0{version}"),
        format!("s/weather/+{version}"),
        format!("s/weather/{version}/en"),
        format!("s/st_weather/{version}"),
        "s/weather".into(),
        String::new(),
    ] {
        assert_eq!(hub.gallery.visited(&named).await.unwrap(), None, "{named}");
    }
    assert!(hub.gallery.visited(named(weather)).await.unwrap().is_some());
    hub.sql("UPDATE library_starters SET hidden_at = '2026-12-24T00:00:00.000Z' WHERE name = 'weather'").await;
    assert_eq!(hub.gallery.visited(named(weather)).await.unwrap(), None);
}

#[tokio::test]
async fn the_list_is_the_same_for_everybody_and_anybody_may_keep_it() {
    let hub = Hub::for_visitors().await;
    let request = |method: &str, name: header::HeaderName, value: &str| {
        let request = Request::builder().method(method).uri(LIST).header(header::HOST, "tilee.example").header(name, value).body(Body::empty()).unwrap();
        async { hub.router.clone().call(request).await.unwrap() }
    };
    let with_cookie = request("GET", header::COOKIE, "__Host-board_session=ben").await;
    let headers = with_cookie.headers().clone();
    assert_eq!((&headers[header::CACHE_CONTROL], headers.contains_key(header::SET_COOKIE)), (&"public, max-age=60".parse().unwrap(), false));
    let body = to_bytes(with_cookie.into_body(), usize::MAX).await.unwrap();
    let without = request("GET", header::ACCEPT, "*/*").await;
    assert_eq!(to_bytes(without.into_body(), usize::MAX).await.unwrap(), body);
    let held = request("GET", header::IF_NONE_MATCH, headers[header::ETAG].to_str().unwrap()).await;
    assert_eq!((held.status(), held.headers().get(header::ETAG)), (StatusCode::NOT_MODIFIED, headers.get(header::ETAG)));
    assert_eq!(request("HEAD", header::ACCEPT, "*/*").await.status(), 200);
    let refused = request("POST", header::ACCEPT, "*/*").await;
    assert_eq!((refused.status(), &refused.headers()[header::ALLOW]), (StatusCode::METHOD_NOT_ALLOWED, &"GET, HEAD".parse().unwrap()));
}

#[tokio::test]
async fn a_server_with_invitations_shows_visitors_nothing() {
    let hub = Hub::new().await;
    for method in ["GET", "POST"] {
        assert_eq!(hub.refuses("", method, LIST, Value::Null).await, "404 not_found", "{method}");
    }
    let version = &hub.gets("ben", "/api/library/st_weather").await["version"];
    assert_eq!(hub.gallery.visited(&format!("s/weather/{version}")).await.unwrap(), None);
}

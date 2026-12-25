//! The picture behind a person's board.

use serde_json::{Value, json};

use crate::hub::Hub;

const PNG: &[u8] = include_bytes!("../images/small.png");
const JPG: &[u8] = include_bytes!("../images/small.jpg");
const WEBP: &[u8] = include_bytes!("../images/small.webp");
const PATH: &str = "/api/assets/background";

async fn address(hub: &Hub, who: &str) -> String {
    let (status, assets) = hub.asks(who, "GET", "/api/assets", "").await;
    assert_eq!(status, 200);
    assets["background"]["url"].as_str().unwrap_or_default().to_owned()
}

fn code((status, body): &(u16, Value)) -> (u16, &str) {
    (*status, body["error"]["code"].as_str().unwrap_or_default())
}

#[tokio::test]
async fn a_picture_is_what_its_bytes_are_and_goes_when_it_is_taken_away() {
    let hub = Hub::with_people().await;
    assert_eq!(hub.asks("anna", "GET", "/api/assets", "").await.1, json!({ "background": null }));
    let (status, given) = hub.asks("anna", "PUT", PATH, JPG).await;
    let updated_at = &given["updatedAt"];
    assert_eq!((status, &given, updated_at.is_string()), (200, &json!({ "updatedAt": updated_at }), true));
    let first = address(&hub, "anna").await;
    assert_eq!(hub.asks("anna", "GET", "/api/assets", "").await.1, json!({ "background": { "url": first, "updatedAt": updated_at, "bytes": JPG.len() } }));

    let shown = hub.gets(&first, &[]).await;
    assert_eq!((shown.status, shown.body.as_slice(), shown.header("content-type")), (200, JPG, "image/jpeg"));
    assert_eq!((shown.header("content-security-policy"), shown.header("x-content-type-options")), ("default-src 'none'; sandbox", "nosniff"));
    assert_eq!((shown.header("cache-control"), shown.header("cross-origin-resource-policy")), ("private, max-age=3600", "cross-origin"));
    // A picture is shown behind a board and is no page of its own.
    assert_eq!(hub.gets(&first, &[("sec-fetch-dest", "document")]).await.refused(), 403);

    // Nobody else's, and no other.
    for wrong in [first.replace("/a/anna/", "/a/ben/"), first.replace("/background?", "/index.html?"), first.replace("?v=", "?v=x"), first.split_once("&t=").unwrap().0.to_owned()]
    {
        assert_eq!(hub.gets(&wrong, &[]).await.refused(), 403, "{wrong}");
    }

    // Another picture has another address.
    assert_eq!(hub.asks("anna", "PUT", PATH, PNG).await.0, 200);
    let second = address(&hub, "anna").await;
    let backdrop = hub.area.backdrop("anna").await.unwrap().unwrap();
    assert!(backdrop.address == second && second.contains(&backdrop.version));
    assert_eq!((hub.gets(&first, &[]).await.refused(), hub.gets(&second, &[]).await.header("content-type")), (404, "image/png"));
    assert_eq!(hub.asks("anna", "DELETE", PATH, "").await, (200, json!({ "ok": true })));
    assert_eq!((address(&hub, "anna").await.as_str(), hub.gets(&second, &[]).await.refused()), ("", 404));
    assert_eq!((hub.asks("anna", "DELETE", PATH, "").await.0, hub.area.backdrop("anna").await.unwrap()), (200, None));
    assert_eq!(std::fs::read_dir(hub.data().join("users/anna/assets")).unwrap().count(), 0);
}

#[tokio::test]
async fn what_is_no_picture_of_the_three_kinds_is_not_kept() {
    let hub = Hub::with_people().await;
    let svg = r#"<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>"#;
    assert_eq!(code(&hub.asks("anna", "PUT", PATH, svg).await), (415, "unsupported_image"));
    let with_page = [PNG, b"<!doctype html><script>alert(1)</script>"].concat();
    assert_eq!(code(&hub.asks("anna", "PUT", PATH, with_page).await), (400, "invalid_image"));
    let large = [PNG, &vec![0; 5 * 1024 * 1024]].concat();
    assert_eq!(code(&hub.asks("anna", "PUT", PATH, large).await), (413, "image_too_large"));
    assert_eq!(hub.asks("anna", "PUT", PATH, "").await, (400, json!({ "error": { "code": "invalid_image", "message": "send the picture as the body" } })));
    assert_eq!(address(&hub, "anna").await, "");
}

#[tokio::test]
async fn it_is_the_persons_alone() {
    let hub = Hub::with_people().await;
    assert_eq!(hub.asks("ben", "PUT", PATH, WEBP).await.0, 200);
    assert_eq!((hub.asks("", "GET", "/api/assets", "").await.0, address(&hub, "anna").await.as_str()), (401, ""));
    let bens = address(&hub, "ben").await;
    assert_eq!(hub.gets(&bens, &[]).await.header("content-type"), "image/webp");
    hub.sql("UPDATE users SET suspended_at = '2026-01-02T00:00:00.000Z' WHERE id = 'ben'").await;
    assert_eq!(hub.gets(&bens, &[]).await.refused(), 404);
}

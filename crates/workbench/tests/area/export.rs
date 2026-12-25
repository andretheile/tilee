use std::time::Duration;

use axum::http::StatusCode;
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tokio::time::timeout;

use crate::world::{As, World};

const ANNA: As = As::Person("anna");
const PATH: &str = "/api/me/export";

/// An archive of what the hub has: what of it was left out, and how many bytes it has.
async fn whole(world: &World) -> (String, usize) {
    let response = world.sends(ANNA, "POST", PATH, br#"{"from":"hub"}"#.to_vec()).await;
    assert_eq!(response.status(), StatusCode::OK);
    let left = response.headers()["x-export-left"].to_str().unwrap().to_owned();
    (left, response.into_body().collect().await.unwrap().to_bytes().len())
}

#[tokio::test]
async fn whoever_leaves_while_their_workspace_is_asked_can_ask_again() {
    let (world, mut runner) = World::with_runner(&[("todo", json!({ "version": 1, "title": "Todo" }))]).await;
    let left = timeout(Duration::from_millis(100), world.asks(ANNA, "POST", PATH, json!({}))).await;
    assert!(left.is_err());
    let asked = runner.task().await;
    assert_eq!(asked["type"], "export");
    // Nobody waits for it now.
    let gives = world.asks(As::Workspace("anna"), "PUT", &format!("/api/workspace/export/{}", asked["id"].as_str().unwrap()), Value::Null).await;
    assert_eq!(gives.code(), (404, "unknown_export"));
    let (left, bytes) = whole(&world).await;
    assert_eq!(left, "0");
    assert!(bytes > 1000);
}

#[tokio::test]
async fn a_file_that_the_disk_damaged_is_named() {
    let (world, _runner) = World::with_runner(&[("todo", json!({ "version": 1, "title": "Todo" })), ("notes", json!({ "version": 1, "title": "Notes" }))]).await;
    world.loses("widgets/todo/widget.json");
    assert_eq!(whole(&world).await.0, "1");
}

#[tokio::test]
async fn one_whose_reader_stops_is_cut_with_the_hub() {
    let (world, _runner) = World::with_runner(&[("todo", json!({ "version": 1, "title": "Todo" }))]).await;
    let response = world.sends(ANNA, "POST", PATH, br#"{"from":"hub"}"#.to_vec()).await;
    let mut body = response.into_body();
    assert!(body.frame().await.unwrap().is_ok());
    world.kit.live.end_all(Duration::ZERO).await;
    world.kit.work.end().await;
    // One slice was with it already. Then it learns that this is not all.
    let mut rest = Vec::new();
    while let Some(frame) = body.frame().await {
        rest.push(frame.is_ok());
    }
    assert_eq!(rest.last(), Some(&false), "{rest:?}");
}

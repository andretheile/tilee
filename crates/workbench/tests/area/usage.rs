use serde_json::{Value, json};

use crate::world::{As, World};

#[tokio::test]
async fn a_person_sees_how_much_room_their_account_takes() {
    let world = World::new().await;
    world.has_tiles("anna", &[("todo", json!({ "title": "To do" }))]).await;
    let (anna, path) = (As::Person("anna"), "/api/me/storage");
    // Unless something is said of it, an account may keep 200 MB.
    assert_eq!(world.gets(anna, path).await.ok(), json!({ "used": 0, "limit": 200 * 1024 * 1024, "workspace": null }));
    world.asks(anna, "PUT", "/api/data/todo", json!({ "items": ["milk"] })).await.ok();
    let says = json!({ "files": 1000, "database": 0, "databasePresent": false, "limit": 9000, "over": false });
    world.asks(As::Workspace("anna"), "PUT", "/api/workspace/usage", says.clone()).await.ok();
    let said = world.gets(anna, path).await.ok();
    assert!(said["used"].as_i64().unwrap() >= 18, "{said}");
    let mut workspace = said["workspace"].clone();
    assert!(workspace.as_object_mut().unwrap().remove("reportedAt").is_some());
    assert_eq!(workspace, says);
    assert_eq!(world.gets(As::Person("ben"), path).await.ok()["workspace"], Value::Null);
    assert_eq!(world.gets(As::Workspace("anna"), path).await.status, 403);
}

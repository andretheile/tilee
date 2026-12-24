use std::time::Duration;

use serde_json::{Value, json};
use tokio::time::sleep;

use crate::world::{As, Hears, Said, World, ok};

const ANNA: As = As::Person("anna");

impl World {
    async fn with_service() -> (Self, Hears) {
        Self::with_runner(&[("bank", json!({ "title": "Bank", "connect": { "command": "./connect.mjs" } }))]).await
    }

    async fn connects(&self) -> Said {
        self.asks(ANNA, "POST", "/api/widgets/bank/connect", Value::Null).await
    }

    async fn connection(&self) -> Value {
        self.gets(ANNA, "/api/connects").await.ok()
    }
}

#[tokio::test]
async fn two_presses_at_the_same_moment_begin_one() {
    let (world, mut runner) = World::with_service().await;
    let (one, other) = tokio::join!(world.connects(), world.connects());
    let (begun, refused) = if one.status == 202 { (one, other) } else { (other, one) };
    assert_eq!(refused.code(), (409, "connect_in_progress"));
    let (task, begun) = (runner.task().await, begun.ok());
    assert_eq!((&task["type"], &task["connect"]), (&json!("connect-start"), &begun["connect"]));
}

#[tokio::test]
async fn a_runner_that_does_not_say_that_it_began_has_begun_when_it_goes_on() {
    let (world, _runner) = World::with_service().await;
    let begun = world.connects().await.ok()["connect"].as_str().unwrap().to_owned();
    let link = json!({ "step": "link", "url": "https://bank.example.org/" });
    let steps = |id: &str| format!("/api/workspace/connects/{id}/steps");
    assert_eq!(world.asks(As::Workspace("anna"), "POST", &steps(&begun), link).await.ok(), ok());
    // Longer than an answer is waited for here.
    sleep(Duration::from_millis(300)).await;
    assert_eq!(world.connection().await["connect"]["id"], json!(begun));
    world.asks(ANNA, "POST", &format!("/api/connects/{begun}/cancel"), Value::Null).await.ok();

    let never = world.connects().await.ok();
    sleep(Duration::from_millis(300)).await;
    let ended = world.connection().await["ended"].clone();
    assert_eq!((&ended["connect"], &ended["messageSaid"]["code"]), (&never["connect"], &json!("trigger.timeout")));
}

#[tokio::test]
async fn nothing_of_a_deleted_account_is_known() {
    let (world, _runner) = World::with_service().await;
    world.connects().await.ok();
    world.kit.tell(&tilee_kit::Deleting { account: "anna".into() });
    assert_eq!(world.connection().await, json!({ "connect": null }));
}

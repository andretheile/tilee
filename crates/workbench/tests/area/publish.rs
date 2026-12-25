use std::time::Duration;

use serde_json::{Value, json};
use tokio::time::timeout;

use crate::world::{As, Hears, World};

const ANNA: As = As::Person("anna");
const WORKSPACE: As = As::Workspace("anna");
const PATH: &str = "/api/publish/widgets/budget";

/// Anna's workspace is there, and a source may publish `budget`: its token.
async fn with_source() -> (World, Hears, String) {
    let (world, runner) = World::with_runner(&[]).await;
    let made = world.asks(ANNA, "POST", "/api/sources", json!({ "name": "budget-repo", "widgets": ["budget"] })).await.ok();
    (world, runner, made["token"].as_str().unwrap().to_owned())
}

fn tile() -> Value {
    json!({ "files": { "index.html": "<p>Budget</p>", "widget.json": json!({ "version": 1, "title": "Budget" }).to_string() }, "version": "v1" })
}

impl World {
    /// The workspace says that it took what it is told of here.
    async fn takes(&self, told: &Value) {
        let done = format!("/api/workspace/publish/{}/done", told["id"].as_str().unwrap());
        self.asks(WORKSPACE, "POST", &done, json!({ "ok": true, "commit": "c".repeat(40) })).await.ok();
    }

    async fn went(&self) -> Value {
        self.gets(ANNA, "/api/sources").await.ok()["sources"][0]["last"]["outcome"].clone()
    }
}

#[tokio::test]
async fn a_source_waits_for_a_workspace_so_long_and_it_goes_on() {
    let (world, mut runner, token) = with_source().await;
    let said = world.asks(As::Token(&token), "PUT", PATH, tile()).await;
    assert_eq!((said.status, said.body), (202, json!({ "widget": "budget", "status": "taking" })));
    assert_eq!(world.went().await, "waiting");
    // Nobody makes a tile of the name meanwhile, as nobody would know whose it is.
    assert!(world.workbench.is_arriving("anna", "budget"));
    world.takes(&runner.task().await).await;
    assert_eq!(world.went().await, "taken");
    assert!(!world.workbench.is_arriving("anna", "budget"));
}

#[tokio::test]
async fn what_the_workspace_was_told_of_is_kept_also_when_its_source_is_gone() {
    let (world, mut runner, token) = with_source().await;
    let given_up = timeout(Duration::from_millis(100), world.asks(As::Token(&token), "PUT", PATH, tile())).await;
    assert!(given_up.is_err());
    world.takes(&runner.task().await).await;
    assert_eq!(world.went().await, "taken");
}

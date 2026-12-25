use serde_json::{Value, json};

use crate::world::{As, World};

const ANNA: As = As::Person("anna");
const WORKSPACE: As = As::Workspace("anna");
const HOUR: i64 = 60 * 60 * 1000;

impl World {
    /// The keys of what is in the list behind Anna's bell.
    async fn listed(&self) -> Vec<String> {
        let list = self.gets(ANNA, "/api/notices").await.ok();
        list["notices"].as_array().unwrap().iter().map(|notice| notice["key"].as_str().unwrap().to_owned()).collect()
    }

    async fn puts_away(&self, key: &str) {
        self.asks(ANNA, "POST", "/api/notices/dismiss", json!({ "key": key })).await.ok();
    }
}

#[tokio::test]
async fn a_workspace_that_has_too_much_is_said_again_when_it_happens_again() {
    let (world, _runner) = World::with_runner(&[]).await;
    let has = async |files: u64| world.asks(WORKSPACE, "PUT", "/api/workspace/usage", json!({ "files": files, "database": 0, "limit": 10, "over": files > 10 })).await.ok();
    has(11).await;
    assert_eq!(world.listed().await, ["storage-over"]);
    world.puts_away("storage-over").await;
    has(12).await;
    assert!(world.listed().await.is_empty());
    has(1).await;
    has(11).await;
    assert_eq!(world.listed().await, ["storage-over"]);
}

#[tokio::test]
async fn a_script_that_goes_on_failing_is_one_problem_until_it_worked_again() {
    let tile = json!({ "title": "Weather", "refresh": { "command": "./refresh.mjs", "every": "12h", "secrets": ["KEY"] } });
    let (world, _runner) = World::with_runner(&[("weather", tile)]).await;
    let now = world.kit.clock.now();
    let at = |hours: i64| tilee_kit::Time(now.0 + hours * HOUR).to_string();
    let runs = async |status: Value| world.asks(WORKSPACE, "PUT", "/api/workspace/refresh-status", json!({ "widgets": { "weather": status } })).await.ok();
    let fails = async |hours: i64, times: u32, worked: i64| {
        runs(json!({ "ok": false, "lastRun": at(hours), "lastSuccess": at(worked), "failing": { "times": times, "since": at(0) }, "missingSecrets": ["KEY"] })).await;
        world.gets(ANNA, "/api/notices").await.ok()["notices"][0].clone()
    };
    // It was changed between when it worked last and when it began to fail.
    let commits = [0, -48].map(|hours| json!({ "sha": "abc1234", "message": "", "at": at(hours).replace('Z', "+00:00"), "author": "" }));
    world.asks(WORKSPACE, "PUT", "/api/workspace/history", json!({ "head": "abc1234", "commits": [], "widgets": { "weather": commits } })).await.ok();

    let first = fails(0, 1, -12).await;
    assert_eq!((&first["key"], &first["changed"], &first["failed"]), (&json!(format!("refresh:weather:since:{}", at(-12))), &Value::Null, &json!(true)));
    // One that runs twice a day is offered its repair when it failed twice.
    let second = fails(12, 2, -12).await;
    assert_eq!((&second["key"], &second["changed"]), (&first["key"], &json!(true)));
    world.puts_away(first["key"].as_str().unwrap()).await;
    assert_eq!(fails(24, 3, -12).await, Value::Null);
    assert_eq!(fails(48, 1, 36).await["key"], json!(format!("refresh:weather:since:{}", at(36))));
    runs(json!({ "ok": true, "lastRun": at(60), "lastSuccess": at(60), "missingSecrets": ["KEY"] })).await;
    assert_eq!(world.listed().await, ["refresh:weather:secrets:KEY"]);
}

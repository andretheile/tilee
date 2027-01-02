use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tokio::join;

use crate::world::{As, Hears, Said, World, ok};

const ANNA: As = As::Person("anna");
const WORKSPACE: As = As::Workspace("anna");
const LINE: &str = "/api/workspace/triggers";

/// A tile whose script receives what is sent to it.
fn health() -> Value {
    json!({ "title": "Health", "refresh": { "command": "./refresh.mjs", "every": "1d", "receives": "apple-health" } })
}

impl World {
    /// Makes the address of one of Anna's tiles.
    async fn address(&self, tile: &str) -> String {
        let made = self.asks(ANNA, "POST", &format!("/api/widgets/{tile}/push-address"), Value::Null).await.ok();
        made["url"].as_str().unwrap().split_once("/api/").map(|(_, path)| format!("/api/{path}")).unwrap()
    }

    /// Another system sends this, and hears so much of it.
    async fn pushes(&self, address: &str, body: Value) -> Said {
        let response = self.sends(As::Nobody, "POST", address, serde_json::to_vec(&body).unwrap()).await;
        let status = response.status().as_u16();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        Said { status, body: if body.is_empty() { Value::Null } else { serde_json::from_slice(&body).unwrap() } }
    }

    /// The next script that the runner is asked for, which ends so.
    async fn runs_as_asked(&self, runner: &mut Hears, says: Value) -> Value {
        let mut task = runner.task().await;
        let id = task.as_object_mut().unwrap().remove("id").unwrap();
        assert_eq!(self.asks(WORKSPACE, "POST", &format!("{LINE}/{}/result", id.as_str().unwrap()), says).await.ok(), ok());
        task
    }

    async fn contents(&self, tile: &str) -> Value {
        self.gets(ANNA, &format!("/api/data/{tile}")).await.ok()["data"].clone()
    }

    async fn last_used(&self, tile: &str) -> Value {
        self.gets(ANNA, "/api/push-addresses").await.ok()["widgets"][tile]["lastUsed"].clone()
    }
}

#[tokio::test]
async fn a_script_that_receives_gets_what_is_sent_and_the_tile_does_not() {
    let world = World::new().await;
    world.has_tiles("anna", &[("health", health())]).await;
    let mut runner = world.hears(WORKSPACE, LINE).await;
    let address = world.address("health").await;
    let sent = json!({ "data": { "metrics": [] } });
    let (answer, task) = join!(world.pushes(&address, sent.clone()), world.runs_as_asked(&mut runner, json!({ "ok": true })));
    assert_eq!((answer.status, answer.body), (204, Value::Null));
    assert_eq!(task, json!({ "type": "refresh", "widget": "health", "sent": sent.to_string() }));
    assert_eq!(world.contents("health").await, Value::Null);
    assert!(world.last_used("health").await.is_string());
}

#[tokio::test]
async fn whoever_sends_hears_that_a_script_did_not_take_it_and_not_why() {
    let world = World::new().await;
    world.has_tiles("anna", &[("health", health())]).await;
    let mut runner = world.hears(WORKSPACE, LINE).await;
    let address = world.address("health").await;
    let failed = json!({ "ok": false, "message": "private: 48 beats a minute" });
    let (answer, _) = join!(world.pushes(&address, json!({})), world.runs_as_asked(&mut runner, failed));
    assert_eq!(answer.code(), (502, "not_taken"));
    assert!(!answer.body.to_string().contains("private"), "{}", answer.body);
    // Nobody says how it went.
    let (answer, _) = join!(world.pushes(&address, json!({})), runner.task());
    assert_eq!(answer.code(), (504, "not_taken"));
    assert_eq!(world.last_used("health").await, Value::Null);
}

#[tokio::test]
async fn without_a_workspace_that_can_give_it_to_a_script_it_is_to_be_sent_again() {
    let world = World::new().await;
    world.has_tiles("anna", &[("health", health())]).await;
    let address = world.address("health").await;
    let away = world.pushes(&address, json!({})).await;
    assert_eq!(away.code(), (503, "not_taken"));
    let mut old = world.hears(As::Token("bw_anna"), LINE).await;
    assert_eq!(world.pushes(&address, json!({})).await.code(), (503, "not_taken"));
    assert_eq!(world.told(&mut old).await, Vec::<String>::new());
    assert_eq!(world.contents("health").await, Value::Null);
}

#[tokio::test]
async fn scripts_get_one_thing_after_the_other_and_only_so_many_wait() {
    let world = World::new().await;
    world.has_tiles("anna", &[("health", health())]).await;
    let mut runner = world.hears(WORKSPACE, LINE).await;
    let address = world.address("health").await;
    let push = async |n: u32| (n, world.pushes(&address, json!(n)).await);
    let takes = async {
        let mut sent = Vec::new();
        for _ in 0..4 {
            let task = runner.task().await;
            assert_eq!(world.told(&mut runner).await, Vec::<String>::new(), "while one is not over");
            world.asks(WORKSPACE, "POST", &format!("{LINE}/{}/result", task["id"].as_str().unwrap()), json!({ "ok": true })).await.ok();
            sent.push(task["sent"].as_str().unwrap().parse::<u32>().unwrap());
        }
        sent
    };
    let (one, two, three, four, five, mut sent) = join!(push(1), push(2), push(3), push(4), push(5), takes);
    let (taken, refused): (Vec<_>, Vec<_>) = [one, two, three, four, five].into_iter().partition(|(_, answer)| answer.status == 204);
    assert_eq!(refused.iter().map(|(_, answer)| answer.code()).collect::<Vec<_>>(), [(429, "too_many_pushes")]);
    sent.sort_unstable();
    assert_eq!(sent, taken.iter().map(|(n, _)| *n).collect::<Vec<_>>());
}

#[tokio::test]
async fn it_goes_to_no_script_once_the_address_ended() {
    let world = World::new().await;
    world.has_tiles("anna", &[("health", health())]).await;
    let mut runner = world.hears(WORKSPACE, LINE).await;
    let address = world.address("health").await;
    let ends = async {
        let id = runner.task().await["id"].clone();
        world.asks(ANNA, "DELETE", "/api/widgets/health/push-address", Value::Null).await.ok();
        world.asks(WORKSPACE, "POST", &format!("{LINE}/{}/result", id.as_str().unwrap()), json!({ "ok": true })).await.ok();
    };
    let (one, other, ()) = join!(world.pushes(&address, json!(1)), world.pushes(&address, json!(2)), ends);
    // Of the two the one that was under way, and not the one that waited.
    let mut statuses = [one.status, other.status];
    statuses.sort_unstable();
    assert_eq!(statuses, [204, 404]);
    assert_eq!(world.told(&mut runner).await, Vec::<String>::new());
}

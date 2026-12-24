use serde_json::{Value, json};

use crate::world::{As, Hears, Said, World, key};

const ANNA: As = As::Person("anna");
const WORKSPACE: As = As::Workspace("anna");
/// A run of Anna's builder.
const BUILDER: As = As::Token("br_run_1");
const REQUESTS: &str = "/api/workspace/jobs/requests";

fn sync() -> Value {
    json!({ "command": "./sync.mjs", "title": "Sync", "limit": "30m" })
}

fn runs(jobs: Value) -> Value {
    json!({ "title": "Runs", "jobs": jobs })
}

impl World {
    /// Anna's workspace runs jobs, and its runner is there. Her tile `runs` has the jobs `sync` and `all`.
    async fn with_jobs() -> (Self, Hears) {
        let world = Self::new().await;
        world.does("INSERT INTO separate_users (user_id, marked_at) VALUES ('anna', '2026-01-01T00:00:00.000Z')").await;
        world.asks(WORKSPACE, "PUT", "/api/workspace/secrets", json!({ "secrets": [], "publicKey": key("a"), "protected": true })).await.ok();
        world.has_tiles("anna", &[("runs", runs(json!({ "sync": sync(), "all": sync() })))]).await;
        let runner = world.hears(WORKSPACE, "/api/workspace/triggers").await;
        (world, runner)
    }

    async fn starts(&self, job: &str) -> Said {
        self.asks(ANNA, "POST", &format!("/api/widgets/runs/jobs/{job}/start"), Value::Null).await
    }

    async fn wants(&self, who: As<'_>, job: &str) -> Said {
        self.asks(who, "POST", REQUESTS, json!({ "widget": "runs", "job": job })).await
    }

    async fn jobs(&self) -> Value {
        self.gets(ANNA, "/api/jobs").await.ok()
    }
}

#[tokio::test]
async fn a_builder_asks_and_its_person_starts_what_it_asked_for() {
    let (world, mut runner) = World::with_jobs().await;
    // A check of the builder, and a run of the assistant, ask for nothing.
    for (who, code) in [(As::Token("br_check.builder"), "builder_only"), (As::Token("br_run_assistant"), "token_not_allowed"), (WORKSPACE, "builder_only")] {
        assert_eq!(world.wants(who, "sync").await.code(), (403, code));
    }
    let mut page = world.page("anna").await;
    let [sync, all] = [world.wants(BUILDER, "sync").await, world.wants(BUILDER, "all").await].map(|asked| asked.ok()["request"].as_str().unwrap().to_owned());
    assert_eq!(world.told(&mut page).await, ["jobs", "notices", "jobs", "notices"]);
    let again = world.wants(BUILDER, "sync").await;
    assert_eq!((again.status, again.ok()["request"].as_str()), (200, Some(sync.as_str())));
    let answers = async |request: &str, what: &str| world.asks(ANNA, "POST", &format!("/api/jobs/requests/{request}/{what}"), Value::Null).await;
    // Two presses at the same moment start one.
    let (one, other) = tokio::join!(answers(&sync, "start"), answers(&sync, "start"));
    let (started, refused) = if one.status == 202 { (one, other) } else { (other, one) };
    assert_eq!(refused.code(), (409, "answered"));
    assert_eq!(runner.task().await["id"], started.ok()["id"]);
    assert_eq!(answers(&all, "start").await.code(), (409, "job_running"));
    answers(&all, "decline").await.ok();
    let states: Vec<Value> = world.jobs().await["requests"].as_array().unwrap().iter().map(|request| request["state"].clone()).collect();
    assert_eq!(states, ["started", "declined"]);
}

#[tokio::test]
async fn a_request_ends_with_the_job_it_was_made_for() {
    let (world, _runner) = World::with_jobs().await;
    let request = world.wants(BUILDER, "sync").await.ok()["request"].as_str().unwrap().to_owned();
    let other = json!({ "command": "./other.mjs", "title": "Sync", "limit": "30m" });
    let state = async || world.jobs().await["requests"][0]["state"].clone();
    // What is published says nothing of what a runner starts.
    world.sends_board("anna", "published", &[("runs", runs(json!({ "sync": other })))]).await;
    world.kit.work.settled().await;
    assert_eq!(state().await, "waiting");
    let mut page = world.page("anna").await;
    world.sends_board("anna", "draft", &[("runs", runs(json!({ "sync": other })))]).await;
    world.kit.work.settled().await;
    let told = world.told(&mut page).await;
    assert_eq!((told.iter().filter(|what| *what == "jobs").count(), told.contains(&"notices".to_owned())), (2, true), "the jobs are others, and a request ended");
    world.sends_board("anna", "draft", &[("runs", runs(json!({ "sync": sync() })))]).await;
    world.kit.work.settled().await;
    assert_eq!(state().await, "changed");
    assert_eq!(world.asks(ANNA, "POST", &format!("/api/jobs/requests/{request}/start"), Value::Null).await.code(), (409, "job_changed"));
}

#[tokio::test]
async fn the_last_runs_of_each_job_are_kept() {
    let (world, _runner) = World::with_jobs().await;
    let mut ended = Vec::new();
    for job in ["all", "sync", "sync", "sync", "sync", "sync", "sync"] {
        let run = world.starts(job).await.ok()["id"].as_str().unwrap().to_owned();
        world.asks(WORKSPACE, "POST", &format!("/api/workspace/jobs/{run}/events"), json!({ "done": true, "ok": true })).await.ok();
        ended.push(run);
    }
    let mut kept = Vec::new();
    for run in &ended {
        kept.push(world.asks(ANNA, "POST", &format!("/api/jobs/{run}/put-away"), Value::Null).await.status);
    }
    assert_eq!(kept, [200, 404, 200, 200, 200, 200, 200]);
}

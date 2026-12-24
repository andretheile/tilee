//! The projects that come with tiles of others: what whoever puts such a tile on a board has of them.

use serde_json::{Value, json};
use tilee_kit::{By, Caller, Refusal, Time};
use tilee_workbench::projects::{Goes, Made, SetUp, Standing, TakenTile, standing};

use crate::world::{As, Hears, World, ok};

const ANNA: As = As::Person("anna");
const WORKSPACE: As = As::Workspace("anna");

/// The project of the tile, at this version of its main package.
fn project(version: &str) -> tilee_check::Project {
    named("sleep", version)
}

fn named(name: &str, version: &str) -> tilee_check::Project {
    let hash = "a".repeat(64);
    let lock = format!("garth=={version} --hash=sha256:{hash}\nrequests==2.32.3 --hash=sha256:{hash}\n");
    serde_json::from_value(json!({ "name": name, "package": "garth", "lock": lock, "hosts": ["api.example.org", "sso.example.org"], "purpose": "Reads your sleep" })).unwrap()
}

fn tile() -> TakenTile {
    TakenTile { entry: "entry-1".into(), version: 3, title: "Sleep".into(), gallery: None, may_change: false }
}

fn that_runs_it() -> TakenTile {
    TakenTile { may_change: true, ..tile() }
}

async fn asks(world: &World, project: tilee_check::Project, tile: TakenTile) -> Result<SetUp, Refusal> {
    let anna = Caller::new("anna", By::Session { person: "anna".into(), session: "anna".into() }, |_| Ok(true));
    world.workbench.projects().set_up(&anna, project, tile).await
}

/// The workspace is asked to set it up, and is told so.
async fn begins(world: &World, runner: &mut Hears, project: tilee_check::Project, tile: TakenTile) -> (Goes, Value) {
    let Ok(SetUp::Goes(goes)) = asks(world, project, tile).await else { panic!("nothing is set up") };
    let task = runner.task().await;
    assert_eq!(task["type"], "project-apply");
    (goes, task)
}

async fn ends(world: &World, task: &Value, how: Value) {
    let path = format!("/api/workspace/projects/requests/{}/done", task["id"].as_str().unwrap());
    assert_eq!(world.asks(WORKSPACE, "POST", &path, how).await.ok(), ok());
    world.kit.work.settled().await;
}

/// A project that the workspace has set up for a tile.
async fn made(world: &World, runner: &mut Hears, project: tilee_check::Project, tile: TakenTile) -> Made {
    let (goes, task) = begins(world, runner, project, tile).await;
    ends(world, &task, ok()).await;
    goes.ended().await.unwrap()
}

async fn shown(world: &World) -> Value {
    world.gets(ANNA, "/api/projects").await.ok()
}

/// The names and versions of the projects there are.
async fn there(world: &World) -> Value {
    shown(world).await["projects"].as_array().unwrap().iter().map(|project| json!([project["name"], project["version"]])).collect()
}

/// What comes of a wish, in a word: what it was refused for, if it was.
async fn comes(world: &World, project: tilee_check::Project, tile: TakenTile) -> String {
    match asks(world, project, tile).await {
        Ok(SetUp::There) => "there".to_owned(),
        Ok(SetUp::Goes(_)) => "goes".to_owned(),
        Err(refusal) => refusal.code().to_owned(),
    }
}

#[tokio::test]
async fn a_tile_that_comes_keeps_its_project() {
    let (world, mut runner) = World::with_runner(&[]).await;
    world.workbench.projects().offered_by(|_, entry| Ok((entry == "entry-1").then(|| "Ben".to_owned())));
    let (goes, task) = begins(&world, &mut runner, project("0.5.2"), tile()).await;
    let wished = project("0.5.2");
    assert_eq!(
        task,
        json!({
            "type": "project-apply", "id": task["id"], "kind": "add", "source": "packages", "name": "sleep", "hosts": ["api.example.org", "sso.example.org"],
            "purpose": "Reads your sleep", "package": "garth", "lock": wished.packages.lock(), "lockSha256": wished.packages.lock().sha256(), "fromLockSha256": null,
        })
    );
    let request = &shown(&world).await["requests"][0];
    assert_eq!((&request["status"], &request["take"]), (&json!("applying"), &json!({ "entry": "entry-1", "title": "Sleep", "by": "Ben" })));
    ends(&world, &task, ok()).await;
    goes.ended().await.unwrap().keep();
    world.kit.work.settled().await;
    let project = &shown(&world).await["projects"][0];
    assert_eq!((&project["name"], &project["version"], &project["offered"]), (&json!("sleep"), &json!("0.5.2"), &json!({ "by": "Ben" })));
}

#[tokio::test]
async fn a_tile_that_does_not_come_leaves_no_project() {
    let (world, mut runner) = World::with_runner(&[]).await;
    drop(made(&world, &mut runner, project("0.5.2"), tile()).await);
    world.kit.work.settled().await;
    let task = runner.task().await;
    assert_eq!((&task["type"], &task["name"]), (&json!("project-remove"), &json!("sleep")));
    assert_eq!(there(&world).await, json!([]));

    // Nobody waits for this one any more when it is there.
    let (goes, task) = begins(&world, &mut runner, project("0.5.2"), tile()).await;
    drop(goes);
    ends(&world, &task, ok()).await;
    assert_eq!(runner.task().await["type"], "project-remove");
    assert_eq!(there(&world).await, json!([]));

    // And this one stays: its person removed the project of the tile, and has another of its name.
    let of_a_tile = made(&world, &mut runner, project("0.5.2"), tile()).await;
    world.asks(ANNA, "DELETE", "/api/projects/sleep", Value::Null).await.ok();
    assert_eq!(runner.task().await["type"], "project-remove");
    world.kit.clock.set(Some(Time(world.kit.clock.now().0 + 1000)));
    made(&world, &mut runner, project("0.6.0"), tile()).await.keep();
    drop(of_a_tile);
    world.kit.work.settled().await;
    assert_eq!(there(&world).await, json!([["sleep", "0.6.0"]]));
}

#[tokio::test]
async fn whoever_waits_hears_why_there_is_no_project() {
    let (world, mut runner) = World::with_runner(&[]).await;
    let (goes, task) = begins(&world, &mut runner, project("0.5.2"), tile()).await;
    ends(&world, &task, json!({ "ok": false, "message": "no\u{202e}\nroom" })).await;
    assert_eq!(goes.ended().await.err().unwrap(), "no room");
    assert_eq!(there(&world).await, json!([]));
}

#[tokio::test]
async fn a_newer_tile_changes_the_project_that_it_runs() {
    let (world, mut runner) = World::with_runner(&[]).await;
    made(&world, &mut runner, project("0.5.2"), tile()).await.keep();
    assert_eq!(comes(&world, project("0.5.2"), tile()).await, "there");
    assert_eq!(comes(&world, project("0.6.0"), tile()).await, "project_in_the_way");
    let (goes, task) = begins(&world, &mut runner, project("0.6.0"), that_runs_it()).await;
    assert_eq!((&task["kind"], &task["fromLockSha256"]), (&json!("update"), &json!(project("0.5.2").packages.lock().sha256())));
    assert_eq!(shown(&world).await["requests"][0]["changes"], json!({ "added": [], "removed": [], "changed": [{ "name": "garth", "from": "0.5.2", "to": "0.6.0" }] }));
    // It is another version now for the tile that was there before as well, so it stays without the new one.
    drop(goes);
    ends(&world, &task, ok()).await;
    assert_eq!(there(&world).await, json!([["sleep", "0.6.0"]]));
}

#[tokio::test]
async fn a_tile_takes_the_place_of_nothing() {
    let (world, mut runner) = World::with_runner(&[]).await;
    let repository = json!({
        "kind": "add", "name": "sleep", "url": "https://githost.example.org/alice/sleep.git", "commit": "1".repeat(40), "hosts": [], "purpose": "Sleep",
        "how": "commit",
    });
    let request = world.asks(WORKSPACE, "POST", "/api/workspace/projects/requests", repository).await.ok();
    assert_eq!(comes(&world, project("0.5.2"), that_runs_it()).await, "project_in_the_way");
    world.asks(ANNA, "POST", &format!("/api/projects/requests/{}/approve", request["id"].as_str().unwrap()), Value::Null).await.ok();
    let task = runner.task().await;
    assert_eq!(comes(&world, project("0.5.2"), that_runs_it()).await, "project_in_the_way");
    ends(&world, &task, ok()).await;
    assert_eq!(comes(&world, project("0.5.2"), that_runs_it()).await, "project_in_the_way");
    assert!(matches!(stands(&world, "sleep").await, Standing::Repository));

    // Whoever waits is not in the way of those with another name, as long as there is room.
    let mut going = Vec::new();
    for name in ["a", "b", "c"] {
        going.push(begins(&world, &mut runner, named(name, "0.5.2"), tile()).await.0);
    }
    assert_eq!(comes(&world, named("d", "0.5.2"), tile()).await, "too_many_projects");
}

#[tokio::test]
async fn a_workspace_that_is_away_sets_up_nothing() {
    let (world, runner) = World::with_runner(&[]).await;
    drop(runner);
    assert_eq!(comes(&world, project("0.5.2"), tile()).await, "workspace_offline");
    assert_eq!(shown(&world).await["requests"], json!([]));
}

async fn stands(world: &World, name: &str) -> Standing {
    let name = name.to_owned().try_into().unwrap();
    world.kit.look("anna", move |own| standing(own, &name)).await.unwrap()
}

#[tokio::test]
async fn a_tile_is_offered_with_the_project_that_it_runs() {
    let (world, mut runner) = World::with_runner(&[]).await;
    assert!(matches!(stands(&world, "sleep").await, Standing::None));
    made(&world, &mut runner, project("0.5.2"), tile()).await.keep();
    let Standing::Packages { ready: true, project: its } = stands(&world, "sleep").await else { panic!("it is there") };
    assert_eq!(*its, project("0.5.2"));
    world.asks(WORKSPACE, "PUT", "/api/workspace/projects/state", json!({ "projects": [{ "name": "sleep", "state": "building" }] })).await.ok();
    assert!(matches!(stands(&world, "sleep").await, Standing::Packages { ready: false, .. }));
}

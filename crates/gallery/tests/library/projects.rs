//! Tiles that run a project of packages: the workspace has that before the tile.

use std::time::Duration;

use serde_json::{Value, json};
use tilee_rules::taken::{File, Tile};
use tokio::join;

use crate::hub::{Copy, Hub, OwnIdea, Page, Runner};

const IDEA: &str = "/api/library/gi_product_runs";
const TAKE: &str = "/api/library/gi_product_runs/take";
const RUNS: &str = "/api/library/updates/runs";

/// Somebody's yes to all that comes with an entry, as they are shown it.
async fn yes(hub: &Hub, who: &str, entry: &str) -> Value {
    let shown = hub.gets(who, entry).await;
    json!({ "version": shown["version"], "hash": shown["hash"], "script": "seen", "project": shown["project"]["digest"] })
}

/// Ben takes the idea, and his workspace is asked for its project alone. What it is asked, and the id that his page knows.
async fn begins(hub: &Hub, runner: &mut Runner<'_>) -> (Value, Value) {
    let (status, answer) = hub.asks("ben", "POST", TAKE, yes(hub, "ben", IDEA).await).await;
    assert_eq!((status, &answer["project"]), (202, &json!("installing")), "{answer}");
    let project = runner.asked("project-apply").await;
    assert!(runner.is_idle().await);
    (project, answer["trigger"].clone())
}

/// Somebody's workspace says how setting up a project went.
async fn ends(hub: &Hub, who: &str, project: &Value, how: Value) {
    hub.does(&format!("bw_{who}"), "POST", &format!("/api/workspace/projects/requests/{}/done", project["id"].as_str().unwrap()), how).await;
}

/// What Ben's page hears of what he waits for: whether it went well, and the code of what it is told.
async fn hears(page: &mut Page<'_>, trigger: &Value) -> (Value, Value) {
    let how = page.hears_of(trigger).await;
    (how["ok"].clone(), how["messageSaid"]["code"].clone())
}

/// The versions of the projects that somebody has.
async fn projects(hub: &Hub, who: &str) -> Vec<String> {
    let all = hub.gets(who, "/api/projects").await;
    all["projects"].as_array().unwrap().iter().map(|project| project["version"].as_str().unwrap().to_owned()).collect()
}

fn ok() -> Value {
    json!({ "ok": true })
}

#[tokio::test]
async fn a_tile_follows_its_project_and_keeps_the_id_that_the_page_knows() {
    let hub = Hub::with(OwnIdea::with_project(1, "1.0.0").path()).await;
    let mut runner = hub.protected_runner("ben").await;
    let mut page = hub.page("ben").await;
    let (project, trigger) = begins(&hub, &mut runner).await;
    assert_eq!((&project["kind"], &project["name"], &project["package"]), (&json!("add"), &json!("sleep"), &json!("sleep-tool")));
    let take = &hub.gets("ben", "/api/projects").await["requests"][0]["take"];
    assert_eq!(*take, json!({ "entry": "gi_product_runs", "title": "Runs", "by": "Tilee" }));
    // He takes nothing else until then.
    assert_eq!(hub.refuses("ben", "POST", "/api/library/st_todo/take", json!({ "version": 1 })).await, "409 take_pending");

    ends(&hub, "ben", &project, ok()).await;
    let tile = runner.asked("library-take").await;
    assert_eq!((&tile["id"], &tile["project"]), (&trigger, &json!({ "name": "sleep", "lockSha256": project["lockSha256"] })));
    runner.says(&tile, json!({ "ok": true, "widget": "runs" })).await;
    assert_eq!(hears(&mut page, &trigger).await.0, true);
    hub.until(async || hub.gets("anna", IDEA).await["taken"] == 1).await;
    assert_eq!(projects(&hub, "ben").await, ["1.0.0"]);

    // The next one has it already.
    let mut answer = (0, Value::Null);
    hub.until(async || {
        answer = hub.asks("ben", "POST", TAKE, yes(&hub, "ben", IDEA).await).await;
        answer.0 != 409
    })
    .await;
    let again = runner.asked("library-take").await;
    assert_eq!((answer, &again["project"]), ((202, json!({ "trigger": again["id"], "project": "there" })), &tile["project"]));
}

#[tokio::test]
async fn without_its_project_no_tile_comes_and_without_the_tile_no_project_stays() {
    let hub = Hub::with(OwnIdea::with_project(1, "1.0.0").path()).await;
    let mut runner = hub.protected_runner("ben").await;
    let mut page = hub.page("ben").await;
    let (project, trigger) = begins(&hub, &mut runner).await;
    ends(&hub, "ben", &project, json!({ "ok": false, "message": "no room" })).await;
    let how = page.hears_of(&trigger).await;
    let why = "The packages of the project sleep could not be installed, so nothing was taken: no room";
    let said = json!({ "code": "library.take.project_failed", "values": { "name": "sleep", "why": "no room" } });
    assert_eq!(how, json!({ "id": trigger, "type": "library-take", "ok": false, "message": why, "messageSaid": said, "entry": "gi_product_runs" }));

    // He may take it again as soon as he hears that.
    let (project, trigger) = begins(&hub, &mut runner).await;
    ends(&hub, "ben", &project, ok()).await;
    let tile = runner.asked("library-take").await;
    runner.says(&tile, json!({ "ok": false, "message": "the disk is full" })).await;
    assert_eq!(hears(&mut page, &trigger).await, (json!(false), Value::Null));
    assert_eq!(runner.asked("project-remove").await["name"], "sleep");
    assert_eq!(projects(&hub, "ben").await, [""; 0]);

    // It left while it loaded the packages, and said over another line how that went.
    let (project, trigger) = begins(&hub, &mut runner).await;
    drop(runner);
    hub.until(async || !hub.is_there("ben")).await;
    ends(&hub, "ben", &project, ok()).await;
    assert_eq!(hears(&mut page, &trigger).await, (json!(false), json!("library.take.project_offline")));
    hub.until(async || projects(&hub, "ben").await.is_empty()).await;
    assert_eq!(hub.gets("ben", IDEA).await["taken"], 0);
}

#[tokio::test]
async fn a_project_that_comes_too_late_goes_again() {
    let hub = Hub::with_loads_of(OwnIdea::with_project(1, "1.0.0").path(), Duration::from_millis(100)).await;
    let mut runner = hub.protected_runner("ben").await;
    let mut page = hub.page("ben").await;
    let (project, trigger) = begins(&hub, &mut runner).await;
    assert_eq!(hears(&mut page, &trigger).await, (json!(false), json!("library.take.project_timeout")));
    ends(&hub, "ben", &project, ok()).await;
    assert_eq!(runner.asked("project-remove").await["name"], "sleep");
    assert_eq!(projects(&hub, "ben").await, [""; 0]);
}

#[tokio::test]
async fn a_project_needs_a_workspace_that_keeps_it_apart_and_a_yes() {
    let hub = Hub::with(OwnIdea::with_project(1, "1.0.0").path()).await;
    let agreed = yes(&hub, "ben", IDEA).await;
    let runner = hub.runner("ben").await;
    assert_eq!(hub.refuses("ben", "POST", TAKE, agreed.clone()).await, "409 not_protected");
    drop(runner);
    let mut runner = hub.protected_runner("ben").await;
    let mut without = agreed.clone();
    without.as_object_mut().unwrap().remove("project");
    assert_eq!(hub.refuses("ben", "POST", TAKE, without).await, "409 project_not_seen");
    // A project of its name that is another one stays.
    let (project, _) = begins(&hub, &mut runner).await;
    ends(&hub, "ben", &project, ok()).await;
    let tile = runner.asked("library-take").await;
    runner.says(&tile, json!({ "ok": true, "widget": "runs" })).await;
    hub.until(async || hub.gets("anna", IDEA).await["taken"] == 1).await;
    drop(runner);
    let hub = hub.again(OwnIdea::with_project(2, "2.0.0").path()).await;
    let mut runner = hub.protected_runner("ben").await;
    runner.asked("project-settings").await;
    assert_eq!(hub.refuses("ben", "POST", TAKE, yes(&hub, "ben", IDEA).await).await, "409 project_in_the_way");
    assert!(runner.is_idle().await);
    // Nor does that keep him from taking something else.
    assert_eq!(hub.asks("ben", "POST", "/api/library/st_todo/take", json!({ "version": 1 })).await.0, 202);
}

/// Ben has the first version of the idea with its project, and the hub was started with the second, which runs another
/// version of it. What his workspace says of the tile.
async fn with_next() -> (Hub, Value) {
    let hub = Hub::with(OwnIdea::with_project(1, "1.0.0").path()).await;
    let mut runner = hub.protected_runner("ben").await;
    let (project, _) = begins(&hub, &mut runner).await;
    ends(&hub, "ben", &project, ok()).await;
    let tile = runner.asked("library-take").await;
    runner.says(&tile, json!({ "ok": true, "widget": "runs" })).await;
    let files: Vec<File> = serde_json::from_value(tile["files"].clone()).unwrap();
    let manifest = files.iter().find(|file| file.path == "widget.json").unwrap().content.parse().unwrap();
    hub.has_board("ben", &[("runs", manifest)]).await;
    hub.until(async || hub.gets("anna", IDEA).await["taken"] == 1).await;
    drop(runner);
    (hub.again(OwnIdea::with_project(2, "2.0.0").path()).await, json!(Tile::of_folder(files).facts()))
}

/// What Ben is shown of the newer version, and his yes to it.
async fn shown(hub: &Hub, runner: &mut Runner<'_>, facts: &Value) -> (Value, Value) {
    let says = async {
        let asked = runner.asked("library-update-check").await;
        runner.says(&asked, json!({ "ok": true, "tile": facts })).await;
    };
    let ((status, update), ()) = join!(hub.asks("ben", "GET", RUNS, Value::Null), says);
    assert_eq!(status, 200, "{update}");
    let yes = json!({ "hash": update["hash"], "base": update["base"], "script": "seen", "project": update["project"]["view"]["digest"] });
    (update, yes)
}

#[tokio::test]
async fn a_newer_tile_follows_the_change_of_its_project() {
    let (hub, facts) = with_next().await;
    let mut runner = hub.protected_runner("ben").await;
    runner.asked("project-settings").await;
    let mut page = hub.page("ben").await;
    let (update, agreed) = shown(&hub, &mut runner, &facts).await;
    assert_eq!((&update["project"]["change"], &update["project"]["view"]["name"]), (&json!("changed"), &json!("sleep")));
    let mut without = agreed.clone();
    without["project"] = json!("d".repeat(64));
    assert_eq!(hub.refuses("ben", "POST", RUNS, without).await, "409 changed");

    let changes = async |runner: &mut Runner<'_>| {
        let (status, answer) = hub.asks("ben", "POST", RUNS, agreed.clone()).await;
        assert_eq!((status, &answer["project"]), (202, &json!("installing")), "{answer}");
        let project = runner.asked("project-apply").await;
        assert_eq!(project["kind"], "update");
        (project, answer["trigger"].clone())
    };
    let (project, trigger) = changes(&mut runner).await;
    ends(&hub, "ben", &project, json!({ "ok": false, "message": "no room" })).await;
    let how = page.hears_of(&trigger).await;
    assert_eq!(
        (&how["type"], &how["ok"], &how["messageSaid"]["code"], &how["widget"], &how["entry"]),
        (&json!("library-update"), &json!(false), &json!("library.update.project_failed"), &json!("runs"), &json!("gi_product_runs"))
    );
    assert_eq!(projects(&hub, "ben").await, ["1.0.0"]);

    let (project, trigger) = changes(&mut runner).await;
    ends(&hub, "ben", &project, ok()).await;
    let tile = runner.asked("library-update").await;
    assert_eq!((&tile["id"], &tile["project"]), (&trigger, &json!({ "name": "sleep", "lockSha256": project["lockSha256"] })));
    // The tile that is there runs the project too, so that it stays as it is now.
    runner.says(&tile, json!({ "ok": false, "message": "the disk is full" })).await;
    assert_eq!(hears(&mut page, &trigger).await.0, false);
    assert!(runner.is_idle().await);
    assert_eq!(projects(&hub, "ben").await, ["2.0.0"]);

    let (update, agreed) = shown(&hub, &mut runner, &facts).await;
    assert_eq!(update["project"], Value::Null);
    let (status, answer) = hub.asks("ben", "POST", RUNS, agreed).await;
    let tile = runner.asked("library-update").await;
    assert_eq!((status, answer), (202, json!({ "trigger": tile["id"], "project": "there" })));
}

#[tokio::test]
async fn a_tile_is_offered_with_the_project_of_its_owner() {
    let hub = Hub::new().await;
    let mut runner = hub.protected_runner("anna").await;
    let manifest = json!({ "version": 1, "title": "Sleep", "size": { "w": 4, "h": 3 }, "project": "sleep", "refresh": { "command": "./refresh.py", "every": "1h" } });
    let copy = Copy::of("Sleep").with("widget.json", &manifest.to_string()).with("refresh.py", "#!/usr/bin/env python3\nprint('{}')\n");
    let problems = async || {
        hub.brings("anna", "sleep", &copy).await;
        let shown = hub.gets("anna", "/api/library/prepared/sleep").await;
        shown["problems"].as_array().unwrap().iter().map(|problem| problem["messageSaid"]["code"].as_str().unwrap_or_default().to_owned()).collect::<Vec<_>>()
    };
    assert_eq!(problems().await, ["library.problem.project_unknown"]);

    let lock = format!("sleep-tool==1.0.0 --hash=sha256:{}\n", "a".repeat(64));
    let wish = json!({ "kind": "add", "source": "packages", "name": "sleep", "package": "sleep-tool", "lock": lock, "hosts": ["api.example.org"], "purpose": "Reads your sleep" });
    let (status, request) = hub.asks("bw_anna", "POST", "/api/workspace/projects/requests", wish).await;
    assert_eq!(status, 201, "{request}");
    let approve = format!("/api/projects/requests/{}/approve", request["id"].as_str().unwrap());
    assert_eq!(hub.asks("anna", "POST", &approve, Value::Null).await.0, 202);
    let project = runner.asked("project-apply").await;
    ends(&hub, "anna", &project, ok()).await;
    assert_eq!(problems().await, [""; 0]);
    let entry = hub.offers("anna", "sleep", &copy).await;

    // Whoever takes it sees later who it is from.
    let path = format!("/api/library/{entry}");
    let mut bens = hub.protected_runner("ben").await;
    let (status, answer) = hub.asks("ben", "POST", &format!("{path}/take"), yes(&hub, "ben", &path).await).await;
    assert_eq!((status, &answer["project"]), (202, &json!("installing")), "{answer}");
    let project = bens.asked("project-apply").await;
    ends(&hub, "ben", &project, ok()).await;
    let tile = bens.asked("library-take").await;
    bens.says(&tile, json!({ "ok": true, "widget": "sleep" })).await;
    hub.until(async || hub.gets("anna", &path).await["taken"] == 1).await;
    assert_eq!(hub.gets("ben", "/api/projects").await["projects"][0]["offered"], json!({ "by": "Anna" }));
}

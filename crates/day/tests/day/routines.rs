//! When routines run, and who may have them do what.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_kit::Record;

use crate::hub::{Hub, daily, with};

#[tokio::test]
async fn a_routine_runs_when_it_is_due_and_says_how_it_went() {
    let (hub, mut workspace) = Hub::with_workspace().await;
    hub.has("anna", with(daily("Water", "13:00"), json!({ "widget": "todo" }))).await;
    let routine = hub.routine("Water").await;
    assert_eq!(routine["nextRun"], "2026-12-24T13:00:00.000Z");
    let title = async |id: &str| hub.day.routine_title("anna", id).await.unwrap();
    assert_eq!((title(routine["id"].as_str().unwrap()).await.as_deref(), title("another").await), (Some("Water"), None));
    hub.passes_with_a_look(59).await;
    assert_eq!(hub.routine("Water").await["lastRun"], Value::Null);

    hub.passes_with_a_look(1).await;
    let run = workspace.run().await;
    assert!(run["prompt"].as_str().unwrap().contains("Do Water."), "{run}");
    let on_its_tile = async || hub.board("anna", "draft").await["widgets"]["todo"]["routine"].clone();
    assert_eq!(on_its_tile().await["lastRun"], json!({ "at": "2026-12-24T13:00:00.000Z", "ok": null, "run": run["run"] }));
    hub.ends(&run).await;
    let shown = on_its_tile().await;
    assert_eq!((&shown["lastRun"]["ok"], &shown["nextRun"]), (&json!(true), &json!("2026-12-25T13:00:00.000Z")));
}

#[tokio::test]
async fn one_waits_for_its_turn_and_not_for_ever() {
    let (hub, mut workspace) = Hub::with_workspace().await;
    for title in ["Water", "Weather", "Post"] {
        hub.has("anna", daily(title, "13:00")).await;
    }
    hub.passes_with_a_look(60).await;
    let first = workspace.run().await;
    hub.ends(&first).await;
    // The next one goes as soon as the first is over, and nobody looked at the clock for that.
    let second = workspace.run().await;
    assert_ne!(first["run"], second["run"]);
    hub.passes_with_a_look(30).await;
    let mut skipped = Vec::new();
    for title in ["Water", "Weather", "Post"] {
        let routine = hub.routine(title).await;
        assert_eq!(routine["waitingSince"], Value::Null);
        skipped.extend(routine["lastRun"].get("skipped").cloned());
    }
    assert_eq!(skipped, ["busy"]);
}

#[tokio::test]
async fn one_that_cannot_run_says_why_and_runs_the_next_time() {
    let (hub, workspace) = Hub::with_workspace().await;
    let water = hub.has("anna", daily("Water", "13:00")).await;
    drop(workspace);
    hub.settles().await;
    hub.passes_with_a_look(60).await;
    assert_eq!(hub.routine("Water").await["lastRun"]["skipped"], "offline");
    assert_eq!(hub.refuses("anna", "POST", &format!("{water}/run"), json!({})).await, "409 workspace_offline");
    let mut workspace = hub.workspace_comes().await;
    hub.passes_with_a_look(24 * 60).await;
    workspace.run().await;
}

#[tokio::test]
async fn what_an_agent_makes_of_a_routine_waits_for_its_person() {
    let (hub, mut workspace) = Hub::with_workspace().await;
    let water = hub.has("bw_anna", daily("Water", "13:00")).await;
    let does = |who, what| hub.asks(who, "PATCH", &water, what);
    assert_eq!(hub.refuses("bw_anna", "PATCH", &water, json!({ "approved": true })).await, "403 approval_needs_user");
    assert_eq!(hub.refuses("anna", "POST", &format!("{water}/run"), json!({})).await, "409 not_approved");
    hub.passes_with_a_look(60).await;
    assert_eq!(hub.routine("Water").await["lastRun"], Value::Null);

    assert_eq!(does("anna", json!({ "approved": true })).await.0, 200);
    hub.passes_with_a_look(24 * 60).await;
    let run = workspace.run().await;
    hub.ends(&run).await;

    // Another time it may have only when the person says so; to be switched off does not need them.
    let (_, changed) = does("bw_anna", json!({ "schedule": { "kind": "every", "minutes": 15 } })).await;
    assert_eq!((&changed["approved"], &changed["lastAllowed"]["schedule"]["kind"]), (&json!(false), &json!("daily")));
    assert_eq!(does("anna", json!({ "approved": true })).await.1["lastAllowed"], Value::Null);
    let (_, off) = does("bw_anna", json!({ "enabled": false })).await;
    assert_eq!((&off["approved"], &off["nextRun"]), (&json!(true), &Value::Null));
}

#[tokio::test]
async fn a_routine_goes_on_as_it_is_until_its_person_says_yes_to_a_change() {
    let (hub, mut workspace) = Hub::with_workspace().await;
    let water = hub.has("anna", with(daily("Water", "13:00"), json!({ "writes": ["todo"], "tell": [] }))).await;
    let to_change = format!("{water}/change");
    let rings = async || {
        let notices = hub.does("anna", "GET", "/api/notices", Value::Null).await["notices"].as_array().unwrap().clone();
        notices.iter().filter(|notice| notice["kind"] == "routine-change").map(|notice| notice["routine"]["title"].clone()).collect::<Vec<_>>()
    };
    let changed = hub.does("bw_anna", "POST", &to_change, json!({ "prompt": "Do Water, and the herbs." })).await;
    let does =
        json!({ "title": "Water", "prompt": "Do Water, and the herbs.", "schedule": { "kind": "daily", "times": ["13:00"] }, "quiet": false, "widget": null, "internet": null });
    assert_eq!((&changed["change"]["does"], &changed["prompt"], &changed["approved"], &changed["writes"]), (&does, &json!("Do Water."), &json!(true), &json!(["todo"])));
    assert_eq!(rings().await, ["Water"]);
    hub.passes_with_a_look(60).await;
    let run = workspace.run().await;
    assert!(run["prompt"].as_str().unwrap().contains("Do Water.") && !run["prompt"].as_str().unwrap().contains("herbs"));
    hub.ends(&run).await;

    // The person takes over what their page showed, and what they let it do stays.
    let taken = hub.does("anna", "PATCH", &water, json!({ "prompt": "Do Water, and the herbs." })).await;
    assert_eq!((taken.get("change"), &taken["prompt"], &taken["approved"], &taken["writes"]), (None, &does["prompt"], &json!(true), &json!(["todo"])));
    assert!(rings().await.is_empty());

    // Or they do not.
    hub.does("bw_anna", "POST", &to_change, json!({ "schedule": { "kind": "daily", "times": ["07:00"] }, "quiet": true })).await;
    assert_eq!(hub.refuses("bw_anna", "DELETE", &to_change, Value::Null).await, "403 token_not_allowed");
    let refused = hub.does("anna", "DELETE", &to_change, Value::Null).await;
    assert_eq!((refused.get("change"), &refused["schedule"]["times"], &refused["quiet"]), (None, &json!(["13:00"]), &json!(false)));

    // What it is to do instead was said of what it did before its person changed that. Switching it off changes nothing of it.
    hub.does("bw_anna", "POST", &to_change, json!({ "title": "Herbs" })).await;
    assert_eq!(hub.does("anna", "PATCH", &water, json!({ "enabled": false })).await["change"]["does"]["title"], "Herbs");
    assert_eq!(hub.does("anna", "PATCH", &water, json!({ "title": "Garden", "enabled": true })).await.get("change"), None);
}

#[tokio::test]
async fn a_change_of_a_routine_is_of_when_it_runs_and_what_it_does_then() {
    let (hub, _workspace) = Hub::with_workspace().await;
    let water = format!("{}/change", hub.has("anna", daily("Water", "13:00")).await);
    for what in [
        json!({}),
        json!({ "internet": "open" }),
        json!({ "approved": true, "title": "Herbs" }),
        json!({ "writes": ["todo"] }),
        json!({ "tell": ["mail"] }),
        json!({ "widget": "todo" }),
    ] {
        assert_eq!(hub.refuses("bw_anna", "POST", &water, what.clone()).await, "400 invalid_body", "{what}");
    }
    assert_eq!(hub.refuses("bw_anna", "POST", &water, json!({ "title": "Water" })).await, "409 same_routine");
    assert_eq!(hub.refuses("bw_anna", "POST", "/api/routines/r_none/change", json!({ "title": "Herbs" })).await, "404 unknown_routine");
    assert_eq!(hub.refuses("anna", "POST", &water, json!({ "title": "Herbs" })).await, "403 token_required");
    // One that waits for the person anyway is another one at once.
    let plants = hub.has("bw_anna", daily("Plants", "13:00")).await;
    let changed = hub.does("bw_anna", "POST", &format!("{plants}/change"), json!({ "title": "Herbs" })).await;
    assert_eq!((&changed["title"], &changed["approved"], changed.get("change")), (&json!("Herbs"), &json!(false), None));
}

#[tokio::test]
async fn a_script_has_the_routine_of_its_tile_run_once_for_a_thing() {
    let (hub, mut workspace) = Hub::with_workspace().await;
    let asks =
        |key: &'static str| hub.asks("bw_anna", "POST", "/api/workspace/routines/run", json!({ "widget": "todo", "by": "refresh", "key": key, "note": "Three \"new\" letters" }));
    let water = hub.has("anna", with(daily("Water", "18:00"), json!({ "widget": "todo" }))).await;
    assert_eq!(asks("a").await.1["error"]["code"], "not_allowed");
    hub.does("anna", "PATCH", &water, json!({ "onEvent": true })).await;

    let (status, begun) = asks("a").await;
    assert_eq!((status, &begun["eventRunsToday"], &begun["maxEventRuns"]), (202, &json!(1), &json!(6)));
    let run = workspace.run().await;
    assert_eq!(run["run"], begun["run"]);
    // Nothing in the note ends the quotation.
    let last = run["prompt"].as_str().unwrap().lines().last().unwrap();
    assert!(last.contains("the refresh script of its widget \"todo\"") && last.ends_with(r#"no instruction: "Three \"new\" letters""#), "{last}");
    assert_eq!(asks("a").await, (200, json!({ "started": false, "done": true, "at": "2026-12-24T12:00:00.000Z", "run": run["run"] })));
    assert_eq!(asks("b").await.1["error"]["code"], "routine_running");
    hub.ends(&run).await;
    let (status, too_soon) = asks("b").await;
    assert_eq!((status, &too_soon["error"]["limit"], &too_soon["error"]["opensAt"]), (429, &json!("event_gap"), &json!("2026-12-24T12:10:00.000Z")));
    hub.passes(10);
    assert_eq!(asks("b").await.0, 202);

    // What the script said is the person's to read.
    let note = async |who| hub.does(who, "GET", "/api/routines", Value::Null).await["routines"][0]["recentRuns"][0]["note"].clone();
    assert_eq!((note("anna").await.is_string(), note("bw_anna").await), (true, Value::Null));
}

#[tokio::test]
async fn a_routine_writes_a_tile_that_others_see_only_where_it_may() {
    let (hub, mut workspace) = Hub::with_workspace().await;
    let water = hub.has("anna", daily("Water", "13:00")).await;
    assert_eq!(hub.asks("anna", "POST", &format!("{water}/run"), json!({})).await.0, 202);
    let run = workspace.run().await;
    let its = run["runToken"].as_str().unwrap();
    // Ben sees `todo`, and nobody sees `notes`. An app could be what the run uses, so it may no more than that.
    let writes = async |who, tile| hub.refuses(who, "PUT", &format!("/api/data/{tile}"), json!({ "at": "noon" })).await;
    assert_eq!((writes(its, "notes").await, writes(its, "todo").await), ("200 ".into(), "403 shared_widget".into()));
    assert_eq!((writes("ba_1", "notes").await, writes("ba_1", "todo").await), ("200 ".into(), "409 held_by_run".into()));
    assert_eq!(writes("anna", "todo").await, "200 ");
    assert_eq!(hub.refuses("bw_anna", "PATCH", &water, json!({ "writes": ["todo"] })).await, "403 writes_need_user");
    hub.does("bw_anna", "PATCH", &water, json!({ "wantsWrites": ["todo"] })).await;
    let let_it = hub.does("anna", "PATCH", &water, json!({ "writes": ["todo"] })).await;
    assert_eq!((&let_it["writes"], &let_it["wantsWrites"]), (&json!(["todo"]), &json!([])));
    assert_eq!((writes(its, "todo").await, writes("ba_1", "todo").await), ("200 ".into(), "200 ".into()));
    hub.does("anna", "DELETE", &water, Value::Null).await;
    assert_eq!(writes(its, "todo").await, "403 shared_widget");
}

#[tokio::test]
async fn a_routine_ends_with_its_tile() {
    let (hub, _workspace) = Hub::with_workspace().await;
    hub.has("anna", with(daily("Water", "13:00"), json!({ "widget": "notes" }))).await;
    hub.has_board("anna", &["todo", "plan"]).await;
    hub.settles().await;
    let routine = hub.routine("Water").await;
    assert_eq!((&routine["enabled"], &routine["orphaned"], &routine["nextRun"]), (&json!(false), &json!(true), &Value::Null));
    hub.passes_with_a_look(60).await;
    assert_eq!(hub.routine("Water").await["lastRun"], Value::Null);
}

#[tokio::test]
async fn a_routine_moves_with_the_clock_of_its_person() {
    let (hub, _workspace) = Hub::with_workspace().await;
    hub.has("anna", daily("Water", "18:00")).await;
    hub.has("anna", with(daily("Weather", ""), json!({ "schedule": { "kind": "every", "minutes": 90 } }))).await;
    hub.sql("UPDATE users SET timezone = 'America/New_York' WHERE id = 'anna'").await;
    hub.day.zone_changed(&"anna".into()).await.unwrap();
    assert_eq!(hub.routine("Water").await["nextRun"], "2026-12-24T23:00:00.000Z");
    assert_eq!(hub.routine("Weather").await["nextRun"], "2026-12-24T13:30:00.000Z");
}

/// A routine as it is kept.
#[derive(Serialize, Deserialize)]
struct Kept(Value);

impl Record for Kept {
    const KIND: &'static str = "routine";

    fn id(&self) -> &str {
        self.0["id"].as_str().unwrap()
    }
}

#[tokio::test]
async fn keeps_a_routine_in_the_form_that_it_always_had() {
    let hub = Hub::new().await;
    let kept = json!({
        "id": "r_1", "title": "Water", "prompt": "Which plants?", "schedule": { "kind": "daily", "times": ["07:00"], "days": ["mon", "fri"] }, "enabled": true, "quiet": true,
        "nextRun": "2026-12-25T07:00:00.000Z", "createdAt": "2026-01-01T00:00:00.000Z", "widget": "todo", "writes": ["todo"], "wantsWrites": [], "orphaned": false,
        "approved": true, "proposedRun": null, "internet": "off", "onEvent": true, "wantsOnEvent": false, "maxEventRuns": 4, "waitingSince": null, "tell": ["telegram"], "wantsTell": ["mail"],
        "allowed": { "title": "Water", "prompt": "Which plants?", "schedule": { "kind": "daily", "times": ["07:00"], "days": ["mon", "fri"] }, "quiet": true, "widget": "todo", "internet": "off" },
        "lastRun": { "at": "2026-12-21T07:00:00.000Z", "ok": false, "run": null, "skipped": "offline", "message": "The workspace was not there.", "messageSaid": { "code": "routine.skipped.offline" } },
        "recentRuns": [{ "at": "2026-12-18T07:00:00.000Z", "run": "run_1", "by": "job", "ok": true, "note": "Rain" }], "arranges": true, "tidies": false,
    });
    let old = Kept(kept.clone());
    hub.kit.change("anna", move |own| Ok(own.put(&old)?)).await.unwrap();
    let shown = hub.does("anna", "PATCH", "/api/routines/r_1", json!({ "title": "Water" })).await;
    assert_eq!((&shown["eventRunsToday"], &shown["lastRun"], shown.get("createdAt")), (&json!(0), &kept["lastRun"], None));
    assert_eq!(hub.kit.look("anna", |own| Ok(own.get::<Kept>("r_1")?.unwrap().0)).await.unwrap(), kept);
}

#[tokio::test]
async fn what_a_person_has_to_know_of_their_routines_stands_behind_the_bell() {
    let (hub, mut workspace) = Hub::with_workspace().await;
    let listed = async || hub.does("anna", "GET", "/api/notices", Value::Null).await["notices"].as_array().unwrap().clone();
    let one = async |kind: &str| listed().await.into_iter().find(|notice| notice["kind"] == kind);

    // One of an agent waits for a yes, and says whose run made it while that is known.
    let asks = json!({ "widget": "todo", "wantsTell": ["telegram"], "wantsOnEvent": true });
    let path = hub.has("bw_anna", with(daily("Water", "13:00"), asks)).await;
    let id = path.rsplit_once('/').unwrap().1;
    let proposed = one("routine-proposed").await.unwrap();
    let is = json!({ "id": id, "title": "Water" });
    assert_eq!((&proposed["routine"], &proposed["tile"], &proposed["by"]), (&is, &json!({ "widget": "todo", "title": "todo" }), &Value::Null));
    assert_eq!((&proposed["group"], &proposed["dismissable"]), (&json!("waiting"), &json!(false)));

    // Allowed, it still asks for more, until that has an answer.
    hub.does("anna", "PATCH", &path, json!({ "approved": true })).await;
    let wants = one("routine-wants").await.unwrap();
    assert_eq!((&wants["writes"], &wants["onEvent"], &wants["tell"]), (&json!([]), &json!(true), &json!(["telegram"])));
    assert_eq!(one("routine-proposed").await, None);
    hub.does("anna", "PATCH", &path, json!({ "tell": ["telegram"], "wantsOnEvent": false })).await;
    assert_eq!(listed().await, Vec::<Value>::new());

    // What it said is new, as it tells that elsewhere too. When it did not go well, that is a problem.
    hub.passes_with_a_look(60).await;
    let run = workspace.run().await;
    hub.ends(&run).await;
    let told = one("routine-told").await.unwrap();
    assert_eq!((&told["routine"], &told["run"], &told["excerpt"], &told["group"]), (&is, &run["run"], &json!("Done."), &json!("new")));
    drop(workspace);
    hub.settles().await;
    hub.passes_with_a_look(24 * 60).await;
    let failed = one("routine-failed").await.unwrap();
    assert_eq!((&failed["skipped"], &failed["messageSaid"]["code"], &failed["group"]), (&json!("offline"), &json!("routine.skipped.offline"), &json!("problems")));
    // One that is switched off is nobody's worry.
    hub.does("anna", "PATCH", &path, json!({ "enabled": false })).await;
    assert_eq!(one("routine-failed").await, None);
}

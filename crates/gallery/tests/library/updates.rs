//! The newer version of a tile that was taken: what its person is shown of it, and what their yes does.

use serde_json::{Value, json};
use tilee_chat::Playbook;
use tilee_rules::hash::sha256;
use tilee_rules::taken::{File, Tile};
use tokio::join;

use crate::hub::{Copy, Hub, OwnIdea, Runner, TILES};

const RUNS: &str = "/api/library/updates/runs";
const IDEA: &str = "gi_product_runs";
const FIRST: &str = "# Runs\n\nAdd a run when I tell you of one.\n";
const SECOND: &str = "# Runs\n\nAdd a run, and say how many there are.\n";

/// What a workspace says of the tile that it was asked to write, and the tile's manifest.
fn as_written(asked: &Value) -> (Value, Value) {
    let files: Vec<File> = serde_json::from_value(asked["files"].clone()).unwrap();
    let manifest = files.iter().find(|file| file.path == "widget.json").unwrap().content.parse().unwrap();
    (json!(Tile::of_folder(files).facts()), manifest)
}

/// What Ben is shown of a newer version, while his workspace says that the tile is so now.
async fn shown(hub: &Hub, runner: &mut Runner<'_>, tile: &str, outcome: Value) -> (u16, Value) {
    let path = format!("/api/library/updates/{tile}");
    let says = async {
        let asked = runner.asked("library-update-check").await;
        assert_eq!(asked["widget"], tile);
        runner.says(&asked, outcome).await;
    };
    join!(hub.asks("ben", "GET", &path, Value::Null), says).0
}

fn is(facts: &Value) -> Value {
    json!({ "ok": true, "tile": facts })
}

fn code((status, answer): &(u16, Value)) -> String {
    format!("{status} {}", answer["error"]["code"].as_str().unwrap_or_default())
}

#[tokio::test]
async fn a_newer_version_is_shown_and_then_written_as_it_was_shown() {
    let hub = Hub::new().await;
    let id = hub.offers("anna", "runs", &Copy::of("Runs")).await;
    let mut runner = hub.runner("ben").await;
    let (facts, manifest) = as_written(&hub.takes(&mut runner, &id, json!({ "version": 1 })).await);
    hub.has_board("ben", &[("runs", manifest)]).await;
    assert_eq!(hub.refuses("ben", "GET", RUNS, Value::Null).await, "409 nothing_newer");

    let refresh = json!({ "command": "./refresh.py", "every": "1h", "secrets": ["RUNS_KEY"] });
    let next = json!({ "version": 1, "title": "Walks", "description": "Counts", "size": { "w": 4, "h": 3 }, "dataVersion": 2, "refresh": refresh });
    let script = "#!/usr/bin/env python3\nprint('https://api.example.org/walks')\n";
    hub.offers("anna", "runs", &Copy::of("Runs").with("widget.json", &next.to_string()).with("refresh.py", script)).await;
    let (status, update) = shown(&hub, &mut runner, "runs", is(&facts)).await;
    assert_eq!(status, 200, "{update}");
    let told = |names: &[&str]| names.iter().map(|&name| (name.to_owned(), update[name].clone())).collect::<serde_json::Map<_, _>>();
    let names = [
        "widget",
        "title",
        "kind",
        "from",
        "to",
        "page",
        "scripts",
        "secretsAdded",
        "secretsRemoved",
        "hostsAdded",
        "dataVersion",
        "scriptFiles",
        "project",
        "edited",
        "base",
        "playbook",
    ];
    let expected = json!({
        "widget": "runs", "title": "Runs", "kind": "entry", "from": 1, "to": 2, "page": false,
        "scripts": [{ "path": "refresh.py", "kind": "refresh", "change": "added" }],
        "secretsAdded": ["RUNS_KEY"], "secretsRemoved": [], "hostsAdded": ["api.example.org"], "dataVersion": { "from": 1, "to": 2 },
        "scriptFiles": [{ "path": "refresh.py", "content": script }], "project": null, "edited": false, "base": facts["hash"], "playbook": null
    });
    assert_eq!((Value::Object(told(&names)), &update["source"]["title"]), (expected, &json!("Walks")));
    // Somebody worked on the tile since.
    let mut other = facts.clone();
    (other["hash"], other["page"]) = (json!("b".repeat(64)), json!("c".repeat(64)));
    let (_, edited) = shown(&hub, &mut runner, "runs", is(&other)).await;
    assert_eq!((&edited["edited"], &edited["page"], &edited["base"]), (&json!(true), &json!(true), &json!("b".repeat(64))));

    let yes = |more: Value| {
        let mut yes = json!({ "hash": update["hash"], "base": update["base"] });
        yes.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        yes
    };
    for (said, refused) in [
        (yes(json!({})), "409 script_not_seen"),
        (yes(json!({ "script": "seen", "hash": "d".repeat(64) })), "409 changed"),
        (json!({ "hash": update["hash"], "script": "seen" }), "400 invalid_body"),
    ] {
        assert_eq!(hub.refuses("ben", "POST", RUNS, said).await, refused);
    }
    let mut page = hub.page("ben").await;
    page.heard().await;
    let (status, answer) = hub.asks("ben", "POST", RUNS, yes(json!({ "script": "seen" }))).await;
    let asked = runner.asked("library-update").await;
    assert_eq!((status, &answer["trigger"]), (202, &asked["id"]));
    assert_eq!((&asked["widget"], &asked["entry"], &asked["version"], &asked["base"], asked.get("playbook")), (&json!("runs"), &json!(id), &json!(2), &facts["hash"], None));
    let (written, manifest) = as_written(&asked);
    assert_eq!((&written["hash"], &manifest["from"]["version"], &manifest["from"]["hash"]), (&update["hash"], &json!(2), &update["hash"]));
    // It is a take like any other, and counts as no new one.
    assert_eq!(hub.refuses("ben", "POST", "/api/library/st_todo/take", json!({ "version": 1 })).await, "409 take_pending");
    runner.says(&asked, json!({ "ok": true })).await;
    hub.until(async || page.heard().await.contains(&"trigger".to_owned())).await;
    hub.takes(&mut runner, "st_todo", json!({ "version": 1 })).await;
    assert_eq!(hub.gets("anna", &format!("/api/library/{id}")).await["taken"], 1);
}

/// Ben took Anna's tile and changed it, and Anna offers another version.
async fn with_a_changed_tile(hub: &Hub) -> (Runner<'_>, Value) {
    let id = hub.offers("anna", "runs", &Copy::of("Runs")).await;
    let mut runner = hub.runner("ben").await;
    let (mut facts, manifest) = as_written(&hub.takes(&mut runner, &id, json!({ "version": 1 })).await);
    hub.has_board("ben", &[("runs", manifest)]).await;
    hub.offers("anna", "runs", &Copy::of("Runs").with("index.html", "<p>New</p>")).await;
    facts["hash"] = json!("b".repeat(64));
    (runner, facts)
}

#[tokio::test]
async fn a_tile_that_somebody_changed_keeps_it_when_they_say_so() {
    let hub = Hub::new().await;
    let (mut runner, now) = with_a_changed_tile(&hub).await;
    let mut both = now.clone();
    (both["hash"], both["page"], both["secrets"]) = (json!("c".repeat(64)), json!("d".repeat(64)), json!(["OWN_KEY"]));
    let told = json!({ "tile": both, "byBuilder": true, "both": [], "unknown": false, "laidOut": true });
    let (_, update) = shown(&hub, &mut runner, "runs", json!({ "ok": true, "tile": now, "merged": told })).await;
    let merge = &update["merge"];
    assert_eq!((&merge["byBuilder"], &merge["laidOut"], &merge["tile"]["hash"]), (&json!(true), &json!(true), &both["hash"]));
    assert_eq!((&merge["tile"]["changes"]["page"], &merge["tile"]["changes"]["secretsAdded"]), (&json!(true), &json!(["OWN_KEY"])));
    assert_eq!((&update["edited"], &update["secretsAdded"]), (&json!(true), &json!([])));

    // The page is asked of the workspace whenever somebody looks at it, and is the one that they were told of.
    let address = merge["tile"]["preview"].as_str().unwrap().strip_prefix(&format!("{TILES}/l/")).unwrap().trim_end_matches('/');
    for (hash, page) in [("c", Some("<p>Both</p>")), ("e", None)] {
        let says = async {
            let asked = runner.asked("library-update-page").await;
            assert_eq!((&asked["widget"], &asked["files"][0]["content"]), (&json!("runs"), &json!("<p>New</p>")));
            let answer = json!({ "merged": { "hash": hash.repeat(64), "page": "<p>Both</p>" } });
            hub.does("bw_ben", "POST", &format!("/api/workspace/merged-answers/{}", asked["id"].as_str().unwrap()), answer).await;
        };
        let (shown, ()) = join!(hub.gallery.previewed(address), says);
        assert_eq!(shown.unwrap().ok().map(|shown| shown.page).as_deref(), page);
    }

    let yes = json!({ "hash": update["hash"], "base": update["base"], "merged": both["hash"] });
    assert_eq!(hub.asks("ben", "POST", RUNS, yes).await.0, 202);
    assert_eq!(runner.asked("library-update").await["merged"], both["hash"]);
}

#[tokio::test]
async fn a_builder_gets_both_versions_as_their_person_was_shown_them() {
    const MERGE: &str = "/api/library/updates/runs/merge";
    let hub = Hub::new().await;
    let (mut runner, now) = with_a_changed_tile(&hub).await;
    let told = json!({ "tile": null, "byBuilder": false, "both": ["index.html"], "unknown": false, "laidOut": false });
    let (_, update) = shown(&hub, &mut runner, "runs", json!({ "ok": true, "tile": now, "merged": told })).await;
    assert_eq!(update["merge"], told);
    // What is not said as it should be is as if a workspace could not merge.
    let (_, odd) = shown(&hub, &mut runner, "runs", json!({ "ok": true, "tile": now, "merged": { "both": ["<b>"] } })).await;
    assert_eq!((&odd["edited"], &odd["merge"]), (&json!(true), &Value::Null));

    let shown = json!({ "hash": update["hash"], "base": update["base"] });
    let mut lays_out = async |outcome: Value| {
        let says = async {
            let asked = runner.asked("library-update-merge").await;
            assert_eq!((&asked["base"], &asked["files"][0]["content"]), (&now["hash"], &json!("<p>New</p>")));
            runner.says(&asked, outcome).await;
        };
        join!(hub.asks("ben", "POST", MERGE, shown.clone()), says).0
    };
    assert_eq!(lays_out(json!({ "ok": true })).await, (200, json!({ "ok": true })));
    let no = lays_out(json!({ "ok": false, "message": "It changed.", "messageSaid": { "code": "update.changed", "values": { "name": "runs" } } })).await;
    assert_eq!((code(&no), &no.1["error"]["messageSaid"]["code"]), ("422 refused".into(), &json!("update.changed")));
    let other = json!({ "hash": "f".repeat(64), "base": update["base"] });
    for (who, asked, refused) in
        [("ben", other, "409 changed"), ("ben", json!({ "hash": update["hash"] }), "400 invalid_body"), ("rt_builder", shown.clone(), "403 token_not_allowed")]
    {
        assert_eq!(hub.refuses(who, "POST", MERGE, asked).await, refused);
    }
}

#[tokio::test]
async fn an_update_that_cannot_be_is_refused_with_its_reason() {
    let hub = Hub::new().await;
    let id = hub.offers("anna", "runs", &Copy::of("Runs")).await;
    let mut runner = hub.runner("ben").await;
    let (facts, manifest) = as_written(&hub.takes(&mut runner, &id, json!({ "version": 1 })).await);
    // Whoever takes the hash away from the record made it a tile of their own.
    let mut own = manifest.clone();
    own["from"].as_object_mut().unwrap().remove("hash");
    hub.has_board("ben", &[("runs", manifest), ("own", own)]).await;
    hub.offers("anna", "runs", &Copy::of("Walks")).await;
    for (tile, refused) in [("own", "404 no_source"), ("nothing", "404 no_source"), ("Not%20A%20Name", "400 invalid_widget_name")] {
        assert_eq!(hub.refuses("ben", "GET", &format!("/api/library/updates/{tile}"), Value::Null).await, refused, "{tile}");
    }
    let no = shown(&hub, &mut runner, "runs", json!({ "ok": false, "message": "the tile has no record of its source" })).await;
    assert_eq!((code(&no), &no.1["error"]["message"]), ("422 refused".into(), &json!("the tile has no record of its source")));
    // What is not said as it should be is not said.
    assert_eq!(code(&shown(&hub, &mut runner, "runs", json!({ "ok": true, "tile": { "hash": "x" } })).await), "422 refused");
    for who in ["bw_ben", "rt_builder"] {
        assert_eq!(hub.refuses(who, "GET", RUNS, Value::Null).await, "403 token_not_allowed");
    }
    drop(runner);
    hub.kit.work.settled().await;
    assert_eq!(hub.refuses("ben", "GET", RUNS, Value::Null).await, "409 workspace_offline");

    hub.does("anna", "DELETE", &format!("/api/library/{id}"), Value::Null).await;
    assert_eq!(hub.refuses("ben", "GET", RUNS, Value::Null).await, "410 source_gone");
    hub.keeps_board_of("ben").await;
    let yes = json!({ "hash": facts["hash"], "base": facts["hash"] });
    assert_eq!((hub.refuses("ben", "GET", RUNS, Value::Null).await, hub.refuses("ben", "POST", RUNS, yes).await), ("409 needs_workspace".into(), "409 needs_workspace".into()));
}

#[tokio::test]
async fn a_starter_is_taken_anew_when_its_files_are_others() {
    let hub = Hub::new().await;
    let mut runner = hub.runner("ben").await;
    let (facts, mut manifest) = as_written(&hub.takes(&mut runner, "st_todo", json!({ "version": 1 })).await);
    hub.has_board("ben", &[("todo", manifest.clone())]).await;
    assert_eq!(hub.refuses("ben", "GET", "/api/library/updates/todo", Value::Null).await, "409 nothing_newer");
    // It was taken when the page was another one.
    let mut before = facts.clone();
    (before["hash"], before["page"]) = (json!("a".repeat(64)), json!("c".repeat(64)));
    manifest["from"]["hash"] = before["hash"].clone();
    hub.has_board("ben", &[("todo", manifest)]).await;
    hub.sql("UPDATE users SET language = 'de' WHERE id = 'ben'").await;
    let (_, update) = shown(&hub, &mut runner, "todo", is(&before)).await;
    assert_eq!(
        (&update["kind"], &update["title"], &update["from"], &update["to"], &update["page"], &update["edited"], &update["scriptFiles"]),
        (&json!("starter"), &json!("Aufgaben"), &Value::Null, &Value::Null, &json!(true), &json!(false), &json!([]))
    );
    assert_eq!(hub.asks("ben", "POST", "/api/library/updates/todo", json!({ "hash": update["hash"], "base": update["base"] })).await.0, 202);
    let asked = runner.asked("library-update").await;
    assert_eq!((&asked["entry"], &asked["version"], as_written(&asked).0), (&json!("st_todo"), &json!(1), facts));
}

/// Ben has the first version of an idea with [`FIRST`], and the hub was started with the next.
async fn with_next(playbook: Option<&str>) -> (Hub, Value, Value) {
    let hub = Hub::with(OwnIdea::new(1, &[("playbook.md", FIRST)]).path()).await;
    let asked = hub.takes(&mut hub.runner("ben").await, IDEA, json!({ "version": 1, "playbook": sha256(FIRST) })).await;
    let (facts, manifest) = as_written(&asked);
    let files: Vec<_> = playbook.map(|text| ("playbook.md", text)).into_iter().chain([("example.json", "{ \"runs\": 4 }\n")]).collect();
    (hub.again(OwnIdea::new(2, &files).path()).await, facts, manifest)
}

async fn kept(hub: &Hub) -> Playbook {
    let chat = hub.chat.clone();
    hub.kit.look_at_all(move |everyone| chat.playbook_of(everyone, "ben", "runs")).await.unwrap()
}

/// What is shown of the instructions, and that a yes to the rest alone is not enough.
async fn of_instructions(hub: &Hub, runner: &mut Runner<'_>, facts: &Value) -> (Value, Value) {
    let (status, update) = shown(hub, runner, "runs", is(facts)).await;
    assert_eq!(status, 200, "{update}");
    let yes = json!({ "hash": update["hash"], "base": update["base"] });
    assert_eq!(hub.refuses("ben", "POST", RUNS, yes.clone()).await, "409 playbook_not_seen");
    (update["playbook"].clone(), yes)
}

#[tokio::test]
async fn other_instructions_need_a_yes_of_their_own() {
    let (hub, facts, manifest) = with_next(Some(SECOND)).await;
    let mut runner = hub.runner("ben").await;
    hub.has_board_with("ben", &[("runs", manifest)], &[("runs", FIRST)]).await;
    let (playbook, mut yes) = of_instructions(&hub, &mut runner, &facts).await;
    let expected = json!({
        "change": "changed", "before": FIRST, "after": SECOND, "editedByBuilder": false, "reask": false, "asked": true,
        "sha": sha256(SECOND), "base": sha256(FIRST)
    });
    assert_eq!(playbook, expected);
    yes["playbookBase"] = playbook["base"].clone();
    assert_eq!(hub.refuses("ben", "POST", RUNS, yes.clone()).await, "409 playbook_not_seen");
    yes["playbook"] = sha256(FIRST).into();
    assert_eq!(hub.refuses("ben", "POST", RUNS, yes.clone()).await, "409 changed");
    yes["playbook"] = playbook["sha"].clone();
    assert_eq!(hub.asks("ben", "POST", RUNS, yes).await.0, 202);
    let asked = runner.asked("library-update").await;
    assert_eq!((&asked["playbook"], &asked["playbookBase"]), (&json!({ "text": SECOND, "sha256": sha256(SECOND) }), &json!(sha256(FIRST))));
    runner.says(&asked, json!({ "ok": true })).await;
    hub.until(async || kept(&hub).await.from.is_some_and(|from| (from.version, &*from.text) == (2, SECOND))).await;
}

#[tokio::test]
async fn instructions_that_a_version_has_no_more_go_and_those_of_the_builder_stay() {
    let (hub, facts, manifest) = with_next(None).await;
    let mut runner = hub.runner("ben").await;
    hub.has_board_with("ben", &[("runs", manifest.clone())], &[("runs", SECOND)]).await;
    let (playbook, _) = of_instructions(&hub, &mut runner, &facts).await;
    assert_eq!((&playbook["change"], &playbook["editedByBuilder"], &playbook["asked"]), (&json!("removed"), &json!(true), &json!(false)));

    hub.has_board_with("ben", &[("runs", manifest)], &[("runs", FIRST)]).await;
    let (playbook, mut yes) = of_instructions(&hub, &mut runner, &facts).await;
    assert_eq!((&playbook["change"], &playbook["editedByBuilder"], &playbook["after"], &playbook["sha"]), (&json!("removed"), &json!(false), &Value::Null, &Value::Null));
    yes["playbookBase"] = playbook["base"].clone();
    assert_eq!(hub.asks("ben", "POST", RUNS, yes).await.0, 202);
    let asked = runner.asked("library-update").await;
    assert_eq!((&asked["playbook"], &asked["playbookBase"]), (&Value::Null, &json!(sha256(FIRST))));
    runner.says(&asked, json!({ "ok": true })).await;
    hub.until(async || kept(&hub).await == Playbook::default()).await;
}

#[tokio::test]
async fn the_same_instructions_are_not_asked_about() {
    let (hub, facts, manifest) = with_next(Some(FIRST)).await;
    let mut runner = hub.runner("ben").await;
    hub.has_board_with("ben", &[("runs", manifest)], &[("runs", FIRST)]).await;
    let (status, update) = shown(&hub, &mut runner, "runs", is(&facts)).await;
    assert_eq!((status, &update["kind"], &update["playbook"]), (200, &json!("idea"), &Value::Null), "{update}");
    assert_eq!(hub.asks("ben", "POST", RUNS, json!({ "hash": update["hash"], "base": update["base"] })).await.0, 202);
    let asked = runner.asked("library-update").await;
    assert_eq!((asked.get("playbook"), asked.get("playbookBase")), (None, None));
    runner.says(&asked, json!({ "ok": true })).await;
    hub.until(async || kept(&hub).await.from.is_some_and(|from| (from.version, &*from.text) == (2, FIRST))).await;
}

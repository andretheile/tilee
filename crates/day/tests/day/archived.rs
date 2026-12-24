//! What an account's archive has of the day.

use serde_json::{Map, Value, json};
use tilee_kit::archive::{How, With};
use tilee_kit::{Answer, Time};

use crate::hub::{Hub, NOON};

const LATER: &str = "2026-12-24T18:00:00.000Z";

impl Hub {
    async fn archive(&self, account: &str) -> Map<String, Value> {
        tilee_day::archive().take(&self.kit, account, With::default()).await.unwrap().write().unwrap()
    }

    /// Puts an archive into Ben's account, and answers what is said to be left out.
    async fn bens(&self, file: Map<String, Value>, is_restore: bool, keep_since: Option<Time>) -> Answer<Vec<String>> {
        let read = tilee_day::archive().read(file, With::default()).unwrap();
        let (judged, how) = (read.clone(), How::new(&self.kit, "ben".into(), is_restore, With::default(), keep_since));
        let (says, how) = self.kit.look_at_all(move |everyone| Ok((judged.says(everyone, &how)?, how))).await?;
        read.put(&self.kit, how).await?;
        Ok(says.left_out.into_iter().map(|item| item.text).collect())
    }

    async fn entries(&self, who: &str) -> Vec<Value> {
        self.does(who, "GET", "/api/now", Value::Null).await["entries"].as_array().unwrap().iter().map(|entry| entry["widget"].clone()).collect()
    }
}

/// A rule about `todo` that reads a second tile.
fn rule(say: &str, other: &str) -> Value {
    let rule = json!({ "say": say, "each": { "tile": "todo", "list": "items" }, "must": { "somethingIn": { "tile": other, "list": "times", "same": { "who": "who" } } }, "gap": "{title}: away" });
    let owner =
        if other.starts_with('@') { json!({ "tile": other, "title": "Away", "owner": "Ben", "version": 2 }) } else { json!({ "tile": other, "title": "Away", "version": 2 }) };
    json!({ "rule": rule, "tiles": [{ "tile": "todo", "title": "todo", "version": 1 }, owner], "enabled": say != "Off", "createdAt": NOON })
}

fn file(rules: &[Value]) -> Map<String, Value> {
    serde_json::from_value(json!({ "nowZone": null, "routines": [], "rules": rules })).unwrap()
}

/// A routine of `todo` that its person let do all that one can, and that has run.
fn routine() -> Value {
    json!({
        "id": "r_1", "title": "Water", "prompt": "Water the plants", "schedule": { "kind": "daily", "times": ["09:00"], "days": ["mon", "fri"] },
        "enabled": true, "quiet": false, "nextRun": "2026-12-25T08:00:00.000Z",
        "lastRun": { "at": NOON, "ok": true, "run": "run_1", "internet": { "asked": "open", "given": "open", "note": null } },
        "createdAt": NOON, "widget": "todo", "writes": ["todo"], "wantsWrites": ["plan"], "orphaned": false, "approved": true,
        "allowed": { "title": "Water", "prompt": "Water", "schedule": { "kind": "every", "minutes": 15 }, "quiet": true, "widget": null, "internet": null },
        "internet": "open", "onEvent": true, "wantsOnEvent": false, "maxEventRuns": 3,
        "recentRuns": [{ "at": NOON, "run": "run_1", "by": "refresh", "ok": true, "note": "Dry" }],
        "tell": ["telegram"], "wantsTell": ["mail"], "tidies": false,
    })
}

/// One that goes through the notes.
fn tidying(id: &str) -> Value {
    let mut tidying = routine();
    for (name, value) in [("id", json!(id)), ("title", json!(id)), ("widget", Value::Null), ("onEvent", json!(false)), ("tidies", json!(true))] {
        tidying[name] = value;
    }
    tidying
}

fn routines(routines: &[Value]) -> Map<String, Value> {
    serde_json::from_value(json!({ "nowZone": null, "routines": routines, "rules": [] })).unwrap()
}

#[tokio::test]
async fn entries_and_watched_rules_come_into_another_account() {
    let hub = Hub::new().await;
    let entry = |tile: &str| json!({ "entries": [{ "widget": tile, "until": LATER }] });
    hub.does("anna", "PUT", "/api/now", entry("todo")).await;
    assert_eq!(hub.bens(file(&[]), false, None).await.unwrap(), Vec::<String>::new());
    let mut archive = hub.archive("anna").await;
    assert_eq!((archive["nowZone"]["updatedAt"].as_str(), &archive["rules"]), (Some(NOON), &json!([])));
    archive["rules"] = json!([rule("On", "plan"), rule("Off", "plan"), rule("Of others", "@ben/plan")]);
    let about = |archive| tilee_day::archive().read(archive, With::default()).unwrap().about(With::default(), Time(0)).is_content;
    assert!(about(archive.clone()) && about(file(&[rule("On", "plan")])) && !about(file(&[])));

    let left_out = hub.bens(archive.clone(), false, None).await.unwrap();
    assert_eq!((left_out, hub.entries("ben").await), (vec!["the rule \"Of others\" is left out: it reads a tile somebody shared".into()], vec![json!("todo")]));
    let says = |archive: &Map<String, Value>| archive["rules"].as_array().unwrap().iter().map(|rule| rule["rule"]["say"].clone()).collect::<Vec<_>>();
    let bens = hub.archive("ben").await;
    assert_eq!((says(&bens), &bens["rules"][1]), (vec![json!("On"), json!("Off")], &archive["rules"][1]));
    // A restore has all of them, once.
    assert_eq!(hub.bens(archive.clone(), true, None).await.unwrap(), Vec::<String>::new());
    assert_eq!(hub.archive("ben").await, archive);
    // They are watched from then on.
    let rules = hub.does("ben", "GET", "/api/rules", Value::Null).await["rules"].clone();
    assert_eq!(
        rules.as_array().unwrap().iter().map(|rule| (&rule["watched"], &rule["on"], &rule["result"]["why"])).collect::<Vec<_>>()[0],
        (&json!(true), &json!(true), &json!("version"))
    );
}

#[tokio::test]
async fn routines_come_back_as_they_were() {
    let hub = Hub::new().await;
    let sent = [routine(), tidying("Notes"), tidying("Notes too")];
    for _ in 0..2 {
        assert_eq!(hub.bens(routines(&sent), true, None).await.unwrap(), Vec::<String>::new());
    }
    let archive = hub.archive("ben").await;
    let is = archive["routines"].as_array().unwrap();
    assert_eq!(is.iter().map(|routine| &routine["tidies"]).collect::<Vec<_>>(), [&json!(false), &json!(true), &json!(false)]);
    let mut first = is[0].clone();
    assert_ne!(first["id"], "r_1");
    first["id"] = json!("r_1");
    assert_eq!(first, routine());
}

#[tokio::test]
async fn in_another_account_what_a_routine_may_is_asked_again() {
    let hub = Hub::new().await;
    let mut plain = tidying("Plain");
    for (name, value) in [("approved", json!(false)), ("internet", Value::Null), ("writes", json!([])), ("tell", json!([]))] {
        plain[name] = value;
    }
    assert_eq!(hub.bens(routines(&[routine(), plain]), false, None).await.unwrap(), ["the routine \"Water\" comes back as a proposal: allow it again"]);
    let is = hub.archive("ben").await["routines"][0].clone();
    let mut asks = routine();
    for (name, value) in [
        ("id", is["id"].clone()),
        ("approved", json!(false)),
        ("allowed", Value::Null),
        ("internet", Value::Null),
        ("writes", json!([])),
        ("wantsWrites", json!(["todo", "plan"])),
        ("onEvent", json!(false)),
        ("wantsOnEvent", json!(true)),
        ("tell", json!([])),
        ("wantsTell", json!(["telegram", "mail"])),
    ] {
        asks[name] = value;
    }
    assert_eq!(is, asks);
}

#[tokio::test]
async fn what_was_put_into_today_since_then_stays() {
    let hub = Hub::new().await;
    let entry = |tile: &str| json!({ "entries": [{ "widget": tile, "until": LATER }] });
    hub.does("anna", "PUT", "/api/now", entry("todo")).await;
    hub.passes(10);
    hub.does("ben", "PUT", "/api/now", entry("notes")).await;
    let archive = hub.archive("anna").await;
    hub.bens(archive.clone(), true, Some(hub.clock.now())).await.unwrap();
    assert_eq!(hub.entries("ben").await, ["notes"]);
    hub.passes(1);
    hub.bens(archive, true, Some(hub.clock.now())).await.unwrap();
    assert_eq!(hub.entries("ben").await, ["todo"]);
}

#[test]
fn what_no_hub_has_written_is_refused() {
    let why = |file: Map<String, Value>| tilee_day::archive().read(file, With::default()).err().unwrap();
    let with = |change: fn(&mut Value)| {
        let mut one = rule("On", "plan");
        change(&mut one);
        why(file(&[rule("On", "plan"), one]))
    };
    assert_eq!(with(|rule| _ = rule["tiles"].as_array_mut().unwrap().pop()), "rules.1: names other tiles than its rule reads");
    assert_eq!(with(|rule| rule["tiles"][0]["title"] = json!("a\nb")), "rules.1: a title or a name is none");
    assert_eq!(with(|rule| rule["tiles"][0]["version"] = json!(0)), "rules.1: a version is none");
    for change in
        [|rule: &mut Value| rule["watched"] = json!(true), |rule: &mut Value| rule["rule"]["then"] = json!("mail"), |rule: &mut Value| rule["tiles"][0]["by"] = json!("x")]
    {
        assert!(with(change).starts_with("rules.1."));
    }
    assert_eq!(why(file(&vec![rule("On", "plan"); 21])), "rules: more than 20");
    let entries = |text: &str| why(serde_json::from_value(json!({ "nowZone": { "entries": text, "updatedAt": NOON }, "routines": [], "rules": [] })).unwrap());
    assert_eq!([entries("["), entries(&" ".repeat(1024 * 1024 + 1))], ["nowZone.entries: not JSON", "nowZone.entries: longer than 1048576 bytes"]);

    let with = |name: &str, value: Value| {
        let mut one = routine();
        one[name] = value;
        why(routines(&[one])).replace(" (the routine \"Water\": change it on the page first)", "")
    };
    assert_eq!(with("schedule", json!({ "kind": "every", "minutes": 1 })), "routines.0.schedule.minutes: minutes must be at least 15");
    assert_eq!(with("allowed", json!({ "title": " " })), "routines.0.allowed.title: title must not be empty");
    assert_eq!(with("proposedRun", Value::Null), "routines.0: it has \"proposedRun\", which no export writes");
    assert_eq!(
        with("recentRuns", json!([{ "at": NOON, "run": "run_1", "by": "job", "ok": null, "note": null, "cost": 1 }])),
        "routines.0: it has \"cost\", which no export writes"
    );
    assert_eq!(with("lastRun", json!({ "at": NOON, "ok": null, "run": "" })), "routines.0: an id is none");
    assert_eq!(with("recentRuns", json!(vec![routine()["recentRuns"][0].clone(); 6])), "routines.0: it says more of its runs than is kept");
    let mut less = routine();
    less.as_object_mut().unwrap().remove("nextRun");
    assert_eq!(why(routines(&[less])), "routines.0: it has no \"nextRun\" (the routine \"Water\": change it on the page first)");
    assert!(why(routines(&[json!("Water")])).starts_with("routines.0: "));
    assert_eq!(why(routines(&[tidying("a"), tidying("a")])), "the routine \"a\" twice");
    let mut other = routine();
    other["id"] = json!("r_2");
    assert_eq!(why(routines(&[routine(), other])), "a routine of the widget \"todo\" twice");
    assert_eq!(why(routines(&vec![routine(); 21])), "routines: more than 20");
}

//! What must fit: who makes a rule, when it is looked at, and what its person reads of it.

use axum::body::Body;
use serde_json::{Value, json};
use tilee_boards::Reshared;

use crate::hub::{Hub, hears};

/// The run of Anna's assistant.
const RUN: &str = "br_chat";

/// Each entry of a tile's list has two people, in the next two weeks.
fn two_of(tile: &str) -> Value {
    json!({
        "say": "Two for each job", "each": { "tile": tile, "list": "jobs", "day": "day", "within": 14 },
        "must": { "atLeast": 2, "in": "who" }, "gap": "{title}: too few", "gaps": "{n} jobs: too few"
    })
}

/// Jobs on these days of December, each with a number of people.
fn jobs(days: &[(u8, usize)]) -> Value {
    let jobs: Vec<_> = days.iter().map(|(day, people)| json!({ "id": day, "title": format!("Job {day}"), "day": format!("2026-12-{day}"), "who": vec!["kim"; *people] })).collect();
    json!({ "jobs": jobs })
}

impl Hub {
    /// Anna's assistant proposes a rule, and she watches it; its path.
    async fn watches(&self, rule: Value) -> String {
        let (status, made) = self.asks(RUN, "POST", "/api/rules", json!({ "rule": rule })).await;
        assert_eq!(status, 201, "{made}");
        let path = format!("/api/rules/{}", made["id"].as_str().unwrap());
        self.does("anna", "PATCH", &path, json!({ "watch": true })).await;
        path
    }

    /// What Anna reads in Today.
    async fn reads(&self) -> Vec<String> {
        let there = |line: &Value| line["dismissed"].is_null() && line["later"].is_null();
        self.lines("anna").await.iter().filter(|line| there(line)).map(|line| line["text"].as_str().unwrap().to_owned()).collect()
    }

    async fn rules(&self, who: &str) -> Vec<Value> {
        self.does(who, "GET", "/api/rules", Value::Null).await["rules"].as_array().unwrap().clone()
    }
}

#[tokio::test]
async fn an_assistant_proposes_a_rule_and_only_the_person_has_it_watched() {
    let hub = Hub::new().await;
    hub.holds("anna", "todo", jobs(&[(25, 2), (28, 1), (30, 0)])).await;
    let mut page = hub.answers("anna", "GET", "/api/events", Body::empty()).await;
    let (status, made) = hub.asks(RUN, "POST", "/api/rules", json!({ "rule": two_of("todo") })).await;
    let gap = |day| json!({ "name": format!("Job {day}"), "day": format!("2026-12-{day}"), "text": format!("Job {day}: too few") });
    let wanted = json!({
        "id": made["id"], "rule": two_of("todo"), "watched": false, "on": true, "tiles": [{ "tile": "todo", "title": "todo" }],
        "result": { "can": true, "looked": 3, "count": 2, "gaps": [gap(28), gap(30)], "unread": 0 }, "proposedRun": "r1", "replaces": null
    });
    assert_eq!((status, &made), (201, &wanted));
    assert_eq!((hub.reads().await, hub.rules("anna").await, hub.rules("ben").await), (vec![], vec![wanted], vec![]));
    assert_eq!((hears(&hub, "anna", &mut page, "rules").await, hears(&hub, "anna", &mut page, "now").await), (1, 0));

    let path = format!("/api/rules/{}", made["id"].as_str().unwrap());
    for who in ["bw_anna", RUN, "br_builder", "ba_read"] {
        assert_eq!(hub.asks(who, "PATCH", &path, json!({ "watch": true })).await.0, 403, "{who}");
    }
    assert_eq!(hub.refuses("ben", "PATCH", &path, json!({ "watch": true })).await, "404 unknown_rule");
    assert_eq!(hub.refuses("anna", "POST", "/api/rules", json!({ "rule": two_of("todo") })).await, "403 assistant_only");
    for no in [json!({ "watch": false }), json!({ "on": true, "watch": true }), json!({}), json!("watch")] {
        assert_eq!(hub.refuses("anna", "PATCH", &path, no).await, "400 invalid_body");
    }
    assert_eq!(hub.does("anna", "PATCH", &path, json!({ "watch": true })).await["watched"], true);
    let line = json!({
        "widget": "todo", "text": "2 jobs: too few · 28 Dec, 30 Dec", "until": "2026-12-31T00:00:00.000Z", "due": "2026-12-28",
        "tomorrow": "2026-12-25T00:00:00.000Z", "rule": made["id"]
    });
    assert_eq!(hub.lines("anna").await, [line]);
}

#[tokio::test]
async fn it_is_looked_at_after_a_change_and_when_the_day_is_another() {
    let hub = Hub::new().await;
    hub.holds("anna", "todo", jobs(&[(28, 1), (30, 0)])).await;
    let path = hub.watches(two_of("todo")).await;
    hub.holds("anna", "todo", jobs(&[(28, 1), (30, 2)])).await;
    // Not at once: more may change.
    hub.passes_with_a_look(0).await;
    assert_eq!(hub.reads().await, ["2 jobs: too few · 28 Dec, 30 Dec"]);
    hub.passes_with_a_look(1).await;
    assert_eq!(hub.reads().await, ["Job 28: too few · 28 Dec"]);
    // Hidden, it stays away until something else does not fit.
    hub.does("anna", "POST", "/api/now-lines/dismiss", json!({ "widget": "todo", "text": "Job 28: too few · 28 Dec" })).await;
    assert_eq!(hub.reads().await, Vec::<String>::new());
    hub.holds("anna", "todo", jobs(&[(28, 1), (30, 1)])).await;
    hub.passes_with_a_look(1).await;
    assert_eq!(hub.reads().await, ["2 jobs: too few · 28 Dec, 30 Dec"]);
    let later = hub.does("anna", "POST", "/api/now-lines/later", json!({ "widget": "todo", "text": "2 jobs: too few · 28 Dec, 30 Dec" })).await;
    assert_eq!((later, hub.reads().await), (json!({ "until": "2026-12-25T00:00:00.000Z" }), vec![]));
    // On the 29th what was on the 28th is over.
    hub.passes_with_a_look(4 * 24 * 60 + 12 * 60).await;
    assert_eq!(hub.reads().await, ["Job 30: too few · 30 Dec"]);

    assert_eq!(hub.does("anna", "PATCH", &path, json!({ "on": false })).await["result"], Value::Null);
    assert_eq!(hub.reads().await, Vec::<String>::new());
    assert_eq!(hub.does("anna", "PATCH", &path, json!({ "on": true })).await["result"]["count"], 1);
    assert_eq!(hub.does("anna", "DELETE", &path, Value::Null).await, json!({}));
    assert_eq!((hub.reads().await, hub.rules("anna").await), (vec![], vec![]));
}

#[tokio::test]
async fn it_reads_what_somebody_shares_for_as_long_as_they_do_and_says_when_it_cannot() {
    let hub = Hub::new().await;
    hub.has_board("ben", &["todo", "away"]).await;
    hub.has_board("anna", &["todo", "@ben/away"]).await;
    hub.sql("INSERT INTO person_shares (owner_id, widget, person_id, access, shared_at) VALUES ('ben', 'away', 'anna', 'view', '2026-01-01T00:00:00.000Z')").await;
    hub.holds("ben", "away", jobs(&[(28, 1)])).await;
    let mut bens = hub.answers("ben", "GET", "/api/events", Body::empty()).await;
    hub.watches(two_of("@ben/away")).await;
    assert_eq!(hub.reads().await, ["Job 28: too few · 28 Dec"]);
    hub.holds("ben", "away", jobs(&[(28, 1), (30, 1)])).await;
    hub.passes_with_a_look(1).await;
    assert_eq!(hub.reads().await, ["2 jobs: too few · 28 Dec, 30 Dec"]);
    // Its owner hears of nothing.
    assert_eq!((hears(&hub, "ben", &mut bens, "rules").await, hub.lines("ben").await), (0, vec![]));

    hub.sql("DELETE FROM person_shares WHERE owner_id = 'ben'").await;
    // The line is gone with the right, whether anybody looked at the rule since or not.
    assert_eq!(hub.reads().await, Vec::<String>::new());
    hub.kit.tell(&Reshared { owner: "ben".into() });
    hub.passes_with_a_look(1).await;
    let cannot = json!({ "can": false, "why": "tile", "tile": "@ben/away", "name": "", "since": "2026-12-24T12:02:00.000Z" });
    let rules = hub.rules("anna").await;
    assert_eq!((&rules[0]["result"], &rules[0]["tiles"]), (&cannot, &json!([{ "tile": "@ben/away", "title": "away", "owner": "Ben" }])));
    let notices = hub.does("anna", "GET", "/api/notices", Value::Null).await["notices"].clone();
    let id = rules[0]["id"].as_str().unwrap();
    let notice = notices.as_array().unwrap().iter().find(|notice| notice["kind"] == "rule-unchecked").unwrap();
    assert_eq!(
        [&notice["key"], &notice["group"], &notice["rule"], &notice["tile"], &notice["why"]],
        [
            &json!(format!("rule-unchecked:{id}:2026-12-24T12:02:00.000Z")),
            &json!("problems"),
            &json!({ "id": id, "say": "Two for each job" }),
            &json!({ "widget": "@ben/away", "title": "away" }),
            &json!("tile")
        ]
    );
}

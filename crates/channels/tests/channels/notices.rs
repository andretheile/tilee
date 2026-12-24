//! The list behind the bell.

use serde_json::{Value, json};
use tilee_channels::{Channels, Notice};
use tilee_kit::Time;

use crate::hub::{Hub, MINUTE, NOW, World};

const DAY: i64 = 24 * 60 * MINUTE;

fn at(minutes: i64) -> Time {
    Time(NOW.0 - minutes * MINUTE)
}

async fn list(hub: &Hub) -> Value {
    hub.asks("anna", "GET", "/api/notices", Value::Null).await.1
}

fn keys(list: &Value) -> Vec<&str> {
    list["notices"].as_array().unwrap().iter().map(|notice| notice["key"].as_str().unwrap()).collect()
}

async fn marks(hub: &Hub, how: &str, body: Value) -> (u16, Value) {
    hub.asks("anna", "POST", &format!("/api/notices/{how}"), body).await
}

fn some() -> Vec<Notice> {
    vec![
        Notice::for_admins("admin-terms:x", &json!({ "kind": "admin-terms", "count": 2 })),
        Notice::news("job:1", &json!({ "kind": "job-done", "run": "1" })).at(at(5)),
        Notice::news("job:2", &json!({ "kind": "job-done", "run": "2" })).at(at(1)),
        Notice::problem("storage-over", &json!({ "kind": "storage-over" })),
        Notice::waiting("address", &json!({ "kind": "address" })),
        Notice::waiting("table:films", &json!({ "kind": "table-grant", "table": "films" })).at(at(9)),
    ]
}

#[tokio::test]
async fn it_has_what_waits_first_and_then_the_newest() {
    let (_world, hub) = World::with_people().await;
    *hub.listed.lock().unwrap() = some();
    let listed = list(&hub).await;
    assert_eq!(keys(&listed), ["table:films", "address", "storage-over", "job:2", "job:1", "admin-terms:x"]);
    assert_eq!((&listed["waiting"], &listed["pageDismissed"]), (&json!(2), &json!([])));
    assert_eq!(
        listed["notices"][0],
        json!({ "kind": "table-grant", "table": "films", "key": "table:films", "group": "waiting", "at": "2026-12-24T07:51:00.000Z", "dismissable": false })
    );
    assert_eq!(
        listed["notices"][3],
        json!({ "kind": "job-done", "run": "2", "key": "job:2", "group": "new", "at": "2026-12-24T07:59:00.000Z", "unread": true, "dismissable": true })
    );
    assert_eq!(listed["notices"][5]["at"], Value::Null);
    assert_eq!(keys(&hub.asks("bo", "GET", "/api/notices", Value::Null).await.1), Vec::<&str>::new());
}

#[tokio::test]
async fn a_person_sees_and_puts_away() {
    let (_world, hub) = World::with_people().await;
    *hub.listed.lock().unwrap() = some();
    let (_, seen) = marks(&hub, "seen", json!({ "keys": ["job:1", "table:films", "nothing"] })).await;
    assert_eq!((&seen["notices"][3]["unread"], &seen["notices"][4]["unread"]), (&json!(true), &json!(false)));

    assert_eq!(marks(&hub, "dismiss", json!({ "key": "table:films" })).await, (409, json!("not_dismissable")));
    assert_eq!(marks(&hub, "dismiss", json!({ "key": "admin-terms:x" })).await, (409, json!("not_dismissable")));
    assert_eq!(marks(&hub, "dismiss", json!({ "key": "nothing" })).await, (404, json!("unknown_notice")));
    let (_, left) = marks(&hub, "dismiss", json!({ "key": "address" })).await;
    assert_eq!((keys(&left), &left["waiting"]), (vec!["table:films", "storage-over", "job:2", "job:1", "admin-terms:x"], &json!(1)));
    let (_, left) = marks(&hub, "clear", json!({ "keys": ["table:films", "storage-over", "job:1", "page:x", "nothing"] })).await;
    assert_eq!((keys(&left), &left["pageDismissed"]), (vec!["table:films", "job:2", "admin-terms:x"], &json!(["page:x"])));

    // It was over, and happens again.
    hub.step(|_, everyone| Ok(Channels::is_over(everyone, "anna", "storage-over")?)).await.unwrap();
    assert!(keys(&list(&hub).await).contains(&"storage-over"));

    for wrong in [json!({ "keys": [""] }), json!({ "keys": ["x".repeat(201)] }), json!({ "keys": vec!["x"; 201] }), json!({ "key": "x" }), json!({})] {
        assert_eq!(marks(&hub, "seen", wrong).await, (400, json!("invalid_body")));
    }
}

#[tokio::test]
async fn what_was_put_away_is_forgotten_with_the_thing() {
    let (_world, hub) = World::with_people().await;
    *hub.listed.lock().unwrap() = some();
    marks(&hub, "clear", json!({ "keys": ["job:1", "address"] })).await;
    let of_page: Vec<String> = (0..120).map(|number| format!("page:{number:03}")).collect();
    let (_, left) = marks(&hub, "clear", json!({ "keys": of_page })).await;
    assert_eq!(left["pageDismissed"].as_array().unwrap().len(), 100, "the page's own are too many to be kept forever");

    hub.listed.lock().unwrap().remove(1);
    hub.kit.clock.move_by(31 * DAY);
    marks(&hub, "clear", json!({ "keys": ["job:2"] })).await;
    let kept = hub.step(|_, everyone| {
        Ok(everyone.db().query_one("SELECT group_concat(key) FROM (SELECT key FROM notice_seen WHERE key NOT LIKE 'page:%' ORDER BY key)", [], |row| row.get::<_, String>(0))?)
    });
    assert_eq!(kept.await.unwrap(), "address,job:2");
}

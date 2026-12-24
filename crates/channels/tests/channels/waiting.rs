//! What a person's devices are told of what waits for them.

use serde_json::{Value, json};
use tilee_channels::Notice;
use tilee_kit::live::{Event, Topic};
use tilee_stand_ins::Device;

use crate::hub::{Hub, MINUTE, World};

fn table(name: &str) -> Notice {
    Notice::waiting(format!("table:{name}"), &json!({ "kind": "table-grant", "table": name }))
}

fn question(id: &str) -> Notice {
    Notice::waiting(format!("ask:{id}:1"), &json!({ "kind": "ask", "ask": { "asker": "Bo", "text": "Rain?" }, "tile": { "widget": "@bo/garden", "title": "Garten" } }))
}

impl Hub {
    /// Has these wait for Anna, as her pages hear.
    async fn waits(&self, what: Vec<Notice>) {
        *self.listed.lock().unwrap() = what;
        self.kit.live.tell(&Topic::Account("anna".into()), &Event::changed("notices"));
        self.kit.work.settled().await;
    }
}

fn says(world: &World, phone: &Device) -> Vec<String> {
    world.shown_on(phone).into_iter().map(|[title, body, opens, badge]| format!("{title}: {body} {opens} ({badge})")).collect()
}

#[tokio::test]
async fn it_is_told_once_it_waited_a_while() {
    let (world, hub) = World::with_people().await;
    let phone = Device::new("phone");
    hub.allows("anna", &phone).await;
    hub.waits(vec![table("films")]).await;
    hub.later(MINUTE).await;
    hub.waits(vec![table("films"), question("a")]).await;
    assert_eq!(says(&world, &phone), Vec::<String>::new());
    hub.later(MINUTE).await;
    assert_eq!(says(&world, &phone), ["Mein Board: Der Assistent bittet, in die Tabelle films zu schreiben /settings/database (2)"]);
    hub.later(MINUTE).await;
    assert_eq!(says(&world, &phone)[1], "Garten: Bo fragt: Rain? /shared/bo/garden (2)");
    hub.later(MINUTE * 60).await;
    assert_eq!(says(&world, &phone).len(), 2, "nothing is told twice");

    // What is answered soon is never told, and what waits again is new.
    hub.waits(vec![table("books")]).await;
    hub.waits(vec![]).await;
    hub.later(MINUTE * 3).await;
    assert_eq!(says(&world, &phone).len(), 2);
    hub.waits(vec![table("films"), table("books"), question("b")]).await;
    hub.later(MINUTE * 2).await;
    assert_eq!(says(&world, &phone)[2..], ["Mein Board: 3 Dinge warten auf dich / (3)"]);

    // Nobody's phone rings for these.
    hub.waits(vec![Notice::waiting("shown:bo:1", &json!({ "kind": "shown-notes" })), Notice::news("job:1", &json!({ "kind": "job-done" }))]).await;
    hub.later(MINUTE * 3).await;
    assert_eq!(says(&world, &phone).len(), 3);
}

#[tokio::test]
async fn what_waits_already_is_no_news() {
    let (world, hub) = World::with_people().await;
    let phone = Device::new("phone");
    *hub.listed.lock().unwrap() = vec![table("films"), question("a")];
    let id = hub.allows("anna", &phone).await;
    hub.later(MINUTE * 3).await;
    assert_eq!(says(&world, &phone), Vec::<String>::new());

    // Each switch has its own.
    let set = |switches: Value| hub.asks("anna", "PATCH", "/api/channels/device", switches);
    set(json!({ "waits": false })).await;
    hub.waits(vec![table("films"), table("books"), question("a"), question("b")]).await;
    hub.later(MINUTE * 3).await;
    assert_eq!(says(&world, &phone), ["Garten: Bo fragt: Rain? /shared/bo/garden (4)"]);
    set(json!({ "waits": true, "asks": false })).await;
    hub.waits(vec![table("films"), table("books"), table("songs"), question("c")]).await;
    hub.later(MINUTE * 3).await;
    assert_eq!(says(&world, &phone)[1..], ["Mein Board: Der Assistent bittet, in die Tabelle songs zu schreiben /settings/database (4)"]);

    let notes = async || hub.step(|_, everyone| Ok(everyone.db().query_one("SELECT COUNT(*) FROM device_waits", [], |row| row.get::<_, i64>(0))?)).await.unwrap();
    assert_eq!(notes().await, 3);
    hub.asks("anna", "DELETE", &format!("/api/channels/device/{id}"), Value::Null).await;
    assert_eq!(notes().await, 0);
}

#[tokio::test]
async fn it_counts_towards_the_day() {
    let (world, hub) = World::with_people().await;
    let phone = Device::new("phone");
    hub.allows("anna", &phone).await;
    hub.sql("INSERT INTO channel_days VALUES ('anna', 'device', '2026-12-24', 40)".into()).await;
    hub.waits(vec![table("films")]).await;
    hub.later(MINUTE * 3).await;
    assert_eq!((says(&world, &phone).len(), hub.news()), (0, vec![]));
    assert!(hub.log().contains(&"device.waits-not-sent account=@anna why=\"the day's limit\"".to_owned()));
}

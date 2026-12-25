//! A tile from another server on somebody's board: what they see of it, how it follows its owner, and how it goes.

use std::time::Duration;

use serde_json::{Value, json};

use super::world::{THERE, Two, at, budget, stands};
use crate::hub::{HERE, page};

const NOTHING: Value = Value::Null;
const MINUTE: Duration = Duration::from_secs(60);
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

impl Two {
    /// What `budget` holds for somebody there.
    async fn holds(&self, who: &str) -> (u16, Value) {
        let answer = self.there.asks(who, "GET", &format!("/api/shared/anna@{HERE}/budget/data"), NOTHING).await;
        self.settles().await;
        answer
    }

    async fn writes(&self, left: i64) {
        self.here.does("anna", "PUT", "/api/data/budget", json!({ "left": left })).await;
        self.settles().await;
    }

    /// Ben's board once what looking at it had fetched is there.
    async fn board(&self) -> Value {
        self.there.board("ben").await;
        self.settles().await;
        self.there.board("ben").await
    }

    /// How many messages of a kind one of the servers was sent.
    fn said(&self, to: &str, what: &str) -> usize {
        self.network.asked(to).iter().filter(|said| *said == what).count()
    }
}

fn anna() -> Value {
    json!({ "handle": format!("anna@{HERE}"), "name": "Anna" })
}

#[tokio::test]
async fn it_is_there_to_look_at() {
    let two = Two::new().await;
    two.gives("budget").await;
    let board = two.there.board("ben").await;
    let tile = &board["widgets"][at("budget")];
    // Of what is behind the tile nothing left its server.
    let manifest = json!({ "version": 1, "title": "Budget", "de": { "title": "Haushalt" }, "description": "What is left", "size": { "w": 4, "h": 3 }, "dataVersion": 1 });
    let server = json!({ "name": HERE, "standing": "unproven" });
    let shared = json!({ "owner": anna(), "via": ["server"], "access": "view", "server": server });
    assert_eq!(tile, &json!({ "manifest": manifest, "revision": tile["revision"], "url": tile["url"], "shared": shared }));
    assert!(tile["url"].as_str().unwrap().contains("/s/"), "{tile}");

    let (status, holds) = two.holds("ben").await;
    assert_eq!((status, &holds), (200, &json!({ "data": { "left": 240 }, "updatedAt": holds["updatedAt"], "by": null })));
    let all = two.there.does("ben", "GET", "/api/shared", NOTHING).await;
    let mut listed = json!({
        "ref": at("budget"), "owner": anna(), "name": "budget", "manifest": manifest, "revision": tile["revision"], "url": all["widgets"][0]["url"], "via": ["server"], "access": "view", "server": server,
    });
    assert_eq!(all["widgets"], json!([listed]));
    // An agent hears of it too, and not where a page finds it.
    for more in ["url", "server"] {
        listed.as_object_mut().unwrap().remove(more);
    }
    assert_eq!(two.there.does("bw_ben", "GET", "/api/workspace/shared-with-me", NOTHING).await["widgets"], json!([listed]));

    let given = two.given().await;
    assert_eq!((stands(&given[0]), &given[0]["name"]), ("accepted".to_owned(), &json!("Ben")));
    // Nobody changes it from there, and nobody else there has it.
    let path = format!("/api/shared/anna@{HERE}/budget/data");
    assert_eq!(two.there.refuses("ben", "PUT", &path, json!({ "left": 0 })).await, "404 not_found");
    assert_eq!(two.holds("carl").await.0, 404);
    assert_eq!(two.there.refuses("ben", "GET", &format!("/api/shared/anna@{HERE}/plans/data"), NOTHING).await, "404 not_found");
    two.there.works_on("carl", [], &[&at("budget")]).await;
    let board = two.there.board("carl").await;
    assert_eq!((&board["widgets"], &board["ended"]), (&json!({}), &NOTHING));
}

#[tokio::test]
async fn it_follows_its_owner_while_somebody_looks() {
    let two = Two::new().await;
    two.gives("budget").await;
    let before = two.there.board("ben").await["widgets"][at("budget")]["revision"].clone();
    two.settles().await;
    two.told();

    two.writes(180).await;
    let [_, told] = two.told();
    let holds = two.holds("ben").await.1;
    assert_eq!(holds["data"], json!({ "left": 180 }));
    let event = |name: &str, says: &Value| vec![format!("ben: {name} {says}")];
    assert_eq!(told, event("shared-data", &json!({ "ref": at("budget"), "data": { "left": 180 }, "updatedAt": holds["updatedAt"], "by": null })));

    let mut other = budget();
    other["page"] = "<p>budget 2".into();
    two.here.publishes("anna", [("budget", other.clone()), ("plans", page("Plans"))]).await;
    two.settles().await;
    let [_, told] = two.told();
    let now = two.there.board("ben").await["widgets"][at("budget")]["revision"].clone();
    assert_ne!(now, before);
    assert_eq!(told, event("shared-widget", &json!({ "ref": at("budget"), "revision": now })));

    // What it is called comes with the board.
    other["title"] = "Money".into();
    two.here.publishes("anna", [("budget", other), ("plans", page("Plans"))]).await;
    two.settles().await;
    assert_eq!(two.told()[1], ["ben: shared"]);
    assert_eq!(two.there.board("ben").await["widgets"][at("budget")]["manifest"]["title"], "Money");
}

#[tokio::test]
async fn it_is_fetched_when_somebody_looks_and_not_before() {
    let two = Two::new().await;
    two.gives("budget").await;
    two.there.leaves("ben");
    let read = two.said(HERE, "read");
    for left in 1..=3 {
        two.writes(left).await;
    }
    // The other server is told once that there is something newer.
    assert_eq!((two.said(THERE, "changed"), two.said(HERE, "read")), (1, read));
    assert_eq!(two.holds("ben").await.1["data"], json!({ "left": 240 }));
    assert_eq!(two.holds("ben").await.1["data"], json!({ "left": 3 }));
    assert_eq!(two.said(HERE, "read"), read + 1);
    // Whoever looks later has the other server asked again.
    two.later(MINUTE * 2).await;
    assert_eq!(two.said(HERE, "read"), read + 1);
    two.board().await;
    assert_eq!(two.said(HERE, "read"), read + 2);
}

#[tokio::test]
async fn it_goes_at_once_when_its_owner_stops() {
    let two = Two::new().await;
    let share = two.gives("budget").await;
    two.here.does("anna", "DELETE", &format!("/api/other-servers/given/{share}"), NOTHING).await;
    two.settles().await;
    assert_eq!(two.told(), [vec!["anna: shares"], vec!["ben: notices", "ben: shared"]]);
    let board = two.there.board("ben").await;
    let was = json!({ "owner": anna(), "title": { "title": "Budget", "de": { "title": "Haushalt" } } });
    assert_eq!((&board["widgets"], &board["ended"]), (&json!({}), &json!({ at("budget"): was })));
    let problem = board["problems"].as_array().unwrap().iter().find(|problem| problem["file"] == "board.json").unwrap();
    assert!(problem["message"].as_str().unwrap().contains(&at("budget")), "{problem}");
    assert_eq!(two.holds("ben").await.0, 404);
    assert!(two.there.does("ben", "GET", "/api/shared", NOTHING).await["widgets"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn who_gave_it_back_is_not_told_that_it_ended() {
    let two = Two::new().await;
    let share = two.gives("budget").await;
    assert_eq!(stands(&two.answers("ben", &share, false).await.1), "ended left");
    assert_eq!(stands(&two.given().await[0]), "ended left");
    let board = two.there.board("ben").await;
    assert_eq!((&board["widgets"], &board["ended"]), (&json!({}), &NOTHING));
    // Given again, it is there again.
    two.gives("budget").await;
}

#[tokio::test]
async fn it_stays_while_the_other_server_hears_nothing() {
    let two = Two::new().await;
    let share = two.gives("budget").await;
    let was = two.network.set(THERE, None);
    let stopped = two.here.does("anna", "DELETE", &format!("/api/other-servers/given/{share}"), NOTHING).await;
    two.settles().await;
    assert_eq!((&two.given().await[0]["onItsWay"], stands(&stopped)), (&json!(true), "ended stopped".to_owned()));
    // Nobody looks there, and it can say nothing itself.
    assert_eq!(two.received("ben").await[0]["state"], "accepted");
    two.network.set(THERE, was);
    two.later(MINUTE).await;
    assert_eq!((stands(&two.received("ben").await[0]), &two.given().await[0]["onItsWay"]), ("ended stopped".to_owned(), &json!(false)));
}

#[tokio::test]
async fn it_is_shown_for_some_days_while_its_server_is_away() {
    let two = Two::new().await;
    two.gives("budget").await;
    let was = two.network.set(HERE, None);
    two.later(DAY * 6).await;
    assert!(two.board().await["widgets"][at("budget")].is_object());
    two.later(DAY).await;
    let board = two.board().await;
    let waits = json!({ "owner": anna(), "title": { "title": "Budget", "de": { "title": "Haushalt" } }, "waits": true });
    assert_eq!((&board["widgets"], &board["ended"]), (&json!({}), &json!({ at("budget"): waits })));
    let problem = board["problems"].as_array().unwrap().iter().find(|problem| problem["file"] == "board.json").unwrap();
    assert_eq!(problem["message"], format!("{} cannot be shown at the moment: the server it is from has not sent it", at("budget")));
    two.network.set(HERE, was);
    two.later(DAY).await;
    assert!(two.board().await["widgets"][at("budget")].is_object());
}

#[tokio::test]
async fn it_is_not_shown_while_its_owner_is_suspended() {
    let two = Two::new().await;
    two.gives("budget").await;
    two.here.suspends("anna", true).await;
    two.later(MINUTE * 2).await;
    let board = two.board().await;
    assert_eq!((&board["widgets"], &board["ended"][at("budget")]["waits"]), (&json!({}), &json!(true)));
    two.here.suspends("anna", false).await;
    two.later(MINUTE * 2).await;
    assert!(two.board().await["widgets"][at("budget")].is_object());
}

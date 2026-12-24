//! What the list behind the bell says of workspaces.

use serde_json::{Value, json};
use tilee_kit::secrets;
use tilee_workspaces::Why;

use crate::hub::{Hub, TIME, hub};
use crate::place::{Place, started};
use crate::provisioner::{Provisioner, failed, well};

impl Hub {
    /// The list of somebody who is signed in. Ben runs the server.
    async fn notices(&self, who: &str) -> Vec<Value> {
        self.sql(&format!(
            "INSERT OR IGNORE INTO sessions (hash, user_id, created_at, last_used_at) VALUES ('{}', '{who}', '{TIME}', '2099-01-01T00:00:00.000Z')",
            secrets::hash(who)
        ))
        .await;
        let (status, said) = self.person(who, "GET", "/api/notices", "").await;
        assert_eq!(status, 200);
        serde_json::from_str::<Value>(&said).unwrap()["notices"].as_array().unwrap().clone()
    }
}

fn is_away(mode: &str) -> Value {
    let key = format!("workspace-offline:{TIME}");
    json!({ "kind": "workspace-offline", "key": key, "group": "problems", "at": TIME, "lastSeen": TIME, "mode": mode, "dismissable": true })
}

#[tokio::test]
async fn one_that_is_away() {
    let hub = hub().await;
    assert_eq!(hub.notices("anna").await, [] as [Value; 0], "nobody has connected it yet");
    for (account, mode) in [("anna", "provisioned"), ("ben", "byo")] {
        let mut bell = hub.bell(Some(account)).await;
        let line = hub.connects(&format!("bw_{account}"), "").await.unwrap();
        // It is there, and it was never there before.
        for _ in 0..2 {
            bell.hears("notices").await;
        }
        assert_eq!(hub.notices(account).await, [] as [Value; 0]);
        drop(line);
        bell.hears("notices").await;
        hub.kit.clock.move_by(60_000);
        assert_eq!(hub.notices(account).await, [is_away(mode)]);
        hub.kit.clock.move_by(-60_000);
    }
    hub.sql("UPDATE users SET workspace_mode = 'hub'").await;
    assert_eq!(hub.notices("anna").await, [] as [Value; 0], "her board needs none any more");
}

#[tokio::test]
async fn one_that_sleeps_is_not_away_but_may_not_wake() {
    let mut place = Place::asleep().await;
    assert_eq!(place.hub.notices("anna").await, [] as [Value; 0]);
    let mut bell = place.hub.bell(Some("anna")).await;
    let needed = place.wakes("anna", Why::Chat);
    place.is_not_started("anna", "start_failed").await;
    assert!(!needed.await.unwrap());
    let since = place.hub.kit.clock.now();
    let trouble = json!({ "kind": "wake-failed", "key": format!("wake-failed:{since}"), "group": "problems", "at": since, "reason": "start", "dismissable": true });
    assert_eq!(place.hub.notices("anna").await, [trouble]);
    for _ in ["waking", "asleep"] {
        bell.hears("notices").await;
    }

    let needed = place.wakes("anna", Why::Page);
    // By then the hub has it that she is woken.
    let start = place.is_to_start("anna").await;
    assert_eq!(place.hub.notices("anna").await, [] as [Value; 0], "it is tried again");
    place.main.accepts(&start).await;
    place.main.reports(&start, started()).await;
    place.comes("anna").await;
    assert!(needed.await.unwrap());
    assert_eq!(place.hub.notices("anna").await, [] as [Value; 0]);
}

#[tokio::test]
async fn one_that_could_not_be_made_is_known_to_its_person_and_to_those_who_run_the_server() {
    let hub = hub().await;
    hub.sql("DELETE FROM workspace_tokens WHERE user_id = 'anna'").await;
    let mut provisioner = Provisioner::at(&hub, "main").await;
    let make = async || hub.change("anna", |workspaces, everyone, account| workspaces.make(everyone, account)).await.unwrap();
    make().await;
    let (mut hers, mut his) = (hub.bell(Some("anna")).await, hub.bell(None).await);
    provisioner.does(failed("image_missing")).await;
    hers.hears("notices").await;
    his.hears("notices").await;
    let trouble = json!({ "kind": "workspace-failed", "key": format!("workspace-failed:{TIME}"), "group": "problems", "at": null, "dismissable": true });
    assert_eq!(hub.notices("anna").await, [trouble]);
    let for_ben = json!({ "kind": "admin-workspace-failed", "key": "admin-workspace-failed:anna", "group": "admin", "at": TIME, "handle": "anna", "dismissable": false });
    assert_eq!(hub.notices("ben").await, [for_ben]);

    // What failed before counts no more, and neither does what somebody else's was who had the handle.
    make().await;
    assert_eq!((hub.notices("anna").await, hub.notices("ben").await), (vec![], vec![]));
    provisioner.does(failed("image_missing")).await;
    assert_eq!((hub.notices("anna").await.len(), hub.notices("ben").await.len()), (1, 1));
    hub.sql("UPDATE users SET created_at = '2026-06-02T00:00:00.000Z' WHERE id = 'anna'").await;
    assert_eq!((hub.notices("anna").await, hub.notices("ben").await), (vec![], vec![]));
    make().await;
    provisioner.does(well()).await;
}

#[tokio::test]
async fn one_that_has_to_be_removed_by_hand_is_for_those_who_run_the_server() {
    let hub = hub().await;
    hub.sql(&format!(
        "INSERT INTO workspace_removals (handle, deleted_at, since, until, reason) VALUES ('carl', '{TIME}', '{TIME}', '2026-06-08T12:00:00.000Z', 'no_provisioner')"
    ))
    .await;
    let waits = json!({ "kind": "admin-removal", "key": "admin-removal:carl", "group": "admin", "at": TIME, "handle": "carl", "deletedAt": TIME, "dismissable": false });
    assert_eq!((hub.notices("anna").await, hub.notices("ben").await), (vec![], vec![waits]));
    let mut bell = hub.bell(None).await;
    hub.change("ben", |workspaces, everyone, _| workspaces.removed_by_hand(everyone, "carl", "ben")).await.unwrap();
    bell.hears("notices").await;
    assert_eq!(hub.notices("ben").await, [] as [Value; 0]);
}

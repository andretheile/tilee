//! What becomes of the workspace of an account that is being deleted.

use axum::body::to_bytes;
use axum::response::IntoResponse as _;
use serde_json::{Value, json};
use tilee_kit::Deleted;
use tilee_workspaces::Workspaces;

use crate::hub::{Hub, TIME, hub, ok, refused};
use crate::provisioner::{Provisioner, failed};

const HOUR: i64 = 60 * 60;
const COMMAND: &str = "scripts/remove-workspace anna --delete-volumes --no-dump";

impl Hub {
    /// Begins to remove the workspace of an account that is being deleted.
    async fn leave(&self, account: &'static str) -> Option<String> {
        self.change(account, |workspaces, everyone, account| workspaces.leave(everyone, account)).await.unwrap()
    }

    /// In how many days Anna's workspace is gone.
    async fn left(&self, job: &str) -> Option<i64> {
        let (workspaces, job) = (self.workspaces.clone(), job.to_owned());
        self.kit.change_all(move |everyone| workspaces.left(everyone, "anna", &job, TIME.parse().unwrap())).await.unwrap()
    }

    async fn removals(&self) -> Value {
        json!(self.ask(|everyone| Workspaces::removals(everyone).unwrap()).await)
    }

    /// Ben, who runs the server, says that he removed Anna's workspace.
    async fn removed(&self) -> Result<(), Value> {
        let workspaces = self.workspaces.clone();
        let removed = self.kit.change_all(move |everyone| workspaces.removed_by_hand(everyone, "anna", "ben"));
        let Err(refusal) = removed.await else { return Ok(()) };
        Err(serde_json::from_slice(&to_bytes(refusal.into_response().into_body(), 1000).await.unwrap()).unwrap())
    }

    /// What is kept that has Anna's name in it, beside her account.
    async fn kept(&self) -> Vec<&'static str> {
        let tables = ["workspace_jobs", "workspace_tokens", "separate_users", "workspace_removals"];
        let kept = |table: &str| if table.ends_with("jobs") || table.ends_with("removals") { "handle = 'anna'" } else { "user_id = 'anna'" };
        self.ask(move |everyone| {
            let has = |table: &&str| everyone.db().prepare(&format!("SELECT 1 FROM {table} WHERE {}", kept(table))).unwrap().exists([]).unwrap();
            tables.into_iter().filter(has).collect()
        })
        .await
    }

    /// Her account is gone.
    async fn is_deleted(&self) {
        self.sql("DELETE FROM users WHERE id = 'anna'").await;
    }

    /// A machine that has Anna's workspace, and whose runner is there.
    async fn with_workspace() -> (Self, Provisioner) {
        let hub = hub().await;
        drop(hub.connects("bw_anna", "").await.unwrap());
        let provisioner = Provisioner::at(&hub, "main").await;
        provisioner.has(&["anna"], 8, "12g").await;
        hub.sql("INSERT INTO separate_users (user_id, marked_at) VALUES ('anna', '')").await;
        hub.news().await;
        (hub, provisioner)
    }
}

/// What a machine says of a workspace whose files it keeps for a while.
fn goes(at: &str) -> String {
    let anna = json!({ "handle": "anna", "running": false, "managed": true, "memory": 0, "deleteAt": at });
    json!({ "machine": "main", "workspaces": [anna], "capacity": { "maxWorkspaces": 8, "workspaces": 0, "memoryBudget": "12g", "memoryCommitted": 0 } }).to_string()
}

#[tokio::test]
async fn its_machine_removes_it_and_says_until_when_it_keeps_the_files() {
    let (hub, mut provisioner) = Hub::with_workspace().await;
    let runner = hub.connects("bw_anna", "").await.unwrap();
    let job = hub.leave("anna").await.unwrap();
    assert!(runner.ends().await && hub.connects("bw_anna", "").await.is_err());
    assert_eq!(hub.kept().await, ["workspace_jobs"]);
    let remove = provisioner.job().await;
    assert_eq!(remove, json!({ "id": job, "type": "remove", "handle": "anna" }));
    assert_eq!((hub.leave("anna").await.as_deref(), hub.left(&job).await), (Some(&*job), None));
    assert!(provisioner.is_idle().await);
    provisioner.accepts(&remove).await;
    hub.is_deleted().await;
    assert_eq!(provisioner.reports(&remove, json!({ "done": true, "ok": true, "message": "Removed." })).await, ok());
    // What it listed before does not count.
    assert_eq!(hub.left(&job).await, None);
    hub.kit.clock.move_by(1000);
    assert_eq!(provisioner.says("PUT", crate::provisioner::INVENTORY, goes("2026-06-05T12:00:01.000Z")).await, ok());
    assert_eq!((hub.left(&job).await, hub.kept().await), (Some(5), vec![]), "begun days count");
    assert_eq!(hub.left(&job).await, Some(7), "asked again");
    assert_eq!((hub.removals().await, hub.mails().await.len()), (json!([]), 0));
}

#[tokio::test]
async fn the_day_may_only_stand_in_what_it_said_of_the_job() {
    for (message, days) in [("Kept a, b; they are deleted on 2026-06-02T00:00:00.000Z (board-provisioner keep anna keeps them).", 1), ("Removed.", 7), ("deleted on Monday", 7)] {
        let (hub, mut provisioner) = Hub::with_workspace().await;
        let job = hub.leave("anna").await.unwrap();
        provisioner.does(json!({ "done": true, "ok": true, "message": message })).await;
        provisioner.has(&[], 8, "12g").await;
        assert_eq!(hub.left(&job).await, None);
        hub.passes(10 * 60).await;
        assert_eq!(hub.left(&job).await, Some(days), "{message}");
    }
}

#[tokio::test]
async fn what_goes_on_is_waited_for_and_what_nobody_began_is_not_done() {
    let hub = hub().await;
    hub.sql("DELETE FROM workspace_tokens WHERE user_id = 'anna'").await;
    let make = async || hub.change("anna", |workspaces, everyone, account| workspaces.make(everyone, account)).await.unwrap();
    // Nobody has begun.
    make().await;
    assert_eq!((hub.leave("anna").await.as_deref(), hub.left("none").await, hub.kept().await), (Some("none"), Some(0), vec![]));

    let mut provisioner = Provisioner::at(&hub, "main").await;
    provisioner.has(&[], 1, "12g").await;
    let mut other = Provisioner::at(&hub, "other").await;
    other.has(&[], 0, "12g").await;
    make().await;
    let create = provisioner.job().await;
    provisioner.accepts(&create).await;
    assert_eq!(hub.leave("anna").await, None);
    // It would be tried again after this, but some of it is there now.
    provisioner.reports(&create, failed("start_failed")).await;
    provisioner.has(&[], 0, "12g").await;
    other.has(&[], 8, "12g").await;
    let job = hub.leave("anna").await.unwrap();
    assert_eq!(provisioner.job().await, json!({ "id": job, "type": "remove", "handle": "anna" }), "where some of it is");
    assert!(other.is_idle().await);
}

#[tokio::test]
async fn a_workspace_of_their_own_only_loses_its_token() {
    let hub = hub().await;
    let mut provisioner = Provisioner::at(&hub, "main").await;
    let runner = hub.connects("bw_ben", "").await.unwrap();
    assert_eq!(hub.leave("ben").await.as_deref(), Some("none"));
    assert!(runner.ends().await && provisioner.is_idle().await);
    assert_eq!(hub.left("none").await, Some(0));
}

#[tokio::test]
async fn nothing_stays_of_the_workspace_that_they_had_before_one_of_their_own() {
    let (hub, mut provisioner) = Hub::with_workspace().await;
    hub.change("anna", |workspaces, everyone, account| workspaces.make(everyone, account)).await.unwrap();
    provisioner.does(json!({ "done": true, "ok": true, "message": "Made." })).await;
    hub.sql("UPDATE users SET workspace_mode = 'byo' WHERE id = 'anna'").await;
    assert!(hub.kept().await.contains(&"workspace_jobs"));
    assert_eq!((hub.leave("anna").await.as_deref(), hub.kept().await), (Some("none"), vec![]));
    assert!(provisioner.is_idle().await);
}

#[tokio::test]
async fn whoever_holds_the_workspace_holds_it_until_the_account_is_deleted() {
    let (hub, _provisioner) = Hub::with_workspace().await;
    for account in ["anna", "ben"] {
        assert_eq!(hub.admin(&["hold", account, "--owner", "the-export-of-both"]).await.code, 0);
    }
    let held = || ["anna", "ben"].map(|account| hub.kit.settings.data_dir.join(format!("holds/{account}.json")).exists());
    hub.leave("anna").await;
    assert_eq!(held(), [true, true]);
    hub.is_deleted().await;
    hub.kit.tell(&Deleted { account: "anna".into() });
    hub.kit.work.settled().await;
    assert_eq!(held(), [false, true]);
}

#[tokio::test]
async fn whoever_runs_the_server_removes_what_no_machine_does() {
    let (hub, mut provisioner) = Hub::with_workspace().await;
    assert_eq!(hub.removed().await.unwrap_err()["error"]["code"], "unknown_removal");
    let job = hub.leave("anna").await.unwrap();
    provisioner.does(failed("invalid_job")).await;
    hub.is_deleted().await;
    hub.news().await;
    hub.kit.clock.move_by(HOUR * 1000);
    assert_eq!((hub.left(&job).await, hub.kept().await), (Some(7), vec!["workspace_removals"]));
    let waits =
        json!([{ "handle": "anna", "deletedAt": TIME, "since": "2026-06-01T13:00:00.000Z", "until": "2026-06-08T12:00:00.000Z", "reason": "invalid_job", "command": COMMAND }]);
    assert_eq!((hub.removals().await, hub.news().await), (waits, vec!["other removals".to_owned()]));
    hub.logs(&format!("account.workspace-waits account=@anna reason=invalid_job until=2026-06-08 command=\"{COMMAND}\"")).await;
    let [[to, subject, text]] = hub.mails().await.try_into().unwrap();
    assert_eq!((&*to, &*subject), ("ops@example.org", "Tilee: remove the workspace of the deleted account @anna"));
    assert!(text.contains("(invalid_job)") && text.contains("by 2026-06-08.") && text.contains(&format!("On the server: {COMMAND}")), "{text}");

    // Not on their word while a machine says otherwise.
    let listed = async || {
        let refusal = hub.removed().await.unwrap_err();
        assert_eq!((&refusal["error"]["code"], &refusal["machine"], &refusal["reportedAt"]), (&json!("workspace_still_listed"), &json!("main"), &json!(TIME)));
        (refusal["connected"].clone(), refusal["command"].clone())
    };
    assert_eq!(listed().await, (json!(true), json!(null)));
    provisioner.leaves(&hub).await;
    assert_eq!(listed().await, (json!(false), json!("forget-inventory main")));
    assert_eq!(hub.admin(&["forget-inventory", "main"]).await.code, 0);
    hub.passes(5).await;
    assert!(hub.removed().await.is_ok());
    hub.logs("account.workspace-removed account=@anna by=@ben").await;
    assert_eq!((hub.removals().await, hub.news().await, hub.kept().await), (json!([]), vec!["other removals".to_owned()], vec![]));
    assert_eq!(hub.removed().await.unwrap_err()["error"]["code"], "unknown_removal");
}

#[tokio::test]
async fn a_machine_that_is_away_may_still_do_it_later() {
    for has_removed in [true, false] {
        let (hub, mut provisioner) = Hub::with_workspace().await;
        provisioner.leaves(&hub).await;
        let job = hub.leave("anna").await.unwrap();
        hub.is_deleted().await;
        hub.passes(HOUR - 1).await;
        assert_eq!(hub.left(&job).await, None);
        hub.passes(1).await;
        assert_eq!((hub.left(&job).await, hub.removals().await[0]["reason"].clone()), (Some(7), json!("no_provisioner")));
        assert_eq!((hub.left(&job).await, hub.mails().await.len()), (Some(7), 1), "asked again");
        hub.news().await;
        provisioner.connects(&hub).await;
        let done = if has_removed { json!({ "done": true, "ok": true, "message": "Removed." }) } else { failed("docker_error") };
        assert_eq!(provisioner.does(done).await["id"], job);
        if has_removed {
            hub.logs("account.workspace-removed account=@anna by=\"its machine, after all\"").await;
            assert_eq!((hub.news().await, hub.kept().await), (vec!["other removals".to_owned()], vec![]));
        } else {
            hub.logs("account.remove-failed account=@anna code=docker_error").await;
            assert_eq!((hub.news().await, hub.kept().await), (vec![], vec!["workspace_removals"]));
        }
    }
}

#[tokio::test]
async fn whoever_runs_the_server_may_be_faster_than_its_machine() {
    let (hub, mut provisioner) = Hub::with_workspace().await;
    let job = hub.leave("anna").await.unwrap();
    let remove = provisioner.job().await;
    provisioner.accepts(&remove).await;
    provisioner.has(&[], 8, "12g").await;
    hub.kit.clock.move_by(HOUR * 1000);
    assert_eq!(hub.left(&job).await, Some(7));
    assert!(hub.removed().await.is_ok());
    assert_eq!(hub.kept().await, Vec::<&str>::new());
    assert_eq!(provisioner.reports(&remove, failed("docker_error")).await, refused(404, "unknown_job"));
}

#[tokio::test]
async fn a_server_without_machines_asks_for_every_workspace_that_was_there() {
    let hub = hub().await.again_with(&[("PROVISIONER_SOCKET", "")]).await;
    assert_eq!(hub.leave("anna").await.as_deref(), Some("none"), "it never came");
    hub.sql("INSERT INTO workspace_state (user_id, last_seen_at) VALUES ('anna', '2026-05-01T12:00:00.000Z')").await;
    assert_eq!(hub.leave("anna").await.as_deref(), Some("no_provisioner"));
    assert_eq!((hub.left("no_provisioner").await, hub.removals().await[0]["reason"].clone()), (Some(7), json!("no_provisioner")));
}

#[tokio::test]
async fn it_is_neither_stopped_nor_started_meanwhile() {
    let (hub, mut provisioner) = Hub::with_workspace().await;
    hub.passes(HOUR).await;
    provisioner.lists(&[("anna", false, true)]).await;
    assert_eq!(hub.status("anna").await["sleep"]["state"], "asleep");
    hub.sql("INSERT INTO account_deletions (user_id, handle, kind, workspace, by_whom, started_at, step, step_at) VALUES ('anna', 'anna', 'person', 'provisioned', 'person', '', 'marked', '')")
        .await;
    assert!(!hub.workspaces.wake("anna", tilee_workspaces::Why::Retry).await);
    hub.passes(HOUR).await;
    assert!(provisioner.is_idle().await);
}

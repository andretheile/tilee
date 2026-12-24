//! What an operator has done about workspaces on the server itself.

use crate::hub::{TIME, hub};

#[tokio::test]
async fn jobs_and_machines_are_listed() {
    let hub = hub().await;
    let none = ["Open jobs:", "  No job is open.", "The last 20 that ended:", "  No job has ended yet.", "No provisioner has a token yet: provisioner-token"];
    assert_eq!(hub.admin(&["jobs"]).await.out, none);
    hub.sql(&format!(
        "INSERT INTO workspace_jobs (id, handle, type, state, created_at, updated_at, step, code, message, attempts, held_until, machine, ready_at) VALUES
           ('pj_1', 'anna', 'create', 'queued', '{TIME}', '{TIME}', NULL, 'docker_error', 'it\u{1b}[2J broke', 1, '2026-06-01T12:01:00.000Z', 'main', NULL),
           ('pj_2', 'ben', 'stop', 'held', '{TIME}', '{TIME}', NULL, NULL, NULL, 0, NULL, 'main', NULL),
           ('pj_3', 'carl', 'create', 'done', '{TIME}', '{TIME}', 'start', NULL, '', 0, NULL, 'main', NULL),
           ('pj_4', 'dora', 'create', 'done', '{TIME}', '2026-06-01T12:00:01.000Z', 'start', NULL, NULL, 0, NULL, 'main', '{TIME}');"
    ))
    .await;
    hub.admin(&["provisioner-token"]).await;
    hub.admin(&["provisioner-token", "second"]).await;
    let said = r#"{"capacity":{"workspaces":2,"maxWorkspaces":8,"memoryCommitted":"3g","memoryBudget":"12g"}}"#;
    hub.sql(&format!("UPDATE provisioners SET inventory = '{said}', reported_at = '{TIME}' WHERE machine = 'main'")).await;
    let listed = "Open jobs:
  ID    TYPE    HANDLE  STATE                              STEP  CODE          FAILED  SINCE                 MACHINE
  pj_1  create  anna    queued until 2026-06-01 12:01:00Z  -     docker_error  1       2026-06-01 12:00:00Z  main
      it [2J broke
  pj_2  stop    ben     held until released                -     -             0       2026-06-01 12:00:00Z  main
The last 20 that ended:
  ID    TYPE    HANDLE  STATE                         STEP   CODE  FAILED  SINCE                 MACHINE
  pj_4  create  dora    done, ready                   start  -     0       2026-06-01 12:00:01Z  main
  pj_3  create  carl    done, waiting for its runner  start  -     0       2026-06-01 12:00:00Z  main
Provisioner main: token made 2026-06-01 12:00:00Z, last inventory 2026-06-01 12:00:00Z: 2 of 8 workspaces, memory 3g of 12g
Provisioner second: token made 2026-06-01 12:00:00Z, last inventory never";
    assert_eq!(hub.admin(&["jobs"]).await.out.join("\n"), listed);
}

#[tokio::test]
async fn a_machine_gets_its_token_once() {
    let hub = hub().await;
    let made = hub.admin(&["provisioner-token"]).await;
    assert!(made.code == 0 && made.out.len() == 1 && made.out[0].starts_with("bp_") && made.err[0].starts_with("New provisioner token for the machine \"main\"."), "{made:?}");
    for wrong in ["Main", "-main", &"m".repeat(41), "a b"] {
        let refused = hub.admin(&["provisioner-token", wrong]).await;
        assert!(refused.code == 2 && refused.err[0].contains("is not a machine's name"), "{refused:?}");
    }
    let refused = hub.admin(&["provisioner-token", "one", "two"]).await;
    assert!(refused.code == 2 && refused.err[0].starts_with("it is given as: provisioner-token [<machine>]"), "{refused:?}");
}

#[tokio::test]
async fn what_a_machine_said_is_forgotten_once_it_is_gone() {
    let hub = hub().await;
    let forget = async |name: &str| hub.admin(&["forget-inventory", name]).await.err.remove(0);
    assert_eq!(forget("main").await, "Failed: no provisioner of the machine \"main\" has a token here (see: jobs)");
    hub.admin(&["provisioner-token"]).await;
    assert_eq!(forget("main").await, "Failed: the machine \"main\" holds no inventory: nothing to forget");
    hub.sql(&format!(r#"UPDATE provisioners SET inventory = '{{"workspaces":[{{}}]}}', reported_at = '{TIME}'"#)).await;
    let why = "Failed: the provisioner of the machine \"main\" reported 2026-06-01 12:00:00Z, so it counts as connected: stop it first, and try again once 15 minutes have passed \
               without a report";
    assert_eq!(forget("main").await, why);
    hub.kit.clock.move_by(15 * 60_000);
    let forgot = forget("main").await;
    assert!(forgot.starts_with("Forgot the last inventory of the machine \"main\" (reported 2026-06-01 12:00:00Z, 1 workspace)."), "{forgot}");
}

#[tokio::test]
async fn a_workspace_gets_another_token_and_loses_it() {
    let hub = hub().await;
    let runner = hub.connects("bw_ben", "").await.unwrap();
    let made = hub.admin(&["workspace-token", "@Ben"]).await;
    assert_eq!((made.code, made.out.len(), made.err.len()), (0, 1, 4), "{made:?}");
    // As the hub does every other second.
    hub.kit.end_those_who_may_not(None).await;
    assert!(runner.ends().await);
    let _runner = hub.connects(&made.out[0], "").await.unwrap();
    assert_eq!(hub.status("ben").await["ownMachine"], serde_json::Value::Null, "the server runs it now");
    assert_eq!(hub.admin(&["revoke-token", "ben"]).await.err, ["Revoked the workspace token of \"ben\". A connected runner is disconnected within a few seconds."]);
    assert_eq!(hub.admin(&["revoke-token", "ben"]).await.err, ["\"ben\" has no workspace token; nothing to revoke."]);
    assert_eq!(hub.connects(&made.out[0], "").await.err(), Some(401));
}

#[tokio::test]
async fn a_workspace_is_marked_as_one_with_separate_users() {
    let hub = hub().await;
    let marks = async |words: &[&str]| {
        let printed = hub.admin(&[&["separate-users"], words].concat()).await;
        (printed.code, printed.out.into_iter().chain(printed.err).next().unwrap())
    };
    assert_eq!(marks(&[]).await, (0, "No workspace is marked as running with separate users.".to_owned()));
    assert_eq!(marks(&["anna", "on"]).await.0, 0);
    assert_eq!(marks(&["anna", "on"]).await, (0, "The workspace of \"anna\" was marked already.".to_owned()));
    assert_eq!(marks(&[]).await, (0, "anna  2026-06-01 12:00:00Z".to_owned()));
    assert_eq!(marks(&["anna", "off"]).await, (0, "Took the mark away from the workspace of \"anna\": it offers no secrets, Connect or Check.".to_owned()));
    assert_eq!(marks(&["anna", "off"]).await, (0, "The workspace of \"anna\" was not marked.".to_owned()));
    assert_eq!((marks(&["anna", "maybe"]).await.0, marks(&["emil", "on"]).await), (2, (1, "Failed: there is no user \"emil\"".to_owned())));
}

#[tokio::test]
async fn a_workspace_is_made_again_only_after_it_failed() {
    let hub = hub().await;
    let refused = hub.admin(&["provision", "anna"]).await;
    let why = "Failed: the last try to make the workspace of \"anna\" has not failed: it is still going, it ended well, or there was none (see: jobs)";
    assert_eq!((refused.code, refused.err), (1, vec![why.to_owned()]));
    let failed = format!("INSERT INTO workspace_jobs (id, handle, type, state, created_at, updated_at) VALUES ('pj_1', 'anna', 'create', 'failed', '{TIME}', '{TIME}')");
    hub.sql(&failed).await;
    let queued = hub.admin(&["provision", "anna"]).await;
    assert!(queued.code == 0 && queued.out[0].starts_with("pj_") && queued.err[0].starts_with("Queued the workspace of \"anna\" again."), "{queued:?}");
}

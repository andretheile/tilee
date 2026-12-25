//! What an operator has done about workspaces on the server itself.

use std::os::unix::fs::PermissionsExt as _;

use serde_json::json;
use tilee_workspaces::{When, Why};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::UnixStream;

use crate::hub::{TIME, hub};
use crate::place::{MINUTE, Place, stopped};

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
    hub.news().await;
    let made = hub.admin(&["workspace-token", "@Ben"]).await;
    assert_eq!(hub.news().await, ["ben trusted"], "the running hub hears of it");
    assert_eq!((made.code, made.out.len(), made.err.len()), (0, 1, 4), "{made:?}");
    // As the hub does every other second.
    hub.kit.end_those_who_may_not(None).await;
    assert!(runner.ends().await);
    let _runner = hub.connects(&made.out[0], "").await.unwrap();
    assert_eq!(hub.status("ben").await["ownMachine"], serde_json::Value::Null, "the server runs it now");
    hub.news().await;
    // It was not believed any more, so that is no news.
    assert_eq!(hub.admin(&["revoke-token", "ben"]).await.err, ["Revoked the workspace token of \"ben\". A connected runner is disconnected within a few seconds."]);
    assert_eq!(hub.admin(&["revoke-token", "ben"]).await.err, ["\"ben\" has no workspace token; nothing to revoke."]);
    assert_eq!(hub.news().await, [""; 0]);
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
    hub.news().await;
    assert_eq!(marks(&["anna", "on"]).await.0, 0);
    assert_eq!(hub.news().await, ["anna trusted"], "the running hub hears of it");
    assert_eq!(marks(&["anna", "on"]).await, (0, "The workspace of \"anna\" was marked already.".to_owned()));
    assert_eq!(hub.news().await, [""; 0]);
    assert_eq!(hub.admin(&["revoke-token", "anna"]).await.code, 0);
    assert_eq!(hub.news().await, ["anna trusted"], "nobody is believed without a token");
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

#[tokio::test]
async fn a_workspace_that_is_held_is_neither_started_nor_stopped() {
    let hold = async |place: &Place, more: &[&str]| place.hub.admin(&[&["hold", "anna"], more].concat()).await;
    let mut place = Place::with(&["anna"]).await;
    let owner = ["--owner", "the-export-of-anna"];
    let is_held = "is held while its archive is written (scripts/export-workspace), until 2026-06-01T12:10:00.000Z unless that ends sooner";
    assert_eq!(
        hold(&place, &owner).await.out,
        ["Held the workspace of \"anna\" until 2026-06-01T12:10:00.000Z: the hub neither starts nor stops it, gives the provisioner no job for it, and the scripts that would \
          change it refuse."]
    );
    // Whoever has it renews it and says how it is, and nobody else.
    assert_eq!(hold(&place, &["--check", "--owner", "the-export-of-anna"]).await.out, ["Held by you until 2026-06-01T12:10:00.000Z."]);
    let other = ["--owner", "somebody-else-at-it"];
    let checked = hold(&place, &["--check"]).await;
    assert_eq!((checked.code, checked.err), (3, vec![format!("the workspace of \"anna\" is not to be touched now: it {is_held}")]));
    let taken = hold(&place, &other).await;
    assert_eq!((taken.code, taken.err), (3, vec![format!("the workspace of \"anna\" is held already: it {is_held}")]));
    assert_eq!(hold(&place, &["--release", "--owner", "somebody-else-at-it"]).await.out, ["The workspace of \"anna\" was not held by you."]);
    assert_eq!(hold(&place, &["--renew", "--minutes", "60", "--owner", "the-export-of-anna"]).await.code, 0);
    place.idles().await;
    assert!(place.is_not_asked("anna").await);
    assert_eq!(hold(&place, &["--release"]).await.out, ["Released the workspace of \"anna\"."]);
    assert_eq!(hold(&place, &["--release"]).await.out, ["The workspace of \"anna\" was not held."]);
    let gone = hold(&place, &["--renew", "--owner", "the-export-of-anna"]).await;
    assert_eq!((gone.code, gone.err), (3, vec!["the workspace of \"anna\" is not held by you any more (released, or ended); not renewed".to_owned()]));

    place.hub.passes(0).await;
    let stop = place.may_stop("anna").await;
    let id = stop["id"].as_str().unwrap();
    let busy = hold(&place, &owner).await;
    assert_eq!((busy.code, busy.err), (1, vec![format!("Failed: a stop of the provisioner is under way for \"anna\" (sent); try again when it has ended")]), "{id}");
    place.main.accepts(&stop).await;
    place.leaves("anna").await;
    place.main.reports(&stop, stopped()).await;

    assert_eq!(hold(&place, &["--why", "import", "--owner", "the-export-of-anna"]).await.code, 0);
    let page = place.opens("anna").await;
    let awake = place.hub.admin(&["wake", "anna"]).await;
    assert_eq!((awake.code, awake.out[0].starts_with("not awake: it is held while its archive is read (scripts/import-workspace), until ")), (3, true), "{:?}", awake.out);
    place.hub.passes(MINUTE).await;
    assert_eq!((place.is("anna").await, place.main.is_idle().await), ("asleep, start".to_owned(), true));
    assert_eq!(hold(&place, &["--release"]).await.code, 0);
    place.closes(page).await;
    let _page = place.opens("anna").await;
    place.is_started("anna").await;
}

#[tokio::test]
async fn how_a_hold_is_asked_for() {
    let place = Place::with(&[]).await;
    let nobody = "No workspace has slept yet (or the server has no sleeping: PROVISIONER_SOCKET, SLEEP_AFTER, the provisioner's PROVISION_SLEEP).";
    assert_eq!(place.hub.admin(&["workspaces"]).await.out, [nobody]);
    let refuses = async |more: &[&str]| {
        let said = place.hub.admin(&[&["hold"], more].concat()).await;
        assert!(said.code != 0 && said.out.is_empty());
        said.err[0].clone()
    };
    for (more, why) in [
        (&["anna"][..], "it needs --owner <word>"),
        (&["anna", "--owner", "short"], "the owner of a hold is 16 to 64 letters, digits, - and _"),
        (&["anna", "--owner", "../../etc/passwd-and"], "the owner of a hold is 16 to 64 letters, digits, - and _"),
        (&["anna", "--owner", "the-export-of-anna", "--why", "fun"], "--why is export or import"),
        (&["anna", "--owner", "the-export-of-anna", "--minutes", "61"], "--minutes is more than 0 and at most 60"),
        (&["anna", "--owner", "the-export-of-anna", "--minutes", "0"], "--minutes is more than 0 and at most 60"),
        (&["emil", "--owner", "the-export-of-anna"], "emil"),
    ] {
        let said = refuses(more).await;
        assert!(said.contains(why), "{said}");
    }
    for asks in ["--check", "--release"] {
        assert_eq!(place.hub.admin(&["hold", "emil", asks]).await.code, 0, "nobody of that name is held");
    }
}

#[tokio::test]
async fn an_operator_puts_them_to_sleep_and_wakes_them() {
    let mut place = Place::with(&["anna", "carl"]).await;
    let page = place.opens("anna").await;
    let said = place.hub.admin(&["sleep", "anna"]).await;
    assert_eq!(
        (said.code, said.out, said.err),
        (3, vec!["not asleep: a page of the account is open".to_owned()], vec!["Asked the running hub to put the workspace of anna to sleep.".to_owned()])
    );
    place.closes(page).await;
    place.hub.person("anna", "PATCH", "/api/account", r#"{"sleep":false}"#).await;
    let off = "not asleep: its account switched sleeping off (sleep anna --anyway puts it to sleep all the same)";
    assert_eq!(place.hub.admin(&["sleep", "anna"]).await.out, [off]);

    // It is asked at once, however short it was used for nothing.
    let hub = place.hub.operator();
    let slept = tokio::spawn(async move { hub.admin(&["sleep", "anna", "--anyway"]).await });
    place.is_stopped("anna").await;
    let slept = slept.await.unwrap();
    assert_eq!((slept.code, slept.out), (0, vec!["asleep".to_owned()]));
    assert_eq!(place.hub.admin(&["sleep", "anna"]).await.out, ["asleep"]);
    let listed = [
        "anna                 asleep          since 2026-06-01 12:00:00Z  never woken; 0 wakes in the last day; sleeping switched off by its account",
        "carl                 awake           since 2026-06-01 12:00:00Z  never woken; 0 wakes in the last day",
    ];
    assert_eq!(place.hub.admin(&["workspaces"]).await.out, listed);

    let hub = place.hub.operator();
    let woke = tokio::spawn(async move { hub.admin(&["wake", "anna"]).await });
    place.is_not_started("anna", "start_failed").await;
    let woke = woke.await.unwrap();
    assert_eq!((woke.code, woke.out), (3, vec!["not awake: the provisioner's start failed (start_failed)".to_owned()]));
    assert_eq!(
        place.hub.admin(&["workspaces"]).await.out[0].split_once("Z  ").unwrap().1,
        "woke for admin at 2026-06-01 12:00:00Z; 1 wake in the last day; last wake failed (start), sleeping switched off by its account"
    );
    let hub = place.hub.operator();
    let woke = tokio::spawn(async move { hub.admin(&["wake", "anna"]).await });
    place.is_started("anna").await;
    let woke = woke.await.unwrap();
    assert_eq!((woke.code, woke.out, woke.err), (0, vec!["awake".to_owned()], vec!["Asked the running hub to wake the workspace of anna.".to_owned()]));

    let hub = place.hub.operator();
    let slept = tokio::spawn(async move { hub.admin(&["sleep", "carl"]).await });
    let question = place.is_asked("carl").await;
    place.says("carl", &question, json!({ "ok": false, "message": "an agent works" })).await;
    let slept = slept.await.unwrap();
    assert_eq!((slept.code, slept.out), (3, vec!["not asleep: the runner is busy (an agent works)".to_owned()]));
    let unknown = place.hub.admin(&["sleep", "emil"]).await;
    assert_eq!((unknown.code, unknown.out.len()), (1, 0));
}

#[tokio::test]
async fn an_operator_asks_what_they_are_used_for() {
    let place = Place::with(&["anna", "carl"]).await;
    let busy = async |of: &[&str]| {
        let said = place.hub.admin(&[&["busy"], of].concat()).await;
        (said.code, said.out)
    };
    assert_eq!((busy(&[]).await, busy(&["anna"]).await), ((0, vec![]), (0, vec![])));
    place.needs("carl", When::Now, "a run");
    place.needs("anna", When::Now, "a job runs (sync)");
    place.needs("anna", When::Due(place.in_minutes(2), Why::Routine), "a routine is due");
    place.needs("anna", When::Due(place.in_minutes(3), Why::Routine), "a later one");
    place.needs("anna", When::Refresh(place.in_minutes(1)), "a refresh");
    assert_eq!(busy(&["anna"]).await, (3, vec!["a job runs (sync)".to_owned(), "a routine is due".to_owned()]));
    assert_eq!(busy(&[]).await, (0, vec!["anna: a job runs (sync); a routine is due".to_owned(), "carl: a run".to_owned()]));
    assert_eq!((busy(&["emil"]).await.0, busy(&["anna", "carl"]).await.0), (1, 2));

    let operator = place.hub.operator();
    place.hub.kit.close().await;
    for command in [&["busy"][..], &["busy", "anna"]] {
        let said = operator.admin(command).await;
        assert_eq!((said.code, said.err), (1, vec!["Failed: the hub does not answer: is it running?".to_owned()]));
    }
    let said = operator.admin(&["wake", "anna"]).await;
    let no = "No answer from the hub within 90 seconds; the workspace is awake now. Is the hub running? The command workspaces shows the state.";
    assert_eq!((said.code, said.out), (1, vec![no.to_owned()]));
}

#[tokio::test]
async fn only_an_operator_of_this_server_asks_the_running_hub() {
    let place = Place::with(&["anna"]).await;
    let socket = place.hub.socket().with_file_name("running.sock");
    assert_eq!(std::fs::metadata(&socket).unwrap().permissions().mode() & 0o777, 0o600);
    // What is no question gets no answer, and the next one does.
    for odd in ["\n", "{}\n", "[1", &"x".repeat(10_000)] {
        let mut stream = UnixStream::connect(&socket).await.unwrap();
        // It may have hung up before all of it was sent.
        _ = stream.write_all(odd.as_bytes()).await;
        _ = stream.shutdown().await;
        let mut said = Vec::new();
        _ = stream.read_to_end(&mut said).await;
        assert!(said.is_empty(), "{odd}");
    }
    assert_eq!(place.hub.admin(&["busy", "anna"]).await.code, 0);
}

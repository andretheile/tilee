//! The line to a workspace: its runner connects, is asked and answers, as requests from outside.

use std::collections::HashSet;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use axum::body::Body;
use axum::http::Request;
use serde_json::json;
use tilee_kit::settings::Env;
use tilee_kit::{Clock, Kit, Log, Tuning};
use tilee_rules::abilities::Ability;
use tilee_rules::agents::Agent;
use tilee_rules::names::TileName;
use tilee_rules::triggers::{DbInfo, DbQuery, Id, JobStop, KeptList, Logout, NotesList, QueryLimits, Restore, RunCancel, ScriptRead, Sleep, Sync};
use tilee_workspaces::{SetupChanged, Trigger, Unanswered, Workspaces};
use tower_service::Service as _;

use crate::hub::{Reader, TIME, hub, ok, refused, without_mail};

fn mail() -> TileName {
    "mail".try_into().unwrap()
}

#[tokio::test]
async fn a_workspace_is_there_while_its_runner_holds_its_line() {
    // On a server without machines, where none sleeps.
    let hub = hub().await.again_with(&[("PROVISIONER_SOCKET", "")]).await;
    let mut page = hub.page("anna").await;
    assert_eq!(hub.status("anna").await, json!({ "online": false, "lastSeen": null }));
    assert!(!hub.workspaces.is_there("anna") && !hub.workspaces.tell("anna", Trigger::new(Sync {})));
    assert_eq!(hub.workspaces.ask("anna", Trigger::new(Sync {})).await.err().unwrap().code(), "workspace_offline");

    let runner = hub.connects("bw_anna", "scripts, something-newer").await.unwrap();
    let is = json!({ "online": true, "lastSeen": TIME });
    assert_eq!((page.hears("workspace").await, hub.status("anna").await), (is.clone(), is));
    assert!(hub.workspaces.is_there("anna") && !hub.workspaces.is_there("ben"));
    assert!(hub.workspaces.can("anna", Ability::Scripts) && !hub.workspaces.can("anna", Ability::Intake) && !hub.workspaces.can("ben", Ability::Scripts));
    assert_eq!(hub.news().await, ["anna arrived"]);

    hub.kit.clock.move_by(3000);
    drop(runner);
    let was = json!({ "online": false, "lastSeen": "2026-06-01T12:00:03.000Z" });
    assert_eq!((page.hears("workspace").await, hub.status("anna").await), (was.clone(), was));
    assert!(!hub.workspaces.is_there("anna") && !hub.workspaces.can("anna", Ability::Scripts));
    let _again = hub.connects("bw_anna", "").await.unwrap();
    assert_eq!(hub.news().await, ["anna left", "anna arrived"]);
}

#[tokio::test]
async fn while_it_is_there_that_is_kept_now_and_then() {
    let hub = hub().await;
    let _runner = hub.connects("bw_anna", "").await.unwrap();
    hub.kit.clock.move_by(60_000);
    assert!(hub.kit.work.round("runners-seen").await);
    let kept = hub.ask(|everyone| everyone.db().query_one("SELECT last_seen_at FROM workspace_state WHERE user_id = 'anna'", [], |row| row.get::<_, String>(0)).unwrap());
    assert_eq!(kept.await, "2026-06-01T12:01:00.000Z");
    assert_eq!(hub.news().await, ["anna arrived"]);
}

#[tokio::test]
async fn one_that_only_uses_its_token_was_there_too() {
    let hub = hub().await.again_with(&[("PROVISIONER_SOCKET", "")]).await;
    let made = Arc::new(AtomicUsize::new(0));
    let hears = Arc::clone(&made);
    hub.kit.on(move |SetupChanged { account }: &SetupChanged| {
        assert_eq!(&**account, "anna");
        hears.fetch_add(1, Ordering::Relaxed);
    });
    for (seconds, seen) in [(0, "12:00:00"), (19, "12:00:00"), (1, "12:00:20"), (20, "12:00:40")] {
        hub.kit.clock.move_by(seconds * 1000);
        assert_eq!(hub.posts("bw_anna", "kept-answers/x", "{}").await.0, 404);
        assert_eq!(hub.status("anna").await, json!({ "online": false, "lastSeen": format!("2026-06-01T{seen}.000Z") }));
    }
    let _runner = hub.connects("bw_anna", "").await.unwrap();
    assert_eq!((hub.news().await, made.load(Ordering::Relaxed)), (vec!["anna arrived".to_owned()], 1), "it is only once the first time");
}

#[tokio::test]
async fn it_is_asked_and_says_how_it_went() {
    let hub = hub().await;
    let (mut runner, _bens) = (hub.connects("bw_anna", "").await.unwrap(), hub.connects("bw_ben", "").await.unwrap());
    let mut page = hub.page("anna").await;
    let restore = Trigger::new(Restore { sha: "0a1b".into(), widget: Some(mail()) }).for_pages(json!({ "sha": "0a1b" }));
    let asked = hub.workspaces.ask("anna", restore).await.unwrap();
    assert_eq!(runner.hears("trigger").await, json!({ "id": asked.id, "type": "restore", "sha": "0a1b", "widget": "mail" }));

    let result = format!("triggers/{}/result", asked.id);
    let done = json!({ "ok": true, "message": "Restored.\n", "messageSaid": { "code": "restore.done" }, "widget": "mail-2" }).to_string();
    assert_eq!(hub.posts("bw_ben", &result, done.clone()).await, refused(404, "unknown_trigger"), "it is not Ben's to answer");
    assert_eq!(hub.posts("bw_anna", &result, "{}").await, refused(400, "invalid_body"));
    assert_eq!(hub.posts("bw_anna", &format!("kept-answers/{}", asked.id), "{}").await, refused(404, "unknown_answer"));
    assert_eq!(hub.posts("bw_anna", &result, done.clone()).await, ok());
    assert_eq!(hub.posts("bw_anna", &result, done).await, refused(404, "unknown_trigger"), "it is said once");
    let heard = json!({ "id": asked.id, "type": "restore", "ok": true, "message": "Restored. ", "messageSaid": { "code": "restore.done" }, "sha": "0a1b", "widget": "mail-2" });
    assert_eq!(page.hears("trigger").await, heard);
    let outcome = asked.outcome().await;
    assert!(outcome.ok && !outcome.timed_out && outcome.said::<String>("widget").unwrap() == "mail-2");

    // Of what is not for the pages they hear nothing.
    let asked = hub.workspaces.ask("anna", Trigger::new(Sleep {})).await.unwrap();
    runner.hears("trigger").await;
    hub.posts("bw_anna", &format!("triggers/{}/result", asked.id), r#"{"ok":false,"message":"In the middle of something."}"#).await;
    assert!(!asked.outcome().await.ok && page.is_quiet().await);
    assert!(hub.workspaces.tell("anna", Trigger::new(JobStop {}).known_as("j1")));
    assert_eq!(runner.hears("trigger").await, json!({ "type": "job-stop", "id": "j1" }));
    // A runner takes nothing without an id, and says of all that it takes how it went.
    assert!(hub.workspaces.tell("anna", Trigger::new(RunCancel { run: Id::made("r1") })));
    let told = runner.hears("trigger").await;
    assert_eq!(told, json!({ "id": told["id"], "type": "run-cancel", "run": "r1" }));
    assert_eq!(hub.posts("bw_anna", &format!("triggers/{}/result", told["id"].as_str().unwrap()), r#"{"ok":true}"#).await, ok());
}

#[tokio::test]
async fn an_answer_may_come_on_a_new_line_but_not_too_late() {
    let hub = hub().await;
    let mut runner = hub.connects("bw_anna", "").await.unwrap();
    let mut page = hub.page("anna").await;
    let asked = hub.workspaces.ask("anna", Trigger::new(Sync {})).await.unwrap();
    runner.hears("trigger").await;
    drop(runner);
    page.hears("workspace").await;
    let mut runner = hub.connects("bw_anna", "").await.unwrap();
    page.hears("workspace").await;
    assert!(runner.is_quiet().await, "it is not done twice");
    assert_eq!(hub.posts("bw_anna", &format!("triggers/{}/result", asked.id), r#"{"ok":true}"#).await, ok());
    assert!(asked.outcome().await.ok);

    let late = hub.workspaces.ask("anna", Trigger::new(Sync {}).within(Duration::from_millis(10)).for_pages(json!({}))).await.unwrap();
    let said = json!({ "id": late.id, "type": "sync", "ok": false, "message": "There was no answer within 0 seconds.", "messageSaid": { "code": "trigger.timeout", "values": { "n": 0 } } });
    assert_eq!(page.hears("trigger").await, said);
    assert_eq!(hub.posts("bw_anna", &format!("triggers/{}/result", late.id), r#"{"ok":true}"#).await, refused(404, "unknown_trigger"));
    assert!(late.outcome().await.timed_out);
}

#[tokio::test]
async fn a_newer_line_takes_the_place_of_the_older() {
    let hub = hub().await;
    let mut old = hub.connects("bw_anna", "scripts").await.unwrap();
    let mut page = hub.page("anna").await;
    let script = hub.workspaces.ask("anna", Trigger::new(ScriptRead { widget: mail() }).only_asks()).await.unwrap();
    hub.workspaces.ask("anna", Trigger::new(Sync {})).await.unwrap();
    let asks = tokio::spawn({
        let workspaces = hub.workspaces.clone();
        async move { workspaces.ask_for::<u8>("anna", Trigger::new(DbInfo {}).only_asks()).await }
    });
    let sent = [old.hears("trigger").await, old.hears("trigger").await, old.hears("trigger").await];
    let mut new = hub.connects("bw_anna", "").await.unwrap();
    assert!(old.ends().await && !hub.workspaces.can("anna", Ability::Scripts));
    assert_eq!([new.hears("trigger").await, new.hears("trigger").await], [sent[0].clone(), sent[2].clone()], "what only asks is asked again");
    assert!(new.is_quiet().await);
    assert_eq!(hub.posts("bw_anna", &format!("db-answers/{}", sent[2]["id"].as_str().unwrap()), "9").await, ok());
    assert_eq!(asks.await.unwrap(), Ok(9));
    assert_eq!(hub.posts("bw_anna", &format!("triggers/{}/result", script.id), r#"{"ok":true,"script":"echo"}"#).await, ok());
    // Its pages see no change, and who sends it something at every connection does so again.
    assert!(page.is_quiet().await);
    assert_eq!(hub.news().await, ["anna arrived", "anna arrived"]);
}

#[tokio::test]
async fn a_question_has_an_answer_of_its_own_form_or_a_reason_for_none() {
    let hub = hub().await;
    let mut runner = hub.connects("bw_anna", "").await.unwrap();
    let ask = |trigger: Trigger| {
        let workspaces = hub.workspaces.clone();
        tokio::spawn(async move { workspaces.ask_for::<Vec<u8>>("anna", trigger).await })
    };
    async fn id(runner: &mut Reader) -> String {
        runner.hears("trigger").await["id"].as_str().unwrap().to_owned()
    }

    let good = ask(Trigger::new(NotesList { set: None, theirs: HashSet::new() }));
    let path = format!("notes-answers/{}", id(&mut runner).await);
    assert_eq!(hub.posts("bw_ben", &path, "[1,2]").await, refused(404, "unknown_answer"));
    assert_eq!(hub.posts("bw_anna", &path, "[1,2]").await, ok());
    assert_eq!(hub.posts("bw_anna", &path, "[1,2]").await, refused(404, "unknown_answer"));
    assert_eq!(good.await.unwrap(), Ok(vec![1, 2]));

    for (body, status, code, why) in [("[1,", 400, "invalid_body", Unanswered::Unreadable), ("[\"a\"]", 400, "invalid_body", Unanswered::Unreadable)] {
        let bad = ask(Trigger::new(KeptList { offset: 0, limit: 50 }));
        assert_eq!(hub.posts("bw_anna", &format!("kept-answers/{}", id(&mut runner).await), body).await, refused(status, code));
        assert_eq!(bad.await.unwrap(), Err(why));
    }
    let large = ask(Trigger::new(DbQuery { sql: "SELECT 1".into(), params: Vec::new(), limits: QueryLimits { ms: 5000, rows: 1, bytes: 1024 } }));
    let path = format!("db-answers/{}", id(&mut runner).await);
    assert_eq!(hub.posts("bw_anna", &path, vec![b' '; 1_310_721]).await, refused(413, "too_large"));
    assert_eq!(large.await.unwrap(), Err(Unanswered::TooLarge));
    assert_eq!(hub.posts("bw_anna", &path, "[1]").await, refused(404, "unknown_query"));

    let slow = ask(Trigger::new(DbInfo {}).within(Duration::from_millis(10)));
    assert_eq!(slow.await.unwrap(), Err(Unanswered::TooSlow));
    runner.hears("trigger").await;
    let gone = ask(Trigger::new(DbInfo {}));
    runner.hears("trigger").await;
    drop(runner);
    assert_eq!(gone.await.unwrap(), Err(Unanswered::Away));
    assert_eq!(ask(Trigger::new(DbInfo {})).await.unwrap(), Err(Unanswered::Away));
}

#[tokio::test]
async fn a_token_that_holds_no_longer_ends_the_line() {
    let hub = hub().await;
    assert_eq!(hub.connects("bw_somebody", "").await.err(), Some(401));
    let (runner, _bens) = (hub.connects("bw_anna", "").await.unwrap(), hub.connects("bw_ben", "").await.unwrap());
    hub.sql("DELETE FROM workspace_tokens WHERE user_id = 'anna'").await;
    hub.kit.end_those_who_may_not(None).await;
    assert!(runner.ends().await && !hub.workspaces.is_there("anna") && hub.workspaces.is_there("ben"));
    assert_eq!(hub.connects("bw_anna", "").await.err(), Some(401));
}

#[tokio::test]
async fn while_an_account_is_deleted_its_workspace_answers_and_does_nothing_else() {
    let hub = hub().await;
    let mut runner = hub.connects("bw_anna", "").await.unwrap();
    hub.sql(&format!("INSERT INTO account_deletions (user_id, handle, kind, workspace, by_whom, started_at, step, step_at) VALUES ('anna', 'anna', 'person', 'provisioned', 'person', '{TIME}', 'logout', '{TIME}')")).await;
    hub.kit.end_those_who_may_not(None).await;
    let asked = hub.workspaces.ask("anna", Trigger::new(Logout { agent: Agent::Claude })).await.unwrap();
    runner.hears("trigger").await;
    assert_eq!(hub.posts("bw_anna", "kept-answers/x", "{}").await, refused(401, "invalid_token"));
    assert_eq!(hub.connects("bw_anna", "").await.err(), Some(401));
    assert_eq!(hub.posts("bw_anna", &format!("triggers/{}/result", asked.id), r#"{"ok":true}"#).await, ok());
    assert!(asked.outcome().await.ok);
    hub.sql("DELETE FROM account_deletions; DELETE FROM users WHERE id = 'anna'").await;
    hub.kit.end_those_who_may_not(None).await;
    assert!(runner.ends().await);
    // Nothing is kept of an account that is gone.
    assert_eq!(hub.news().await, ["anna arrived", "anna left"]);
    assert_eq!(hub.status("anna").await, json!({ "online": false, "lastSeen": null }));
}

#[tokio::test]
async fn a_workspace_on_its_persons_own_computer() {
    let hub = hub().await;
    let _runner = hub.connects("bw_ben", "").await.unwrap();
    let _again = hub.connects("bw_ben", "").await.unwrap();
    assert_eq!(hub.news().await, ["ben paired", "ben arrived", "ben arrived"], "its token is used for the first time once");
    let sleep = json!({ "state": "awake", "since": TIME, "failed": null, "possible": false, "on": true });
    assert_eq!(hub.status("ben").await, json!({ "online": true, "lastSeen": TIME, "ownMachine": true, "sleep": sleep }));
}

#[tokio::test]
async fn whether_a_workspace_is_believed_that_it_has_separate_users() {
    let hub = hub().await;
    let believed = async || hub.ask(|everyone| ["anna", "ben"].map(|account| Workspaces::believed_since(everyone, account).unwrap())).await;
    let since = Some(TIME.parse().unwrap());
    assert_eq!(believed().await, [None, since], "Ben's is his own computer");
    hub.sql("INSERT INTO separate_users (user_id, marked_at) VALUES ('anna', '')").await;
    assert_eq!(believed().await, [since, since], "whoever made Anna's says so");
    hub.sql("DELETE FROM workspace_tokens").await;
    assert_eq!(believed().await, [None, None], "each from its token on");
}

#[tokio::test]
async fn a_hub_without_accounts_has_no_workspaces() {
    let data = tempfile::tempdir().unwrap();
    let env: Env = [("DATA_DIR", data.path().to_str().unwrap())].into_iter().collect();
    let kit = Kit::open(&env, Tuning::default(), Clock::new(), Log::new(Box::new(|_| ()))).unwrap();
    let mut router = without_mail(&kit, &env).unwrap().routes().serve(&kit);
    let request = Request::get("/api/workspace/triggers").body(Body::empty()).unwrap();
    assert_eq!(router.call(request).await.unwrap().status(), 404);
}

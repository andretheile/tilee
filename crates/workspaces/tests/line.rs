//! A workspace at the hub: its runner connects, is asked and answers, as requests from outside.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Request, header};
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_kit::live::Topic;
use tilee_kit::settings::Env;
use tilee_kit::{Clock, Everyone, Kit, Log, Time, Tuning, secrets};
use tilee_rules::abilities::Ability;
use tilee_workspaces::{Arrived, Left, Paired, Trigger, Unanswered, Workspaces};
use tokio::time::timeout;
use tower_service::Service as _;

/// A server with Anna and Ben, whose workspaces have the tokens `bw_anna` and `bw_ben`. Ben's is his own computer.
struct Hub {
    kit: Arc<Kit>,
    workspaces: Workspaces,
    router: Router,
    news: Arc<Mutex<Vec<String>>>,
    _data: TempDir,
}

const TIME: &str = "2026-06-01T12:00:00.000Z";

async fn hub() -> Hub {
    let data = tempfile::tempdir().unwrap();
    let env: Env = [("MODE", "server"), ("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", "https://tilee.example")].into_iter().collect();
    let clock = Clock::new();
    clock.set(Some(TIME.parse().unwrap()));
    let kit = Kit::open(&env, Tuning::default(), clock, Log::new(Box::new(|line| panic!("{line}")))).unwrap();
    let news = Arc::new(Mutex::new(Vec::new()));
    let hears = |news: &Arc<Mutex<Vec<String>>>| {
        let news = Arc::clone(news);
        move |line: String| news.lock().unwrap().push(line)
    };
    let (arrived, left, paired) = (hears(&news), hears(&news), hears(&news));
    kit.on(move |Arrived { account, first }: &Arrived| arrived(format!("{account} arrived{}", if *first { " for the first time" } else { "" })));
    kit.on(move |Left { account }: &Left| left(format!("{account} left")));
    kit.on(move |Paired { account }: &Paired| paired(format!("{account} paired")));
    let workspaces = Workspaces::new(&kit);
    let hub = Hub { router: workspaces.routes().serve(&kit), kit, workspaces, news, _data: data };
    let (anna, ben) = (secrets::hash("bw_anna"), secrets::hash("bw_ben"));
    hub.sql(&format!(
        "INSERT INTO users (id, handle, name, password, created_at, workspace_mode) VALUES
           ('anna', 'anna', 'Anna', '', '{TIME}', 'provisioned'), ('ben', 'ben', 'Ben', '', '{TIME}', 'byo');
         INSERT INTO workspace_tokens (user_id, hash, created_at, own) VALUES ('anna', '{anna}', '{TIME}', 0), ('ben', '{ben}', '{TIME}', 1);"
    ))
    .await;
    hub
}

impl Hub {
    async fn sql(&self, sql: &str) {
        let sql = sql.to_owned();
        self.kit.change_all(move |everyone| Ok(everyone.db().execute_batch(&sql)?)).await.unwrap();
    }

    async fn ask<T: Send + 'static>(&self, what: impl FnOnce(&Everyone<'_>) -> T + Send + 'static) -> T {
        self.kit.look_at_all(move |everyone| Ok(what(everyone))).await.unwrap()
    }

    /// What was told since the last time, once all of it is.
    async fn news(&self) -> Vec<String> {
        self.ask(|_| ()).await;
        std::mem::take(&mut self.news.lock().unwrap())
    }

    async fn status(&self, account: &'static str) -> Value {
        let workspaces = self.workspaces.clone();
        json!(self.ask(move |everyone| workspaces.status(everyone, account).unwrap()).await)
    }

    async fn sends(&self, request: Request<Body>) -> (u16, Body) {
        let response = self.router.clone().call(request).await.unwrap();
        (response.status().as_u16(), response.into_body())
    }

    async fn connects(&self, token: &str, knows: &str) -> Result<Reader, u16> {
        let request = Request::get("/api/workspace/triggers").header(header::AUTHORIZATION, format!("Bearer {token}")).header("x-board-knows", knows);
        let (status, body) = self.sends(request.body(Body::empty()).unwrap()).await;
        if status != 200 {
            return Err(status);
        }
        let mut reader = Reader(body);
        assert!(reader.frame().await.unwrap().contains(": connected"));
        // Everybody has heard of it.
        self.ask(|_| ()).await;
        Ok(reader)
    }

    /// The status and the body, or the code of a refusal.
    async fn posts(&self, token: &str, path: &str, body: impl Into<Body>) -> (u16, String) {
        let request = Request::post(format!("/api/workspace/{path}")).header(header::AUTHORIZATION, format!("Bearer {token}"));
        let (status, body) = self.sends(request.body(body.into()).unwrap()).await;
        let body: Value = serde_json::from_slice(&to_bytes(body, 10_000).await.unwrap()).unwrap();
        (status, body["error"]["code"].as_str().map_or_else(|| body.to_string(), ToOwned::to_owned))
    }

    async fn page(&self, account: &str) -> Reader {
        use axum::response::IntoResponse as _;
        let mut reader = Reader(self.kit.live.open().hearing(Topic::Account(account.into())).into_response().into_body());
        reader.frame().await.unwrap();
        reader
    }
}

/// Who hears a live connection.
struct Reader(Body);

impl Reader {
    async fn frame(&mut self) -> Option<String> {
        let frame = timeout(Duration::from_secs(5), self.0.frame()).await.expect("something is said").transpose().ok()??;
        Some(String::from_utf8(frame.into_data().unwrap().to_vec()).unwrap())
    }

    /// The next event of this name, with what it says.
    async fn hears(&mut self, name: &str) -> Value {
        let frame = self.frame().await.expect("the line is open");
        let data = frame.strip_prefix(&format!("event: {name}\ndata: ")).unwrap_or_else(|| panic!("{name}: {frame}"));
        serde_json::from_str(data).unwrap()
    }

    async fn is_quiet(&mut self) -> bool {
        timeout(Duration::from_millis(20), self.0.frame()).await.is_err()
    }

    async fn ends(mut self) -> bool {
        self.frame().await.is_none()
    }
}

fn ok() -> (u16, String) {
    (200, r#"{"ok":true}"#.to_owned())
}

fn refused(status: u16, code: &str) -> (u16, String) {
    (status, code.to_owned())
}

#[tokio::test]
async fn a_workspace_is_there_while_its_runner_holds_its_line() {
    let hub = hub().await;
    let mut page = hub.page("anna").await;
    assert_eq!(hub.status("anna").await, json!({ "online": false, "lastSeen": null }));
    assert!(!hub.workspaces.is_there("anna") && !hub.workspaces.tell("anna", Trigger::new("sync")));
    assert_eq!(hub.workspaces.ask("anna", Trigger::new("sync")).await.unwrap_err().code(), "workspace_offline");

    let runner = hub.connects("bw_anna", "scripts, something-newer").await.unwrap();
    let is = json!({ "online": true, "lastSeen": TIME });
    assert_eq!((page.hears("workspace").await, hub.status("anna").await), (is.clone(), is));
    assert!(hub.workspaces.is_there("anna") && !hub.workspaces.is_there("ben"));
    assert!(hub.workspaces.can("anna", Ability::Scripts) && !hub.workspaces.can("anna", Ability::Intake) && !hub.workspaces.can("ben", Ability::Scripts));
    assert_eq!(hub.news().await, ["anna arrived for the first time"]);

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
    assert_eq!(hub.news().await, ["anna arrived for the first time"]);
}

#[tokio::test]
async fn it_is_asked_and_says_how_it_went() {
    let hub = hub().await;
    let (mut runner, _bens) = (hub.connects("bw_anna", "").await.unwrap(), hub.connects("bw_ben", "").await.unwrap());
    let mut page = hub.page("anna").await;
    let restore = Trigger::new("restore").with("sha", "0a1b").with("secret", 7).for_pages(json!({ "sha": "0a1b" }));
    let asked = hub.workspaces.ask("anna", restore).await.unwrap();
    assert_eq!(runner.hears("trigger").await, json!({ "id": asked.id, "type": "restore", "sha": "0a1b", "secret": 7 }));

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
    let asked = hub.workspaces.ask("anna", Trigger::new("sleep")).await.unwrap();
    runner.hears("trigger").await;
    hub.posts("bw_anna", &format!("triggers/{}/result", asked.id), r#"{"ok":false,"message":"In the middle of something."}"#).await;
    assert!(!asked.outcome().await.ok && page.is_quiet().await);
    assert!(hub.workspaces.tell("anna", Trigger::new("job-stop").with("id", "j1")));
    assert_eq!(runner.hears("trigger").await, json!({ "type": "job-stop", "id": "j1" }));
    // A runner takes nothing without an id, and says of all that it takes how it went.
    assert!(hub.workspaces.tell("anna", Trigger::new("run-cancel").with("run", "r1")));
    let told = runner.hears("trigger").await;
    assert_eq!(told, json!({ "id": told["id"], "type": "run-cancel", "run": "r1" }));
    assert_eq!(hub.posts("bw_anna", &format!("triggers/{}/result", told["id"].as_str().unwrap()), r#"{"ok":true}"#).await, ok());
}

#[tokio::test]
async fn an_answer_may_come_on_a_new_line_but_not_too_late() {
    let hub = hub().await;
    let mut runner = hub.connects("bw_anna", "").await.unwrap();
    let mut page = hub.page("anna").await;
    let asked = hub.workspaces.ask("anna", Trigger::new("sync")).await.unwrap();
    runner.hears("trigger").await;
    drop(runner);
    page.hears("workspace").await;
    let mut runner = hub.connects("bw_anna", "").await.unwrap();
    page.hears("workspace").await;
    assert!(runner.is_quiet().await, "it is not done twice");
    assert_eq!(hub.posts("bw_anna", &format!("triggers/{}/result", asked.id), r#"{"ok":true}"#).await, ok());
    assert!(asked.outcome().await.ok);

    let late = hub.workspaces.ask("anna", Trigger::new("sync").within(Duration::from_millis(10)).for_pages(json!({}))).await.unwrap();
    let said = json!({ "id": late.id, "type": "sync", "ok": false, "message": "The workspace did not answer within 0 seconds.", "messageSaid": { "code": "trigger.timeout", "values": { "n": 0 } } });
    assert_eq!(page.hears("trigger").await, said);
    assert_eq!(hub.posts("bw_anna", &format!("triggers/{}/result", late.id), r#"{"ok":true}"#).await, refused(404, "unknown_trigger"));
    assert!(late.outcome().await.timed_out);
}

#[tokio::test]
async fn a_newer_line_takes_the_place_of_the_older() {
    let hub = hub().await;
    let mut old = hub.connects("bw_anna", "scripts").await.unwrap();
    let mut page = hub.page("anna").await;
    let script = hub.workspaces.ask("anna", Trigger::new("script-read").with("widget", "mail").only_asks()).await.unwrap();
    hub.workspaces.ask("anna", Trigger::new("sync")).await.unwrap();
    let asks = tokio::spawn({
        let workspaces = hub.workspaces.clone();
        async move { workspaces.ask_for::<u8>("anna", Trigger::new("db-info").only_asks()).await }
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
    assert_eq!(hub.news().await, ["anna arrived for the first time", "anna arrived"]);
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

    let good = ask(Trigger::new("notes-list").with("set", Value::Null));
    let path = format!("notes-answers/{}", id(&mut runner).await);
    assert_eq!(hub.posts("bw_ben", &path, "[1,2]").await, refused(404, "unknown_answer"));
    assert_eq!(hub.posts("bw_anna", &path, "[1,2]").await, ok());
    assert_eq!(hub.posts("bw_anna", &path, "[1,2]").await, refused(404, "unknown_answer"));
    assert_eq!(good.await.unwrap(), Ok(vec![1, 2]));

    for (body, status, code, why) in [("[1,", 400, "invalid_body", Unanswered::Unreadable), ("[\"a\"]", 400, "invalid_body", Unanswered::Unreadable)] {
        let bad = ask(Trigger::new("kept-list"));
        assert_eq!(hub.posts("bw_anna", &format!("kept-answers/{}", id(&mut runner).await), body).await, refused(status, code));
        assert_eq!(bad.await.unwrap(), Err(why));
    }
    let large = ask(Trigger::new("db-query"));
    let path = format!("db-answers/{}", id(&mut runner).await);
    assert_eq!(hub.posts("bw_anna", &path, vec![b' '; 1_310_721]).await, refused(413, "too_large"));
    assert_eq!(large.await.unwrap(), Err(Unanswered::TooLarge));
    assert_eq!(hub.posts("bw_anna", &path, "[1]").await, refused(404, "unknown_query"));

    let slow = ask(Trigger::new("db-info").within(Duration::from_millis(10)));
    assert_eq!(slow.await.unwrap(), Err(Unanswered::TooSlow));
    runner.hears("trigger").await;
    let gone = ask(Trigger::new("db-info"));
    runner.hears("trigger").await;
    drop(runner);
    assert_eq!(gone.await.unwrap(), Err(Unanswered::Away));
    assert_eq!(ask(Trigger::new("db-info")).await.unwrap(), Err(Unanswered::Away));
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
    let asked = hub.workspaces.ask("anna", Trigger::new("logout").with("agent", "claude")).await.unwrap();
    runner.hears("trigger").await;
    assert_eq!(hub.posts("bw_anna", "kept-answers/x", "{}").await, refused(401, "invalid_token"));
    assert_eq!(hub.connects("bw_anna", "").await.err(), Some(401));
    assert_eq!(hub.posts("bw_anna", &format!("triggers/{}/result", asked.id), r#"{"ok":true}"#).await, ok());
    assert!(asked.outcome().await.ok);
    hub.sql("DELETE FROM account_deletions; DELETE FROM users WHERE id = 'anna'").await;
    hub.kit.end_those_who_may_not(None).await;
    assert!(runner.ends().await);
    // Nothing is kept of an account that is gone.
    assert_eq!(hub.news().await, ["anna arrived for the first time", "anna left"]);
    assert_eq!(hub.status("anna").await, json!({ "online": false, "lastSeen": null }));
}

#[tokio::test]
async fn a_workspace_on_its_persons_own_computer() {
    let hub = hub().await;
    let _runner = hub.connects("bw_ben", "").await.unwrap();
    let _again = hub.connects("bw_ben", "").await.unwrap();
    assert_eq!(hub.news().await, ["ben paired", "ben arrived for the first time", "ben arrived"], "its token is used for the first time once");
    assert_eq!(hub.status("ben").await, json!({ "online": true, "lastSeen": TIME, "ownMachine": true }));
}

#[tokio::test]
async fn whether_a_workspace_is_believed_that_it_has_separate_users() {
    let hub = hub().await;
    let believed = async || hub.ask(|everyone| ["anna", "ben"].map(|account| Workspaces::believed_since(everyone, account).unwrap())).await;
    assert_eq!(believed().await, [None, Some(TIME.parse().unwrap())], "Ben's from his token on");
    hub.sql(&format!("INSERT INTO separate_users (user_id, marked_at) VALUES ('anna', '{TIME}'), ('ben', '{TIME}')")).await;
    assert_eq!(believed().await, [Some(Time(0)), Some(Time(0))], "an administrator says so");
}

#[tokio::test]
async fn a_hub_without_accounts_has_no_workspaces() {
    let data = tempfile::tempdir().unwrap();
    let env: Env = [("DATA_DIR", data.path().to_str().unwrap())].into_iter().collect();
    let kit = Kit::open(&env, Tuning::default(), Clock::new(), Log::new(Box::new(|_| ()))).unwrap();
    let mut router = Workspaces::new(&kit).routes().serve(&kit);
    let request = Request::get("/api/workspace/triggers").body(Body::empty()).unwrap();
    assert_eq!(router.call(request).await.unwrap().status(), 404);
}

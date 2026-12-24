//! A server with a machine whose workspaces sleep and wake.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tilee_kit::Time;
use tilee_workspaces::{Need, PageOpen, Reachable, When, Why};
use tokio::task::JoinHandle;
use tokio::time::{sleep, timeout};

use crate::hub::{Hub, Reader, TIME, hub, ok};
use crate::provisioner::{Provisioner, failed};

/// A server where a workspace sleeps after half an hour. Those of Anna, Carl and Dora are on its machine `main`, and
/// Ben's on his own computer.
pub struct Place {
    pub hub: Hub,
    pub main: Provisioner,
    /// The runners that are connected.
    pub runners: HashMap<&'static str, Reader>,
    /// What an area says that is needed.
    pub needs: Arc<Mutex<Vec<Need>>>,
}

pub const HOSTED: [&str; 3] = ["anna", "carl", "dora"];
pub const MINUTE: i64 = 60;
/// After which a workspace sleeps that nobody needs.
pub const LONG: i64 = 30 * MINUTE;

pub fn stopped() -> Value {
    json!({ "done": true, "ok": true, "message": "stopped" })
}

pub fn started() -> Value {
    json!({ "done": true, "ok": true, "message": "started" })
}

/// The mail to whoever runs the server, when Anna's workspace did not wake.
pub fn not_awake(code: &str) -> [String; 3] {
    ["ops@example.org".to_owned(), "Tilee: the workspace of @anna could not be woken".to_owned(), code.to_owned()]
}

impl Place {
    /// With the runners of these.
    pub async fn with(runners: &[&'static str]) -> Self {
        let hub = hub().await;
        for account in ["carl", "dora"] {
            let token = tilee_kit::secrets::hash(&format!("bw_{account}"));
            hub.sql(&format!(
                "INSERT INTO users (id, handle, name, password, created_at, workspace_mode) VALUES ('{account}', '{account}', '', '', '{TIME}', 'provisioned');
                 INSERT INTO workspace_tokens (user_id, hash, created_at, own) VALUES ('{account}', '{token}', '{TIME}', 0);"
            ))
            .await;
        }
        hub.sql(&format!(
            "INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES ('{}', 'anna', '{TIME}', '2099-01-01T00:00:00.000Z')",
            tilee_kit::secrets::hash("anna")
        ))
        .await;
        let main = Provisioner::at(&hub, "main").await;
        main.lists(&HOSTED.map(|handle| (handle, true, true))).await;
        let mut place = Self { hub, main, runners: HashMap::new(), needs: Arc::default() };
        place.says_needs();
        for account in runners {
            place.comes(account).await;
        }
        place
    }

    /// Only Anna's, which sleeps.
    pub async fn asleep() -> Self {
        let mut place = Self::with(&["anna"]).await;
        place.falls_asleep("anna").await;
        place
    }

    /// An area says what is needed, as it is in `needs`.
    pub fn says_needs(&self) {
        let needs = Arc::clone(&self.needs);
        self.hub.workspaces.keeps_awake(move |only, _| {
            let needs = needs.lock().unwrap().iter().filter(|need| only.as_ref().is_none_or(|only| *only == need.account)).cloned().collect();
            async { Ok(needs) }
        });
    }

    pub fn needs(&self, account: &str, when: When, what: &str) {
        self.needs.lock().unwrap().push(Need { account: account.into(), when, what: what.to_owned() });
    }

    pub fn needs_no_more(&self) {
        self.needs.lock().unwrap().clear();
    }

    pub fn in_minutes(&self, minutes: u64) -> Time {
        self.hub.kit.clock.now() + Duration::from_secs(minutes * 60)
    }

    /// The hub ends and starts again, with something else set. Its machine and the runners are gone.
    pub async fn starts_again(self, set: &[(&'static str, &'static str)]) -> Self {
        let Self { hub, mut main, needs, .. } = self;
        main.line = None;
        let place = Self { hub: hub.again_with(set).await, main, runners: HashMap::new(), needs };
        place.says_needs();
        place
    }

    pub async fn comes(&mut self, account: &'static str) {
        let runner = self.hub.connects(&format!("bw_{account}"), "").await.unwrap();
        self.runners.insert(account, runner);
    }

    pub async fn leaves(&mut self, account: &'static str) {
        self.runners.remove(account);
        self.until(|| !self.hub.workspaces.is_there(account)).await;
    }

    pub async fn until(&self, is_so: impl Fn() -> bool) {
        let becomes = async {
            while !is_so() {
                sleep(Duration::from_millis(2)).await;
            }
        };
        timeout(Duration::from_secs(5), becomes).await.expect("it becomes so");
    }

    /// Nothing happens for long enough.
    pub async fn idles(&self) {
        self.hub.passes(0).await;
        self.hub.passes(LONG).await;
    }

    /// The runner is asked whether its workspace can stop: the question's id.
    pub async fn is_asked(&mut self, account: &str) -> String {
        let asked = self.runners.get_mut(account).unwrap().hears("trigger").await;
        assert_eq!((asked["type"].as_str(), asked.as_object().unwrap().len()), (Some("sleep"), 2), "{asked}");
        asked["id"].as_str().unwrap().to_owned()
    }

    pub async fn is_not_asked(&mut self, account: &str) -> bool {
        self.runners.get_mut(account).unwrap().is_quiet().await
    }

    pub async fn says(&self, account: &str, question: &str, answer: Value) {
        let (status, _) = self.hub.posts(&format!("bw_{account}"), &format!("triggers/{question}/result"), answer.to_string()).await;
        assert_eq!(status, 200);
    }

    /// Its runner is asked and says that it can stop: the job that the machine is given then.
    pub async fn may_stop(&mut self, account: &str) -> Value {
        let question = self.is_asked(account).await;
        self.says(account, &question, json!({ "ok": true })).await;
        self.main.job().await
    }

    pub async fn is_stopped(&mut self, account: &'static str) {
        let job = self.may_stop(account).await;
        assert_eq!(job, json!({ "id": job["id"], "type": "stop", "handle": account }));
        assert_eq!(self.main.accepts(&job).await, ok());
        self.leaves(account).await;
        assert_eq!(self.main.reports(&job, stopped()).await, ok());
        assert_eq!(self.is(account).await, "asleep");
    }

    pub async fn falls_asleep(&mut self, account: &'static str) {
        self.idles().await;
        self.is_stopped(account).await;
    }

    /// The machine is told to start it.
    pub async fn is_to_start(&mut self, account: &str) -> Value {
        let job = self.main.job().await;
        assert_eq!(job, json!({ "id": job["id"], "type": "start", "handle": account }));
        job
    }

    /// The machine starts it, and its runner comes.
    pub async fn is_started(&mut self, account: &'static str) {
        let job = self.is_to_start(account).await;
        assert_eq!(self.main.accepts(&job).await, ok());
        assert_eq!(self.main.reports(&job, started()).await, ok());
        self.comes(account).await;
        assert_eq!(self.is(account).await, "awake");
    }

    /// The machine cannot start it.
    pub async fn is_not_started(&mut self, account: &'static str, code: &str) {
        let job = self.is_to_start(account).await;
        assert_eq!(self.main.reports(&job, failed(code)).await, ok());
    }

    /// Somebody needs the workspace, and waits for it.
    pub fn wakes(&self, account: &'static str, why: Why) -> JoinHandle<bool> {
        let workspaces = self.hub.workspaces.clone();
        tokio::spawn(async move { workspaces.wake(account, why).await })
    }

    /// Whether it could be brought something now.
    pub async fn reachable(&self, account: &'static str, why: Why) -> Reachable {
        let workspaces = self.hub.workspaces.clone();
        self.hub.ask(move |everyone| workspaces.reachable(everyone, account, why).unwrap()).await
    }

    /// What it does, and why it did not wake.
    pub async fn is(&self, account: &'static str) -> String {
        let sleep = self.hub.status(account).await["sleep"].take();
        let state = sleep["state"].as_str().unwrap().to_owned();
        sleep["failed"].as_str().map_or_else(|| state.clone(), |why| format!("{state}, {why}"))
    }

    pub async fn since(&self, account: &'static str) -> Time {
        self.hub.status(account).await["sleep"]["since"].as_str().unwrap().parse().unwrap()
    }

    pub async fn opens(&self, account: &str) -> PageOpen {
        let page = self.hub.workspaces.page(&account.into()).unwrap();
        self.hub.ask(|_| ()).await;
        page
    }

    pub async fn closes(&self, page: PageOpen) {
        drop(page);
        self.hub.ask(|_| ()).await;
    }

    /// Its person opens a page and closes it.
    pub async fn looks_in(&self, account: &str) {
        self.closes(self.opens(account).await).await;
    }

    /// What it was woken for, one after the other.
    pub async fn woke_for(&self, account: &'static str) -> Vec<String> {
        self.hub
            .ask(move |everyone| {
                let mut wakes = everyone.db().prepare("SELECT reason FROM workspace_wakes WHERE user_id = ? ORDER BY rowid").unwrap();
                wakes.query_map([account], |row| row.get(0)).unwrap().collect::<Result<_, _>>().unwrap()
            })
            .await
    }

    /// The mails about workspaces that did not wake: which, and why.
    pub async fn mails(&self) -> Vec<[String; 3]> {
        let mails = self.hub.mails().await;
        mails.into_iter().map(|[to, subject, text]| [to, subject, text.split(' ').next().unwrap().to_owned()]).collect()
    }
}

//! The scripts of tiles: those that fetch a tile's contents again and again, and those that connect it to a service.
//!
//! They all run as one user, one after another: that user keeps nothing from one to the next, so none can wait for
//! another's secrets. Those that run by themselves begin once the hub has said how they were before this start. The long
//! ones that a person starts, the jobs, run beside them as another user.

mod connect;
mod declared;
mod jobs;
mod lines;
mod readers;
mod runs;
mod schedule;

use std::collections::BTreeMap;
use std::convert::Infallible;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use futures_util::FutureExt as _;
use futures_util::future::BoxFuture;
use serde::Deserialize;
use serde_json::{Value, json};
use tilee_clock::{Clock, Time};
use tilee_log::Log;
use tilee_rules::names::TileName;
use tokio::sync::mpsc::UnboundedReceiver;
use tokio::sync::{Notify, oneshot, watch};
use tokio::time::timeout;

use crate::guided::Guided;
use crate::hub::{Hub, Patience};
use crate::person::Said;
use crate::reports::{Kind, NotSent, Report, Reports};
use crate::secrets::News;
use crate::triggers::{Answer, Kinds};
use declared::Tiles;
pub use declared::secrets as declared_secrets;
pub use jobs::Jobs;
pub use readers::{NotProposed, Parts as ReaderParts, Readers, is_in_files};
pub use runs::Starter;
pub use schedule::NoWindow;
use schedule::{Came, Schedules, Status};

const STATUS: &str = "/api/workspace/refresh-status";
/// The clock may be set, and the machine may have stood still: so when the next one is due is looked at this often.
const LOOK: Duration = Duration::from_secs(60);

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Scripts(Arc<Inner>);

struct Inner {
    starter: Arc<Starter>,
    schedules: Mutex<Schedules>,
    /// Something changed when the next one is due.
    changed: Notify,
    stage: watch::Sender<Stage>,
    /// Whose turn it is to read what the tiles say of their scripts.
    reading: tokio::sync::Mutex<()>,
    /// Whose turn it is to run one. They come in the order in which they ask.
    turn: tokio::sync::Mutex<()>,
    connecting: Guided,
    hub: Hub,
    reports: Reports,
    clock: Clock,
    log: Log,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Stage {
    /// Nobody knows yet how the scripts were before this start.
    Begins,
    Goes,
    /// None starts any more, and the one that runs is ended.
    Ends,
}

impl Scripts {
    pub fn new(starter: Arc<Starter>, hub: Hub, reports: Reports, log: Log) -> Self {
        Self(Arc::new(Inner {
            starter,
            schedules: Mutex::default(),
            changed: Notify::new(),
            stage: watch::Sender::new(Stage::Begins),
            reading: tokio::sync::Mutex::default(),
            turn: tokio::sync::Mutex::default(),
            connecting: Guided::new(&connect::CONNECTING, hub.clone(), log.clone()),
            hub,
            reports,
            clock: Clock::new(),
            log,
        }))
    }

    /// What the hub asks of them.
    pub fn answer(&self, kinds: &mut Kinds) {
        #[derive(Deserialize)]
        struct Refresh {
            widget: TileName,
        }
        let this = self.clone();
        kinds.add("refresh", move |Refresh { widget }: Refresh| this.clone().run_now(widget));
        self.answer_connecting(kinds);
    }

    /// Runs each whenever it is time for it, for as long as this is held. `news` are those of the secrets.
    pub async fn keep(self, news: UnboundedReceiver<News>) -> Infallible {
        let mut drafts = 0;
        self.0.reports.tried(Kind::Draft, &mut drafts).await;
        self.recall().await;
        self.read().await;
        // A script may read the one, is told of the other, and may run in the third.
        let Starter { database, allowance, projects, .. } = &*self.0.starter;
        tokio::join!(database.settled(), allowance.measured_once(), projects.settled());
        self.0.stage.send_if_modified(|stage| *stage == Stage::Begins && std::mem::replace(stage, Stage::Goes) == Stage::Begins);
        self.0.reports.changed(Kind::Scripts);
        tokio::join!(self.keep_reading(drafts), self.hear(news), self.run_what_is_due());
        std::future::pending().await
    }

    /// Takes how they were before this start from the hub, which kept it.
    async fn recall(&self) {
        #[derive(Deserialize)]
        struct Before {
            #[serde(flatten)]
            person: Said,
            #[serde(default)]
            widgets: BTreeMap<String, Value>,
        }
        let Inner { hub, log, .. } = &*self.0;
        match Patience::ENDLESS.with(|| hub.get::<Before>(STATUS), |_, _| {}).await {
            Ok(Before { person, widgets }) => {
                self.is_for(&person);
                let known = |(tile, status): (String, Value)| Some((tile.as_str().try_into().ok()?, Status::deserialize(status).ok()?));
                self.schedules().recall(widgets.into_iter().filter_map(known).collect());
            }
            Err(refused) => log.warn("refresh.seed-refused", &[("error", &refused)]),
        }
    }

    /// Takes what the hub says of the person with its answers.
    fn is_for(&self, person: &Said) {
        self.0.starter.person.is(person);
        let zone = self.0.starter.person.zone();
        self.change(|schedules, _| schedules.set_zone(zone));
    }

    /// Whenever the hub was sent the board, what its tiles say of their scripts may be another word too.
    async fn keep_reading(&self, mut drafts: u64) {
        loop {
            self.0.reports.tried(Kind::Draft, &mut drafts).await;
            self.read().await;
        }
    }

    async fn read(&self) {
        let _turn = self.0.reading.lock().await;
        match declared::tiles(&self.0.starter.repository).await {
            Ok(Tiles { scripts: declared, unreadable, use_database }) => {
                self.0.starter.database.is_declared(use_database);
                let is_known = declared.keys().all(|tile| self.schedules().has(tile));
                if !is_known {
                    // The hub takes the data of a tile and the state of its script only when it has the tile.
                    self.0.reports.sent(Kind::Draft).await;
                }
                self.change(|schedules, now| schedules.declare(declared, &unreadable, now));
            }
            Err(error) => self.0.log.warn("refresh.scan-failed", &[("error", &error)]),
        }
    }

    async fn hear(&self, mut news: UnboundedReceiver<News>) {
        while let Some(news) = news.recv().await {
            self.change(|schedules, now| match news {
                News::Entered(secret) if self.0.starter.projects.is_fetch_secret(&secret) => {}
                News::Entered(secret) => schedules.secret_entered(&secret, now),
                News::Changed(secret) => schedules.secret_changed(&secret),
            });
        }
    }

    async fn run_what_is_due(&self) {
        loop {
            let (now, next) = (self.0.clock.now(), self.schedules().next());
            let due_in = next.map(|next| Duration::from_millis(next.0.saturating_sub(now.0).try_into().unwrap_or_default()));
            if due_in.is_none_or(|due_in| !due_in.is_zero()) {
                let _ = timeout(due_in.unwrap_or(LOOK).min(LOOK), self.0.changed.notified()).await;
                continue;
            }
            let _turn = self.0.turn.lock().await;
            if self.is_ending() {
                return;
            }
            // Which one is first may be another by now.
            let Some((tile, script)) = self.change(Schedules::begin) else { continue };
            let Inner { log, starter, .. } = &*self.0;
            log.info("refresh.start", &[("widget", &tile), ("command", &script.script.command)]);
            let begun = tokio::time::Instant::now();
            let ran = starter.refresh(&tile, &script, self.ending()).await;
            let ms = begun.elapsed().as_millis();
            match &ran.came {
                Came::Well => log.info("refresh.done", &[("widget", &tile), ("ms", &ms)]),
                Came::Held(why) => log.warn("refresh.not-started", &[("widget", &tile), ("reason", &why.text)]),
                Came::Waits(why) => log.info("refresh.not-started", &[("widget", &tile), ("reason", &why.text)]),
                Came::Failed(why) => log.warn("refresh.failed", &[("widget", &tile), ("ms", &ms), ("reason", &why.text.lines().last().unwrap_or_default())]),
            }
            self.change(|schedules, now| schedules.ended(&tile, &script, ran, now));
        }
    }

    /// Somebody wants a tile's script to run at once, and waits for it.
    async fn run_now(self, tile: TileName) -> Answer {
        let _ = self.0.stage.subscribe().wait_for(|stage| *stage != Stage::Begins).await;
        // It may have been written a moment ago.
        self.read().await;
        let (asked, answer) = oneshot::channel();
        self.change(|schedules, now| schedules.ask(&tile, asked, now));
        tokio::select! {
            answer = answer => answer.unwrap_or_else(|_| Answer::failed("the runner is shutting down".into())),
            () = self.ending() => Answer::failed("the runner is shutting down".into()),
        }
    }

    /// The person changed a tile's own script, and looks at what comes of it.
    pub async fn wrote(&self, tile: &TileName) {
        self.read().await;
        self.change(|schedules, now| schedules.changed(tile, now));
    }

    /// See [`Schedules::end_window`].
    pub fn end_window(&self, tile: &TileName) -> Result<(Time, bool), NoWindow> {
        let ended = self.change(|schedules, now| schedules.end_window(tile, now));
        if let Ok((_, false)) = ended {
            self.0.log.info("refresh.window-ended", &[("widget", tile)]);
        }
        ended
    }

    /// Why this is no moment to stop the workspace, if it is none.
    pub fn is_busy(&self) -> Option<&'static str> {
        if *self.0.stage.borrow() == Stage::Begins {
            return Some("the refresh scripts have not started yet");
        }
        self.0.connecting.is_going().then_some("a connection is in progress").or_else(|| self.schedules().is_busy(self.0.clock.now()))
    }

    /// None starts by itself until this is dropped.
    pub fn pause(&self) -> impl Drop + use<> {
        struct Paused(Scripts);
        impl Drop for Paused {
            fn drop(&mut self) {
                self.0.change(|schedules, _| schedules.go_on());
            }
        }
        self.change(|schedules, _| schedules.pause());
        Paused(self.clone())
    }

    /// Ends the one that runs, and waits until it is over. None starts any more.
    pub async fn stop(&self) {
        self.0.stage.send_replace(Stage::Ends);
        self.0.connecting.stop().await;
        let _last = self.0.turn.lock().await;
    }

    fn is_ending(&self) -> bool {
        *self.0.stage.borrow() == Stage::Ends
    }

    async fn ending(&self) {
        let _ = self.0.stage.subscribe().wait_for(|stage| *stage == Stage::Ends).await;
    }

    /// How they are, for the hub, whose answer says where their person is now.
    pub fn report(&self) -> impl Report + use<> {
        Statuses { scripts: self.clone(), sent: None }
    }

    fn change<T>(&self, change: impl FnOnce(&mut Schedules, Time) -> T) -> T {
        let changed = change(&mut self.schedules(), self.0.clock.now());
        self.0.changed.notify_one();
        self.0.reports.changed(Kind::Scripts);
        changed
    }

    fn schedules(&self) -> MutexGuard<'_, Schedules> {
        self.0.schedules.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

struct Statuses {
    scripts: Scripts,
    sent: Option<Value>,
}

impl Report for Statuses {
    fn send<'a>(&'a mut self, hub: &'a Hub, anew: bool) -> BoxFuture<'a, Result<bool, NotSent>> {
        async move {
            // Until then it would take away what the hub has.
            if *self.scripts.0.stage.borrow() == Stage::Begins {
                return Ok(false);
            }
            let now = json!({ "widgets": self.scripts.schedules().statuses() });
            if !anew && self.sent.as_ref() == Some(&now) {
                return Ok(false);
            }
            let person = hub.put_for::<Said>(STATUS, &now).await?;
            self.sent = Some(now);
            self.scripts.is_for(&person);
            Ok(true)
        }
        .boxed()
    }
}

#[cfg(test)]
pub mod tests {
    use std::os::unix::fs::PermissionsExt as _;

    use tilee_stand_ins::{Reply, Web};
    use tokio::sync::mpsc::unbounded_channel;

    use super::*;
    use crate::callers::Callers;
    use crate::person::Person;
    use crate::repo::tests::Workspace;
    use crate::reports::Reporter;
    use crate::secrets::Secrets;
    use crate::users::Users;

    /// The scripts of a workspace, none of which runs before they are kept.
    pub fn scripts(workspace: &Workspace, callers: Callers, secrets: Secrets, hub: &Hub, reports: Reports) -> Scripts {
        Scripts::new(starter(workspace, callers, secrets, hub), hub.clone(), reports, Log::new(Box::new(drop)))
    }

    fn starter(workspace: &Workspace, callers: Callers, secrets: Secrets, hub: &Hub) -> Arc<Starter> {
        for user in ["script", "job"] {
            std::fs::create_dir_all(workspace.path(&format!("../{user}-out"))).unwrap();
        }
        Arc::new(Starter {
            repository: Arc::clone(&workspace.repository),
            users: Users::together(),
            callers,
            projects: crate::projects::tests::none(&workspace.repository, &secrets, hub),
            secrets,
            database: crate::database::tests::none(hub),
            allowance: crate::allowance::tests::of_nothing(hub),
            person: Person::default(),
            env: [("PATH".into(), std::env::var("PATH").unwrap())].into(),
            writable: workspace.path(".."),
        })
    }

    /// A workspace whose scripts run, and what its hub is asked.
    pub struct Stand {
        pub workspace: Workspace,
        pub scripts: Scripts,
        pub jobs: Jobs,
        pub callers: Callers,
        pub secrets: Secrets,
        pub hub: Hub,
        pub web: Web,
        kinds: Kinds,
        _going: Vec<tokio::task::AbortHandle>,
    }

    impl Stand {
        /// `before` is how the hub says that the scripts were.
        pub async fn with(tiles: &[(&str, Value, &str)], before: Value) -> Self {
            let (web, hub) = crate::hub::tests::hub(move |asked| {
                let answer = if asked.path == STATUS { before.to_string() } else { "{}".to_owned() };
                std::future::ready(Reply::ok(answer))
            })
            .await;
            let workspace = Workspace::new();
            workspace.prepare(None).await;
            for (tile, manifest, script) in tiles {
                write(&workspace, tile, manifest, script);
            }
            let log = Log::new(Box::new(drop));
            let reports = Reports::new(log.clone());
            let (tell, news) = unbounded_channel();
            let secrets = Secrets::open(workspace.path("../secrets.json"), true, tell, reports.clone(), log.clone()).unwrap();
            let callers = Callers::default();
            let starter = starter(&workspace, callers.clone(), secrets.clone(), &hub);
            let jobs = Jobs::open(Arc::clone(&starter), workspace.path("../jobs.json"), hub.clone(), log.clone()).unwrap();
            let scripts = Scripts::new(starter, hub.clone(), reports.clone(), log);
            let mut reporter = Reporter::new(reports.clone(), hub.clone());
            reporter.add(Kind::Scripts, scripts.report());
            reporter.add(Kind::Secrets, secrets.report());
            let mut kinds = Kinds::default();
            scripts.answer(&mut kinds);
            jobs.answer(&mut kinds);
            secrets.answer(&mut kinds);
            let going = vec![tokio::spawn(reporter.send()).abort_handle(), tokio::spawn(scripts.clone().keep(news)).abort_handle()];
            reports.changed(Kind::Draft);
            Self { workspace, scripts, jobs, callers, secrets, hub, web, kinds, _going: going }
        }

        /// What the hub asks for is carried out.
        pub async fn asks(&self, kind: &str, carried: Value) -> Value {
            let mut trigger = json!({ "id": "t", "type": kind });
            trigger.as_object_mut().unwrap().extend(carried.as_object().unwrap().clone());
            json!(self.kinds.carry_out(serde_json::from_value(trigger).unwrap()).await)
        }

        /// The last thing that the hub was sent at a path and that is as it should be.
        pub async fn sent(&self, path: &str, is_right: impl Fn(&Value) -> bool) -> Value {
            let wait = async {
                loop {
                    let sent = self.web.asked().into_iter().filter(|asked| asked.path == path && asked.method != "GET");
                    if let Some(sent) = sent.filter_map(|asked| serde_json::from_slice(&asked.body).ok()).rfind(|sent| is_right(sent)) {
                        return sent;
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            };
            timeout(Duration::from_secs(20), wait).await.unwrap_or_else(|_| panic!("{path} never came: {:?}", self.scripts.schedules().statuses()))
        }

        pub async fn status(&self, tile: &str, is_right: impl Fn(&Value) -> bool) -> Value {
            self.sent(STATUS, |sent| is_right(&sent["widgets"][tile])).await["widgets"][tile].clone()
        }
    }

    pub fn write(workspace: &Workspace, tile: &str, manifest: &Value, script: &str) {
        let mut whole = json!({ "version": 1, "title": "A" });
        whole.as_object_mut().unwrap().extend(manifest.as_object().unwrap().clone());
        workspace.write(&format!("widgets/{tile}/widget.json"), &whole.to_string());
        let file = format!("widgets/{tile}/a.sh");
        workspace.write(&file, script);
        std::fs::set_permissions(workspace.path(&file), std::fs::Permissions::from_mode(0o775)).unwrap();
    }

    pub fn refresh(secrets: &[&str]) -> Value {
        json!({ "refresh": { "command": "./a.sh one  two", "every": "1h", "secrets": secrets } })
    }

    #[tokio::test]
    async fn a_script_gets_its_folder_its_words_and_its_person() {
        let script = "#!/bin/sh\necho \"$# $2 $(basename $PWD) $BOARD_TIME_ZONE $BOARD_LANGUAGE ${API_KEY-none} ${BOARD_SECRETS_OUT-none}\" >&2; exit 3\n";
        let stand = Stand::with(&[("clock", refresh(&[]), script)], json!({ "timezone": "Europe/Berlin", "language": "de" })).await;
        let status = stand.status("clock", |status| status["ok"] == false).await;
        assert_eq!((&status["message"], status.get("messageSaid")), (&json!("2 two clock Europe/Berlin de none none"), None));
        // Without a word of its own the runner has one.
        write(&stand.workspace, "clock", &refresh(&[]), "#!/bin/sh\nkill -TERM $$\n");
        let answer = stand.asks("refresh", json!({ "widget": "clock" })).await;
        assert_eq!(answer, json!({ "ok": false, "message": "ended by SIGTERM", "messageSaid": { "code": "refresh.signal", "values": { "signal": "SIGTERM" } } }));
        write(&stand.workspace, "clock", &refresh(&[]), "#!/nothing/here\n");
        let answer = stand.asks("refresh", json!({ "widget": "clock" })).await;
        assert_eq!(answer["message"], "could not start: the script or its interpreter (#! line) was not found");
        write(&stand.workspace, "clock", &refresh(&[]), "#!/bin/sh\n");
        assert_eq!(stand.asks("refresh", json!({ "widget": "clock" })).await, json!({ "ok": true, "message": "" }));
        assert_eq!(stand.asks("refresh", json!({ "widget": "other" })).await["message"], "widget \"other\" has no refresh script");
    }

    #[tokio::test]
    async fn a_script_that_ran_before_this_start_waits_for_its_time() {
        let at = Time(Clock::new().now().0 - 60_000);
        let before = json!({ "widgets": { "old": { "ok": true, "lastRun": at, "lastSuccess": at, "message": "" }, "wrong": 7 } });
        let script = "#!/bin/sh\ntouch ran\n";
        let stand = Stand::with(&[("new", refresh(&[]), script), ("old", refresh(&[]), script)], before).await;
        stand.status("new", |status| status["ok"] == true).await;
        assert!(stand.workspace.path("widgets/new/ran").exists() && !stand.workspace.path("widgets/old/ran").exists());
        assert_eq!(stand.status("old", |_| true).await["lastRun"], json!(at));
    }

    #[tokio::test]
    async fn a_script_renews_its_secret_and_never_tells_it() {
        let script = "#!/bin/sh\n[ -n \"$API_KEY\" ] || exit 0\necho API_KEY=second-value > $BOARD_SECRETS_OUT\necho \"it was $API_KEY, now second-value\" >&2; exit 1\n";
        let stand = Stand::with(&[("clock", refresh(&["API_KEY"]), script)], json!({})).await;
        assert_eq!(stand.status("clock", |status| status["ok"] == true).await["missingSecrets"], json!(["API_KEY"]));
        assert_eq!(stand.asks("refresh", json!({ "widget": "clock" })).await["message"], "It ran without API_KEY, which is not set.");
        crate::secrets::tests::set(&stand.secrets, "API_KEY", "first-value");
        let status = stand.status("clock", |status| status["ok"] == false).await;
        assert_eq!(status["message"], "it was [secret API_KEY], now [secret API_KEY]");
        assert_eq!(stand.secrets.values().taken_out_of("first-value second-value"), "first-value [secret API_KEY]");
    }

    #[tokio::test]
    async fn the_one_that_runs_is_ended_with_the_runner() {
        let script = "#!/bin/sh\ntrap 'echo ended > ended; exit' TERM\ntouch begun\nwhile :; do sleep 0.02; done\n";
        let stand = Stand::with(&[("clock", refresh(&[]), script)], json!({})).await;
        assert_eq!(stand.scripts.is_busy(), Some("the refresh scripts have not started yet"));
        while !stand.workspace.path("widgets/clock/begun").exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(stand.scripts.is_busy(), Some("a refresh script runs"));
        stand.scripts.stop().await;
        assert_eq!(stand.workspace.read("widgets/clock/ended"), "ended\n");
        assert_eq!(stand.asks("refresh", json!({ "widget": "clock" })).await["message"], "the runner is shutting down");
    }
}

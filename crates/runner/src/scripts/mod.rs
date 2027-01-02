//! The scripts of tiles: those that fetch a tile's contents again and again, and those that connect it to a service.
//!
//! They all run as one user, one after another: that user keeps nothing from one to the next, so none can wait for
//! another's secrets. Those that run by themselves begin once the hub has said how they were before this start. The long
//! ones that a person starts, the jobs, run beside them as another user, and so do the actions of tiles.

mod actions;
mod connect;
mod declared;
mod internet;
mod jobs;
mod lines;
mod readers;
mod refreshes;
mod runs;
mod schedule;

use std::convert::Infallible;
use std::sync::Arc;

use tilee_log::Log;
use tilee_rules::names::TileName;
use tokio::sync::mpsc::UnboundedReceiver;

use crate::guided::Guided;
use crate::hub::Hub;
use crate::reports::{Kind, Report, Reports};
use crate::secrets::News;
use crate::triggers::Kinds;
pub use actions::Actions;
use declared::Tiles;
pub use declared::{Program, not_startable, secrets as declared_secrets};
pub use internet::Internet;
pub use jobs::Jobs;
pub use readers::{NotProposed, Parts as ReaderParts, Readers, is_in_files};
pub use refreshes::Refreshes;
pub use runs::{Launch, Launcher, NotStarted, Starter, Writable};
pub use schedule::{Declared, Ran};

const STATUS: &str = "/api/workspace/refresh-status";

/// A copy of it is the same one.
#[derive(Clone)]
pub struct Scripts(Arc<Inner>);

struct Inner {
    starter: Arc<Starter>,
    refreshes: Refreshes,
    /// Whose turn it is to read what the tiles say of their scripts.
    reading: tokio::sync::Mutex<()>,
    /// Whose turn it is to run one. They come in the order in which they ask.
    turn: tokio::sync::Mutex<()>,
    connecting: Guided,
    reports: Reports,
    log: Log,
}

impl Scripts {
    pub fn new(starter: Arc<Starter>, hub: Hub, reports: Reports, log: Log) -> Self {
        Self(Arc::new(Inner {
            refreshes: Refreshes::new(STATUS, starter.launcher.person.clone(), hub.clone(), reports.clone(), log.clone()),
            starter,
            reading: tokio::sync::Mutex::default(),
            turn: tokio::sync::Mutex::default(),
            connecting: Guided::new(&connect::CONNECTING, hub, log.clone()),
            reports,
            log,
        }))
    }

    /// Those that fetch a tile's contents.
    pub fn refreshes(&self) -> &Refreshes {
        &self.0.refreshes
    }

    /// What the hub asks of them.
    pub fn answer(&self, kinds: &mut Kinds) {
        let this = self.clone();
        // It may have been written a moment ago.
        self.0.refreshes.answer(kinds, move || {
            let this = this.clone();
            async move { this.read().await }
        });
        self.answer_connecting(kinds);
    }

    /// Runs each whenever it is time for it, for as long as this is held. `news` are those of the secrets.
    pub async fn keep(self, news: UnboundedReceiver<News>) -> Infallible {
        let Inner { starter, refreshes, turn, reports, .. } = &*self.0;
        let mut drafts = 0;
        reports.tried(Kind::Draft, &mut drafts).await;
        refreshes.recall().await;
        self.read().await;
        // A script may read the one, is told of the other, and may run in the third.
        let Starter { database, allowance, projects, .. } = &**starter;
        tokio::join!(database.settled(), allowance.measured_once(), projects.settled());
        refreshes.begin();
        let run = async {
            while let Some(mut due) = refreshes.next(turn).await {
                let ran = starter.refresh(&due.tile, &due.script, due.sent.take(), refreshes.ending()).await;
                due.has(ran);
            }
        };
        tokio::join!(self.keep_reading(drafts), self.hear(news), run);
        std::future::pending().await
    }

    /// Whenever the hub was sent the board, what its tiles say of their scripts may be another word too.
    async fn keep_reading(&self, mut drafts: u64) {
        loop {
            self.0.reports.tried(Kind::Draft, &mut drafts).await;
            self.read().await;
        }
    }

    async fn read(&self) {
        let Inner { starter, refreshes, .. } = &*self.0;
        let _turn = self.0.reading.lock().await;
        match declared::tiles(&starter.repository).await {
            Ok(Tiles { scripts: declared, unreadable, use_database }) => {
                starter.database.is_declared(use_database);
                let is_known = declared.keys().all(|tile| refreshes.has(tile));
                if !is_known {
                    // The hub takes the data of a tile and the state of its script only when it has the tile.
                    self.0.reports.sent(Kind::Draft).await;
                }
                refreshes.declare(declared, &unreadable);
            }
            Err(error) => self.0.log.warn("refresh.scan-failed", &[("error", &error)]),
        }
    }

    async fn hear(&self, mut news: UnboundedReceiver<News>) {
        while let Some(news) = news.recv().await {
            let is_of_a_project = matches!(&news, News::Entered(secret) if self.0.starter.projects.is_fetch_secret(secret));
            if !is_of_a_project {
                self.0.refreshes.hear(&news);
            }
        }
    }

    /// The person changed a tile's own script, and looks at what comes of it.
    pub async fn wrote(&self, tile: &TileName) {
        self.read().await;
        self.0.refreshes.changed(tile);
    }

    /// Why this is no moment to stop the workspace, if it is none.
    pub fn is_busy(&self) -> Option<&'static str> {
        self.0.connecting.is_going().then_some("a connection is in progress").or_else(|| self.0.refreshes.is_busy())
    }

    /// Ends the one that runs, and waits until it is over. None starts any more.
    pub async fn stop(&self) {
        self.0.refreshes.end();
        self.0.connecting.stop().await;
        let _last = self.0.turn.lock().await;
    }

    pub fn report(&self) -> impl Report + use<> {
        self.0.refreshes.report()
    }
}

#[cfg(test)]
pub mod tests {
    use std::os::unix::fs::PermissionsExt as _;
    use std::time::Duration;

    use serde_json::{Value, json};
    use tilee_clock::{Clock, Time};
    use tilee_stand_ins::{Reply, Web};
    use tokio::sync::mpsc::unbounded_channel;
    use tokio::time::timeout;

    use super::*;
    use crate::callers::Callers;
    use crate::person::Person;
    use crate::repo::tests::Workspace;
    use crate::reports::Reporter;
    use crate::secrets::Secrets;
    use crate::settings::StandIns;
    use crate::users::{Seat, User, Users};

    /// The scripts of a workspace, none of which runs before they are kept.
    pub fn scripts(workspace: &Workspace, callers: Callers, secrets: Secrets, hub: &Hub, reports: Reports) -> Scripts {
        Scripts::new(starter(workspace, callers, secrets, hub), hub.clone(), reports, Log::new(Box::new(drop)))
    }

    fn starter(workspace: &Workspace, callers: Callers, secrets: Secrets, hub: &Hub) -> Arc<Starter> {
        let users = Users::together();
        Arc::new(Starter {
            repository: Arc::clone(&workspace.repository),
            projects: crate::projects::tests::none(&workspace.repository, &secrets, hub),
            database: crate::database::tests::none(hub),
            allowance: crate::allowance::tests::of_nothing(hub),
            internet: Internet::default(),
            launcher: Launcher {
                writable: Writable::open(&users, &workspace.path(".."), [User::Script, User::Job].into_iter().chain(Seat::all().map(User::Action))).unwrap(),
                users,
                callers,
                secrets,
                person: Person::default(),
                env: [("PATH".into(), std::env::var("PATH").unwrap())].into(),
            },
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
            let secrets = Secrets::open(workspace.path("../secrets.json"), tell, reports.clone(), log.clone()).unwrap();
            let callers = Callers::default();
            let starter = starter(&workspace, callers.clone(), secrets.clone(), &hub);
            let jobs = Jobs::open(Arc::clone(&starter), workspace.path("../jobs.json"), hub.clone(), log.clone()).unwrap();
            let actions = Actions::open(Arc::clone(&starter), StandIns::default(), hub.clone(), log.clone()).unwrap();
            let scripts = Scripts::new(starter, hub.clone(), reports.clone(), log);
            let mut reporter = Reporter::new(reports.clone(), hub.clone());
            reporter.add(Kind::Scripts, scripts.report());
            reporter.add(Kind::Secrets, secrets.report("/api/workspace/secrets", true));
            let mut kinds = Kinds::default();
            scripts.answer(&mut kinds);
            jobs.answer(&mut kinds);
            actions.answer(&mut kinds);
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
            timeout(Duration::from_secs(20), wait).await.unwrap_or_else(|_| panic!("{path} never came: {:?}", self.scripts.refreshes().schedules().statuses()))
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
        assert_eq!(answer["message"], "couldn’t start: the script or its interpreter (#! line) was not found");
        write(&stand.workspace, "clock", &refresh(&[]), "#!/bin/sh\n");
        assert_eq!(stand.asks("refresh", json!({ "widget": "clock" })).await, json!({ "ok": true, "message": "" }));
        assert_eq!(stand.asks("refresh", json!({ "widget": "other" })).await["message"], "widget \"other\" has no refresh script");
    }

    #[tokio::test]
    async fn a_script_takes_what_was_sent_to_its_tile() {
        let receives = json!({ "refresh": { "command": "./a.sh", "every": "1h", "receives": "json" } });
        let script = "#!/bin/sh\n[ -n \"$BOARD_RECEIVED\" ] || { cat > asked; exit 0; }\n[ -e ignores ] && exit 0\ncat > took; grep -q bad took && { echo 'cannot read it' >&2; exit 1; }; exit 0\n";
        let stand = Stand::with(&[("clock", receives, script)], json!({})).await;
        let sends = |sent: &str| stand.asks("refresh", json!({ "widget": "clock", "sent": sent }));
        // More than a pipe holds.
        let much = format!("[\"{}\"]", "ä".repeat(300_000));
        assert_eq!(sends(&much).await, json!({ "ok": true, "message": "" }));
        assert_eq!((stand.workspace.read("widgets/clock/took") == much, stand.workspace.read("widgets/clock/asked")), (true, String::new()));
        assert_eq!(sends("\"bad\"").await, json!({ "ok": false, "message": "cannot read it" }));
        stand.status("clock", |status| status["message"] == "cannot read it").await;
        // One that reads nothing of it is not waited for.
        stand.workspace.write("widgets/clock/ignores", "");
        assert_eq!(sends(&much).await["ok"], true);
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
        assert_eq!(stand.asks("refresh", json!({ "widget": "clock" })).await["message"], "It ran without API_KEY, which isn’t set.");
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

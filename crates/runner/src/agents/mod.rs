//! The agents of the workspace: which there are, who is signed in, and how a person signs in to one at the page and out of
//! it again.
//!
//! Each is a CLI of its vendor that runs as a user of its own, whose home has its login. The runner never reads a login, and
//! passes on nothing that a CLI prints: only words of its own, and the link and the code that the person needs.

mod activity;
mod antigravity;
mod checked;
mod claude;
mod cli;
mod codex;
mod copilot;
mod failures;
mod grok;
mod heard;
mod looks;
mod opencode;
mod programs;
mod records;
mod run;
mod screen;
mod sessions;
mod signing_in;
mod signing_out;
mod times;

use std::collections::BTreeMap;
use std::convert::Infallible;
use std::io;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use futures_util::FutureExt as _;
use futures_util::future::join_all;
use serde::Deserialize;
use serde_json::{Value, json};
use tilee_clock::Clock;
use tilee_log::Log;
use tilee_rules::agents::Agent;
use tilee_rules::text::one_line;
use tilee_rules::triggers::{AccessSet, Carried, LoginCancel, LoginCode, LoginStart, Logout, Pause, ProgramInstall, ProgramRemove, Resume};
use tokio::sync::{Notify, RwLock};
use tokio::time::timeout;

use self::cli::{Call, Cli, of};
use self::looks::{Looked, State};
use self::programs::Instead;
use self::sessions::Sessions;
use self::times::{NotNow, Times};
use crate::guided::{Guided, Over};
use crate::hub::{Hub, Patience};
use crate::repo::Repository;
use crate::reports::{Kind, Report, Reports, Whole};
use crate::said::say;
use crate::triggers::{Answer, Kinds};
use crate::users::{Command, Output, User, Users};

pub use activity::{Does, command, names_file};
#[cfg(test)]
pub use checked::Variables;
pub use checked::{Checked, FileTools, Subject};
pub use heard::{Call as ToolCall, Event, PATCH, Trace};
pub use programs::{FOLDER as PROGRAMS, Programs, packages};
pub use run::{Outcome, Stop, Task, Trial, Use};

const RECORD: &str = ".board/agent-access.json";
const SESSIONS: &str = ".board-runner/sessions.json";
/// How often each CLI is asked anew how it is. Whatever the runner does itself, it looks at right after.
const LOOK: Duration = Duration::from_secs(60 * 60);
/// While somebody's time runs, the clock is looked at so often: it may be set.
const CLOCK: Duration = Duration::from_secs(30);
/// All of them. A copy of it is the same one.
#[derive(Clone)]
pub struct Agents(Arc<Inner>);

/// As whom their programs are started, and what these get of the runner's environment.
pub struct Starts {
    pub users: Users,
    pub env: BTreeMap<String, String>,
}

struct Inner {
    users: Users,
    /// What their programs get of the runner's environment.
    env: BTreeMap<String, String>,
    /// The runner's own home.
    home: PathBuf,
    /// Where they work.
    repository: Arc<Repository>,
    /// The programs that the person may have put here.
    programs: Programs,
    each: BTreeMap<Agent, Each>,
    times: Mutex<Times>,
    sessions: Mutex<Sessions>,
    /// How long somebody may stay signed in is another time now.
    changed: Notify,
    /// The hub is there again, and may say other times.
    connected: Notify,
    /// Held while the hub is asked for the times, so that what it says last counts last.
    asking: tokio::sync::Mutex<()>,
    signing_in: Guided,
    hub: Hub,
    reports: Reports,
    log: Log,
}

#[derive(Default)]
struct Each {
    /// How it was when it was looked at last.
    state: Mutex<Option<State>>,
    /// Held while it is looked at.
    looking: tokio::sync::Mutex<Looked>,
    /// Held while it is signed out.
    signing_out: tokio::sync::Mutex<()>,
    /// Held by each run of it, and by whoever signs it out.
    in_use: Arc<RwLock<()>>,
    /// What stops these runs.
    runs: Mutex<Vec<Stop>>,
}

/// Why a command of a CLI has said nothing.
enum Silent {
    /// There is no such program.
    Missing,
    /// It took too long.
    Slow,
    Failed(String),
}

impl Agents {
    pub fn open(Starts { users, env }: Starts, home: PathBuf, repository: Arc<Repository>, programs: Programs, hub: Hub, reports: Reports, log: Log) -> io::Result<Self> {
        Ok(Self(Arc::new(Inner {
            users,
            env,
            each: Agent::ALL.into_iter().map(|agent| (agent, Each::default())).collect(),
            times: Mutex::new(Times::open(home.join(RECORD), Clock::new(), log.clone())?),
            sessions: Mutex::new(Sessions::open(home.join(SESSIONS), log.clone())?),
            home,
            repository,
            programs,
            changed: Notify::new(),
            connected: Notify::new(),
            asking: tokio::sync::Mutex::default(),
            signing_in: Guided::new(&signing_in::SIGNING_IN, hub.clone(), log.clone()),
            hub,
            reports,
            log,
        })))
    }

    /// What the hub asks of them.
    pub fn answer(&self, kinds: &mut Kinds) {
        self.0.signing_in.answer(kinds, |LoginCode { login, code }| (login, code), |LoginCancel { login }| login);
        let this = self.clone();
        kinds.add(move |LoginStart { login, agent }| {
            let agents = this.clone();
            this.0.signing_in.begin(login, ("agent", one_line(&agent, 40)), move |guide| {
                async move {
                    match agent.parse() {
                        Ok(agent) => agents.sign_in(agent, guide).await,
                        Err(_) => Over::no("no-such-agent", say!("login.no_such_agent", agent = one_line(&agent, 40))),
                    }
                }
                .boxed()
            });
            std::future::ready(Answer::yes())
        });
        let this = self.clone();
        kinds.add(move |Logout { agent }| this.clone().sign_out_as_asked(agent));
        let this = self.clone();
        kinds.add(move |ProgramInstall { agent }| this.clone().install(agent));
        let this = self.clone();
        kinds.add(move |ProgramRemove { agent }| this.clone().remove(agent));
        self.hear_again::<AccessSet>(kinds);
        self.hear_again::<Pause>(kinds);
        self.hear_again::<Resume>(kinds);
    }

    /// A trigger of this kind says that the hub has another choice of the person's now. All of it is asked for, so that
    /// there is one way by which it comes.
    fn hear_again<T: Carried>(&self, kinds: &mut Kinds) {
        let this = self.clone();
        kinds.add(move |_: T| {
            let this = this.clone();
            async move {
                this.hear_times().await;
                Answer::yes()
            }
        });
    }

    /// How they are.
    pub fn report(&self) -> impl Report + use<> {
        let this = self.clone();
        Whole::new("/api/workspace/agents", move || this.states().map(|states| json!({ "agents": states })))
    }

    /// Nothing until each was looked at once.
    fn states(&self) -> Option<BTreeMap<Agent, State>> {
        let times = self.times();
        let shown = |(&agent, each): (&Agent, &Each)| {
            let mut state = each.state.lock().unwrap_or_else(PoisonError::into_inner).clone()?;
            if let Some(why) = times.stuck(agent) {
                state.detail = why.clone().into();
            }
            if let Some((program, instead)) = self.0.programs.shown(agent) {
                state.program = Some(program);
                if let Some(Instead { is_installed, detail }) = instead {
                    (state.installed, state.signed_in) = (is_installed, None);
                    state.detail = detail.unwrap_or_default();
                }
            }
            Some((agent, state))
        };
        self.0.each.iter().map(shown).collect()
    }

    /// Why the workspace is not to be stopped now.
    pub fn is_busy(&self) -> Option<&'static str> {
        let signs_in = self.0.signing_in.is_going().then_some("a sign-in is in progress");
        signs_in.or_else(|| self.0.programs.is_busy().then_some("an AI's program is being installed"))
    }

    /// The hub is there again: whatever the person chose meanwhile is asked for.
    pub fn connected(&self) {
        self.0.connected.notify_one();
    }

    /// Keeps the runner's word on them right, and signs out whose time is up, for as long as this is held.
    pub async fn keep(self) -> Infallible {
        self.bring_again();
        tokio::join!(self.keep_looking(), self.keep_hearing(), self.keep_time()).0
    }

    async fn keep_looking(&self) -> Infallible {
        loop {
            join_all(Agent::ALL.map(|agent| self.look(agent))).await;
            tokio::time::sleep(LOOK).await;
        }
    }

    async fn keep_hearing(&self) -> Infallible {
        self.0.connected.notified().await;
        loop {
            tokio::select! {
                () = self.hear_times() => self.0.connected.notified().await,
                // The hub is there again just now. There is no need to wait for the next try.
                () = self.0.connected.notified() => {}
            }
        }
    }

    async fn keep_time(&self) -> Infallible {
        loop {
            let (due, next) = self.times().due();
            if !due.is_empty() {
                join_all(due.into_iter().map(|agent| self.time_is_up(agent))).await;
                continue;
            }
            let changed = self.0.changed.notified();
            match next {
                Some(next) => _ = timeout(next.min(CLOCK), changed).await,
                None => changed.await,
            }
        }
    }

    /// Ends the sign-in that is going, and lets a sign-out come to its end.
    pub async fn stop(&self) {
        let sign_outs = join_all(self.0.each.values().map(|each| each.signing_out.lock()));
        tokio::join!(self.0.signing_in.stop(), sign_outs);
    }

    fn times(&self) -> MutexGuard<'_, Times> {
        self.0.times.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn sessions(&self) -> MutexGuard<'_, Sessions> {
        self.0.sessions.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// They are not as they were, for the hub and for whoever watches the time.
    fn changed(&self) {
        self.0.changed.notify_one();
        self.0.reports.changed(Kind::Agents);
    }

    /// Asks the hub how long each may stay signed in, and which are paused, until it says it.
    async fn hear_times(&self) {
        #[derive(Deserialize)]
        struct Said {
            agents: BTreeMap<String, Value>,
        }
        let Inner { hub, log, .. } = &*self.0;
        let _one = self.0.asking.lock().await;
        let ask = || hub.get::<Said>("/api/workspace/agent-access");
        let Said { agents } = Patience::ENDLESS.until_done(ask, |failure, pause| log.warn("access.retry", &[("error", failure), ("retryInMs", &pause.as_millis())])).await;
        let could_run = Agent::ALL.map(|agent| self.times().may_run(agent));
        self.times().told(&agents);
        self.changed();
        for agent in Agent::ALL {
            let refusal = self.times().refuses(agent);
            if let Some(NotNow::Paused(_)) = refusal {
                self.stop_runs(agent, &say!("access.stopped_paused", agent = agent.label()));
            }
        }
        // One that is asked for its models only while it may run could not be asked before.
        for (agent, could_run) in Agent::ALL.into_iter().zip(could_run) {
            if of(agent).models.is_some() && !could_run && self.times().may_run(agent) {
                let this = self.clone();
                tokio::spawn(async move { this.look(agent).await });
            }
        }
    }

    /// Has a CLI carry out a command of its own.
    async fn ask(&self, cli: &Cli, call: &Call) -> Result<Output, Silent> {
        match timeout(call.within, self.0.users.run(User::Agent(cli.agent), self.command(cli, call.program, call.args), Vec::new())).await {
            Ok(Ok(said)) => Ok(said),
            Ok(Err(refusal)) if refusal.is("ENOENT") => Err(Silent::Missing),
            Ok(Err(refusal)) => Err(Silent::Failed(refusal.to_string())),
            Err(_) => Err(Silent::Slow),
        }
    }

    /// One of a CLI's programs, in the home of its user and with its environment.
    fn command(&self, cli: &Cli, program: &str, args: &[&str]) -> Command {
        let own = cli.env.iter().map(|&(name, value)| (name.to_owned(), value.to_owned()));
        Command {
            program: program.to_owned(),
            args: args.iter().map(|&arg| arg.to_owned()).collect(),
            env: self.0.env.clone().into_iter().chain(own).collect(),
            folder: self.0.users.home(User::Agent(cli.agent), &self.0.home),
        }
    }
}

#[cfg(test)]
pub mod tests {
    use std::os::unix::fs::PermissionsExt as _;

    use tempfile::TempDir;
    use tilee_stand_ins::{Reply, Web};

    use super::*;

    /// What a CLI said, and with which exit code.
    pub fn said(exit: i32, out: &str) -> Output {
        Output { exit, out: out.into(), errors: String::new() }
    }

    /// Agents of which only Claude Code is installed, as a shell script that finds its login in a file `in`.
    struct Stand {
        folder: TempDir,
        agents: Agents,
        kinds: Kinds,
        web: Web,
    }

    impl Stand {
        /// `does`: what it does besides saying its version and whether it is signed in.
        async fn new(does: &str) -> Self {
            let folder = tempfile::tempdir().unwrap();
            let program = folder.path().join("claude");
            let script = format!(
                r#"#!/bin/sh
case "$*" in
  --version) echo looked >> looks; echo '2.1.326 (Claude Code)' ;;
  'auth status --json') if [ -e in ]; then echo '{{ "loggedIn": true, "authMethod": "claude.ai" }}'; else echo '{{ "loggedIn": false }}'; fi ;;
{does}
esac
"#
            );
            std::fs::write(&program, script).unwrap();
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
            let (web, hub) = crate::hub::tests::hub(async |_| Reply::ok("{}")).await;
            let log = Log::new(Box::new(drop));
            let env = BTreeMap::from([("PATH".to_owned(), format!("{}:/usr/bin:/bin", folder.path().display()))]);
            let repository = Arc::new(Repository::new(Users::together(), folder.path().join("repo"), folder.path(), log.clone()));
            let agents =
                Agents::open(Starts { users: Users::together(), env }, folder.path().to_owned(), repository, Programs::none(folder.path()), hub, Reports::new(log.clone()), log)
                    .unwrap();
            let mut kinds = Kinds::default();
            agents.answer(&mut kinds);
            Self { folder, agents, kinds, web }
        }

        fn with_a_login(self) -> Self {
            std::fs::write(self.folder.path().join("in"), "").unwrap();
            self
        }

        async fn asks(&self, trigger: Value) -> Value {
            json!(self.kinds.carry_out(serde_json::from_value(trigger).unwrap()).await)
        }

        /// Pastes a code once a sign-in asks for it.
        async fn pastes(&self, agent: &str, code: &str) -> Value {
            let login = format!("lg_{agent}");
            loop {
                let steps: Vec<Value> = self.web.asked().iter().filter_map(|asked| serde_json::from_slice(&asked.body).ok()).collect();
                if let Some(step) = steps.iter().find(|step| step["step"] == "need-code") {
                    let key = serde_json::from_value(step["publicKey"].clone()).unwrap();
                    let mut code = crate::sealed::tests::seal(code, &key, "board-login-code", &login);
                    code.as_object_mut().unwrap().extend([("id".to_owned(), json!("c")), ("type".to_owned(), json!("login-code")), ("login".to_owned(), json!(login))]);
                    return self.asks(code).await;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        }

        /// Signs in to an agent, and says how that ended.
        async fn signs_in(&self, agent: &str) -> Value {
            self.asks(json!({ "id": "t", "type": "login-start", "login": format!("lg_{agent}"), "agent": agent })).await;
            loop {
                let path = format!("/api/workspace/logins/lg_{agent}/steps");
                let mut steps = self.web.asked().into_iter().filter(|asked| asked.path == path);
                let last: Option<Value> = steps.next_back().map(|step| serde_json::from_slice(&step.body).unwrap());
                if let Some(done) = last.filter(|step| step["step"] == "done") {
                    return done;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        }
    }

    #[tokio::test]
    async fn the_hub_hears_of_them_once_each_was_looked_at() {
        let stand = Stand::new("").await.with_a_login();
        for agent in Agent::ALL {
            assert!(stand.agents.states().is_none());
            stand.agents.look(agent).await;
        }
        let states = json!(stand.agents.states().unwrap());
        let claude = json!({
            "installed": true, "version": "2.1.326", "signedIn": true, "method": "subscription", "expiresAt": null, "detail": "",
            "internetLevels": ["off", "search", "sites", "open"], "separationRev": 1, "models": [],
        });
        assert_eq!(states["claude"], claude);
        assert_eq!((&states["codex"]["installed"], &states["codex"]["detail"]), (&json!(false), &json!("ChatGPT is not installed here.")));
        assert_eq!(states["codex"]["detailSaid"], json!({ "code": "agent.not_installed", "values": { "agent": "ChatGPT" } }));
    }

    #[tokio::test]
    async fn whoever_asks_while_it_is_looked_at_shares_the_next_look() {
        let stand = Stand::new("").await;
        join_all((0..5).map(|_| stand.agents.look(Agent::Claude))).await;
        assert_eq!(std::fs::read_to_string(stand.folder.path().join("looks")).unwrap().lines().count(), 2);
    }

    #[tokio::test]
    async fn a_sign_out_says_what_came_of_it() {
        let ask = json!({ "id": "t", "type": "logout", "agent": "claude" });
        let stand = Stand::new("  'auth logout') rm in ;;").await.with_a_login();
        assert_eq!(stand.asks(ask.clone()).await, json!({ "ok": true, "message": "" }));
        let stand = Stand::new("  'auth logout') rm in; exit 3 ;;").await.with_a_login();
        assert_eq!(stand.asks(ask.clone()).await["message"], "Claude's sign-out exited with code 3, but it is signed out now.");
        let stand = Stand::new("  'auth logout') exit 3 ;;").await.with_a_login();
        let there = "Claude's sign-out exited with code 3, and it is still signed in. Sign out in a terminal, as the user claude.";
        assert_eq!(stand.asks(ask).await, json!({ "ok": false, "message": there }));
        assert_eq!(stand.asks(json!({ "id": "t", "type": "logout", "agent": "codex" })).await["message"], "ChatGPT is not installed here.");
        let none = "Server AI has no sign-out command that can run here; sign out in a terminal, as the user opencode.";
        assert_eq!(stand.asks(json!({ "id": "t", "type": "logout", "agent": "server" })).await["message"], none);

        // The same when its time is up: the page shows it with the agent.
        for agent in Agent::ALL {
            stand.agents.look(agent).await;
        }
        stand.agents.time_is_up(Agent::Claude).await;
        let still = "Its time to stay signed in has ended, but it is still signed in after its sign-out (it exited with code 3). The runner tries again; or sign out in a terminal, as the user claude.";
        assert_eq!(json!(stand.agents.states().unwrap())["claude"]["detail"], still);
    }

    #[tokio::test]
    async fn a_sign_in_that_cannot_go_on_at_the_page_says_so() {
        let stand = Stand::new(
            "  'auth login --claudeai') echo 'See https://claude.com/help and http://claude.com/oauth/authorize first.'; echo 'Paste code here if prompted >'; sleep 60 ;;",
        )
        .await;
        let done = stand.signs_in("claude").await;
        assert!(done["message"].as_str().unwrap().starts_with("Claude did not show a sign-in link that can be shown here. Sign in from a terminal"), "{done}");
        assert_eq!(stand.signs_in("server").await["messageSaid"]["values"]["a"]["code"], "login.not_confirmed");
        assert_eq!(stand.signs_in("cursor").await["message"], "There is no AI called \"cursor\".");
        assert!(stand.agents.is_busy().is_none());
    }

    #[tokio::test]
    async fn a_cli_that_says_it_worked_is_not_believed_when_it_is_not_signed_in() {
        let link = "https://claude.com/cai/oauth/authorize?code=true";
        let stand =
            Stand::new(&format!("  'auth login --claudeai') echo '{link} '; echo 'Paste code here >'; head -c 5 > code; echo 'Login successful.'; head -c 1 > code ;;")).await;
        let (done, pasted) = tokio::join!(stand.signs_in("claude"), stand.pastes("claude", "c0de"));
        assert_eq!((&pasted["ok"], &done["message"]), (&json!(true), &json!("Claude said the sign-in worked, but it could not be confirmed. Start the sign-in again.")));
    }

    /// Where it goes is tried in a machine (e2e/workspace/agents.test.ts).
    #[tokio::test]
    async fn an_agent_that_works_with_keys_asks_for_one_first_of_all() {
        let stand = Stand::new("").await;
        let (done, pasted) = tokio::join!(stand.signs_in("opencode"), stand.pastes("opencode", "openrouter sk-or-made-up"));
        assert_eq!((&pasted["ok"], &done["messageSaid"]["code"]), (&json!(true), &json!("login.key_not_kept")));
        assert!(!done.to_string().contains("made-up"));
    }
}

//! A provisioner with everything around it: the repository's own scripts, the stand-in for Docker that their tests use
//! too, and a hub.

use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_clock::Clock;
use tilee_log::Log;
use tilee_rules::provisioning::redact;

use super::hub::{Hub, TOKEN};
use crate::commands::{Ended, run_command};
use crate::provisioner::{Provisioner, Running, start};
use crate::settings::Settings;

pub const IMAGE: &str = "board-workspace:latest";

pub struct World {
    pub docker: Docker,
    pub hub: Hub,
    pub clock: Clock,
    lines: Arc<Mutex<Vec<String>>>,
    given: Vec<(String, String)>,
    is_test_build: bool,
    running: Option<Running>,
    folder: TempDir,
}

impl World {
    /// With removals and sleeping on, unless `given` says otherwise.
    pub async fn new(given: &[(&str, &str)]) -> Self {
        let mut world = Self::before_it_starts(given);
        world.starts();
        world.is_connected().await;
        world
    }

    pub(crate) fn before_it_starts(given: &[(&str, &str)]) -> Self {
        let folder = tempfile::tempdir().unwrap();
        let docker = Docker::new(&folder.path().join("docker"));
        let path = |name: &str| folder.path().join(name).display().to_string();
        std::fs::write(path("token"), format!("{TOKEN}\n")).unwrap();
        std::fs::create_dir(path("state")).unwrap();
        let clock = Clock::new();
        clock.set(Some("2026-11-27T12:00:00Z".parse().unwrap()));
        let ours = [
            ("PROVISION_SOCKET", path("hub.sock")),
            ("PROVISION_TOKEN_FILE", path("token")),
            ("PROVISION_STATE_DIR", path("state")),
            ("PROVISION_SCRIPTS_DIR", concat!(env!("CARGO_MANIFEST_DIR"), "/../../scripts").into()),
            ("PROVISION_DOCKER", docker.program().display().to_string()),
            ("PROVISION_REMOVE", "on".into()),
            ("PROVISION_SLEEP", "on".into()),
            // As scripts/start-provisioner says it, so that no script looks at this machine's own routes.
            ("PROVISION_ROUTES_CHECKED", "10.84.0.0/16".into()),
        ];
        let given = ours.into_iter().chain(given.iter().map(|(name, value)| (*name, (*value).to_owned()))).map(|(name, value)| (name.to_owned(), value)).collect();
        Self { hub: Hub::listen(&folder.path().join("hub.sock")), docker, clock, lines: Arc::default(), given, is_test_build: false, running: None, folder }
    }

    pub(crate) fn built_for_tests(mut self) -> Self {
        self.is_test_build = true;
        self
    }

    pub fn settings(&self) -> Settings {
        // Of two values the later one counts.
        let given: std::collections::HashMap<&str, &str> = self.given.iter().map(|(name, value)| (&**name, &**value)).collect();
        Settings::given(&given.into_iter().collect::<Vec<_>>(), self.is_test_build).unwrap()
    }

    pub fn starts(&mut self) {
        let lines = self.lines.clone();
        let log = Log::new(Box::new(move |line| lines.lock().unwrap().push(redact(&line))));
        self.running = Some(start(self.settings(), self.clock.clone(), log).unwrap());
    }

    pub async fn is_connected(&self) {
        until("a connection", || self.it().hub.connected_since()).await;
    }

    /// Ends the provisioner as a kill does, with everything that it started.
    pub(crate) fn is_killed(&mut self) {
        self.running = None;
    }

    pub async fn restarts(&mut self) {
        self.is_killed();
        self.starts();
        self.is_connected().await;
    }

    pub async fn stops(&mut self) {
        self.is_taken().stop().await;
    }

    /// The running one, for a test that stops it itself.
    pub fn is_taken(&mut self) -> Running {
        self.running.take().expect("it runs")
    }

    /// Another setting, for the next start.
    pub fn sets(&mut self, name: &str, value: &str) {
        self.given.push((name.into(), value.into()));
    }

    pub fn it(&self) -> &Arc<Provisioner> {
        &self.running.as_ref().expect("it runs").provisioner
    }

    pub fn state(&self, name: &str) -> Value {
        serde_json::from_slice::<Value>(&std::fs::read(self.state_file()).unwrap()).unwrap()[name].take()
    }

    pub(crate) fn state_file(&self) -> PathBuf {
        self.folder.path().join("state/state.json")
    }

    pub fn token_file(&self) -> PathBuf {
        self.folder.path().join("token")
    }

    /// The end of a job as the hub was told: its code, or `ok`, and the message.
    pub async fn end(&self, job: usize) -> (String, String) {
        let end = until("the end of a job", || self.hub.end(job)).await;
        (end["code"].as_str().unwrap_or("ok").into(), end["message"].as_str().unwrap().into())
    }

    pub async fn does(&self, kind: &'static str, handle: &str) -> (String, String) {
        self.end(self.hub.queue(kind, handle)).await
    }

    pub async fn makes(&self, handle: &str) {
        let (code, message) = self.does("create", handle).await;
        assert_eq!(code, "ok", "{message}");
    }

    /// The end of a job that fails, with the code that it has.
    pub async fn fails(&self, kind: &'static str, handle: &str, code: &str) -> String {
        let (is, message) = self.does(kind, handle).await;
        assert_eq!(is, code, "{message}");
        message
    }

    /// One of the program's commands, as it is run beside the provisioner.
    pub async fn runs(&self, words: &str) -> Ended {
        run_command(&words.split(' ').collect::<Vec<_>>(), &self.settings(), &mut std::io::empty()).await
    }

    /// And what it says when it does what it was asked.
    pub async fn says(&self, words: &str) -> String {
        let ended = self.runs(words).await;
        assert_eq!((ended.code, &*ended.err), (0, ""), "{words}");
        ended.out
    }

    /// Lets days pass, until everything that is due has been done.
    pub(crate) async fn days_pass(&self, days: i64) {
        self.clock.move_by(days * 24 * 60 * 60 * 1000);
        self.it().round().await;
    }

    pub fn log(&self) -> String {
        self.lines.lock().unwrap().join("\n")
    }

    /// The lines of the log with this event, without their time.
    pub(crate) fn lines_of(&self, event: &str) -> Vec<String> {
        let lines = self.lines.lock().unwrap();
        lines
            .iter()
            .filter_map(|line| line.split_once(&format!(" {event}")))
            .filter(|(_, rest)| rest.is_empty() || rest.starts_with(' '))
            .map(|(_, rest)| rest.trim().to_owned())
            .collect()
    }
}

/// Waits for what comes by itself.
pub async fn until<T>(what: &str, mut is: impl FnMut() -> Option<T>) -> T {
    for _ in 0..6000 {
        if let Some(it) = is() {
            return it;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("this did not come: {what}");
}

/// The stand-in for Docker (`docker.cjs`): a program whose machine is a file.
pub struct Docker {
    folder: PathBuf,
}

impl Docker {
    fn new(folder: &Path) -> Self {
        std::fs::create_dir(folder).unwrap();
        let docker = Self { folder: folder.into() };
        symlink(concat!(env!("CARGO_MANIFEST_DIR"), "/src/tests/docker.cjs"), docker.program()).unwrap();
        // The search path that programs get here knows no Node, but has this folder.
        let path = std::env::var_os("PATH").unwrap();
        let node = std::env::split_paths(&path).map(|folder| folder.join("node")).find(|node| node.is_file()).expect("these tests need Node");
        symlink(node, folder.join("node")).unwrap();
        docker.write(&json!({ "images": { IMAGE: format!("sha256:{}", "a".repeat(64)) }, "containers": {}, "networks": {}, "volumes": {}, "faults": {}, "counter": 0 }));
        docker.has_container("board-hub", json!({}));
        docker
    }

    fn program(&self) -> PathBuf {
        self.folder.join("docker")
    }

    pub fn read(&self) -> Value {
        serde_json::from_slice(&std::fs::read(self.folder.join("state.json")).unwrap()).unwrap()
    }

    fn write(&self, machine: &Value) {
        tilee_disk::replace(&self.folder.join("state.json"), machine.to_string().as_bytes()).unwrap();
    }

    /// Changes something on the machine by hand.
    pub fn change(&self, change: impl FnOnce(&mut Value)) {
        let mut machine = self.read();
        change(&mut machine);
        self.write(&machine);
    }

    pub(crate) fn has_container(&self, name: &str, labels: Value) {
        self.change(|machine| {
            let number = machine["counter"].as_u64().unwrap() + 1;
            machine["counter"] = number.into();
            machine["containers"][name] = json!({
                "id": format!("{number:04x}{}", "c".repeat(60)), "name": name, "image": format!("sha256:{}", "b".repeat(64)), "labels": labels, "running": true, "memory": 0,
                "startedAt": "2026-11-01T00:00:00Z", "env": [], "networks": [], "mounts": [], "args": [],
            });
        });
    }

    /// A workspace as somebody makes it by hand.
    pub fn has_workspace(&self, handle: &str) {
        let (name, labels) = (format!("board-ws-{handle}"), json!({ "board.workspace": handle }));
        self.has_container(&name, labels.clone());
        self.change(|machine| {
            machine["networks"][&name] = json!({ "id": "e".repeat(64), "name": name, "labels": labels, "containers": [name], "subnet": "172.18.0.0/16" });
            for of in ["repo", "home", "db", "files"] {
                let volume = format!("{name}-{of}");
                machine["volumes"][&volume] = json!({ "name": volume, "labels": labels, "createdAt": "2026-11-01T00:00:00Z" });
            }
        });
    }

    /// What is wrong with Docker from now on.
    pub fn fault(&self, name: &str, value: Value) {
        self.change(|machine| machine["faults"][name] = value);
    }

    /// Whole at once: a call that is made meanwhile must not read half of it.
    fn says(&self, name: &str, call: &str) {
        tilee_disk::replace(&self.folder.join(name), call.as_bytes()).unwrap();
    }

    /// Every call that begins with these words fails.
    pub fn fails(&self, call: &str) {
        self.says("fails", call);
    }

    /// Every call that begins with these words waits until it is let go.
    pub fn holds(&self, call: &str) {
        self.says("holds", call);
    }

    /// The same, but only once a call that begins with the first words was made.
    pub(crate) fn holds_after(&self, first: &str, call: &str) {
        self.says("after", first);
        self.holds(call);
    }

    /// The machine's routes cannot be read, as from inside a container.
    pub(crate) fn has_no_routes(&self) {
        symlink("/bin/false", self.folder.join("ip")).unwrap();
    }

    pub(crate) fn started_long_ago(&self, handle: &str) {
        self.change(|machine| machine["containers"][format!("board-ws-{handle}")]["startedAt"] = "2026-11-01T00:00:00Z".into());
    }

    pub async fn is_held(&self) {
        until("a held call", || self.folder.join("held").exists().then_some(())).await;
    }

    pub(crate) fn lets_go(&self) {
        std::fs::remove_file(self.folder.join("holds")).unwrap();
        std::fs::remove_file(self.folder.join("held")).unwrap();
    }

    /// The names of the `containers`, the hub's left out, the `networks` or the `volumes`.
    pub fn has(&self, what: &str) -> Vec<String> {
        let mut names: Vec<_> = self.read()[what].as_object().unwrap().keys().filter(|name| *name != "board-hub").cloned().collect();
        names.sort();
        names
    }

    pub fn container(&self, handle: &str) -> Value {
        self.read()["containers"][format!("board-ws-{handle}")].take()
    }

    /// Every call so far: its arguments, its environment and what came on its input.
    pub fn calls(&self) -> Vec<Value> {
        let calls = std::fs::read_to_string(self.folder.join("calls.jsonl")).unwrap_or_default();
        calls.lines().map(|line| serde_json::from_str(line).unwrap()).collect()
    }

    pub fn arguments(&self) -> Vec<String> {
        self.calls().iter().map(|call| call["args"].as_array().unwrap().iter().map(|word| word.as_str().unwrap()).collect::<Vec<_>>().join(" ")).collect()
    }

    pub(crate) fn forgets_the_calls(&self) {
        _ = std::fs::remove_file(self.folder.join("calls.jsonl"));
    }
}

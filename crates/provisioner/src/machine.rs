//! The machine that the workspaces are on. This alone knows Docker, what the parts of a workspace are called and which
//! labels they have, and the two scripts that make and remove one.
//!
//! What Docker says is read, and what it does not say is an error and never read as "nothing": whoever hears that there
//! is no container goes on to delete volumes.

mod program;

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context as _, Result, anyhow, bail};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tilee_clock::Time;
use tilee_rules::addresses::Handle;
use tilee_rules::provisioning::{Step, WorkspaceToken, redact};
use tokio::process::Command;

use self::program::Ran;
use crate::settings::Settings;
use crate::state::{Named, Removing, Volume};

/// Everything of a workspace has it, with the handle.
pub(crate) const WORKSPACE: &str = "board.workspace";
/// Everything that a provisioner makes has it, with the name of its machine.
pub(crate) const PROVISIONED: &str = "board.provisioned";

/// An empty folder of the image, so that no settings of Docker's apply.
const DOCKER_CONFIG: &str = "/opt/board-provisioner/docker-config";

/// How long Docker may take to answer.
const DOCKERS_TIME: Duration = Duration::from_secs(60);
const MAKING: Duration = Duration::from_secs(8 * 60);
const REMOVING: Duration = Duration::from_secs(4 * 60);

/// How long a container that says nothing of it has to stop by itself. Its database needs the time.
const STOP_SECONDS: i64 = 30;
/// And the most that one may ask for, so that Docker answers in time.
const MOST_STOP_SECONDS: i64 = 45;
/// The exit code of a container that Docker had to kill.
const KILLED: i64 = 137;

/// The scripts end with it when something has the workspace's name that is not this machine's, or not that container.
const ANOTHERS: i32 = 3;

/// What Docker calls a container or a network for good. A name can be another one's tomorrow.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub(crate) struct DockerId(String);

impl TryFrom<String> for DockerId {
    type Error = anyhow::Error;

    fn try_from(text: String) -> Result<Self> {
        if text.len() != 64 || !text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')) {
            bail!("{text:?} is no id of Docker's");
        }
        Ok(Self(text))
    }
}

impl From<DockerId> for String {
    fn from(id: DockerId) -> Self {
        id.0
    }
}

impl DockerId {
    /// As people read it.
    pub fn short(&self) -> &str {
        &self.0[..12]
    }
}

pub(crate) fn container_of(handle: &Handle) -> String {
    format!("board-ws-{handle}")
}

pub(crate) fn volumes_of(handle: &Handle) -> [String; 4] {
    ["repo", "home", "db", "files"].map(|of| format!("board-ws-{handle}-{of}"))
}

#[derive(Clone, Debug)]
pub(crate) struct Container {
    pub id: DockerId,
    pub name: String,
    /// Its image's id.
    pub image: String,
    pub running: bool,
    /// Its limit, in bytes; 0 without one.
    pub memory: u64,
    pub started: Option<Time>,
    /// How many seconds it has to stop by itself.
    pub stop_seconds: i64,
    /// Whether it has this machine's label.
    pub made_here: bool,
    /// Whose workspace it is, when both its name and its label say so.
    pub workspace_of: Option<Handle>,
    /// Whose it is by its label alone.
    labelled: Option<String>,
}

impl Container {
    /// What it counts toward the budget: one without a limit as much as one that is made here.
    pub fn counts(&self, settings: &Settings) -> u64 {
        if self.memory > 0 { self.memory } else { settings.memory.bytes }
    }
}

/// The workspaces of the machine, whoever made them, and whether its hub runs.
pub(crate) struct Census {
    pub workspaces: Vec<(Handle, Container)>,
    pub hub_runs: bool,
}

impl Census {
    /// How many workspaces count toward the memory budget, and what they take of it together: where workspaces sleep,
    /// those that run, and else all of them. The workspace that is asked about is left out.
    pub fn counted(&self, settings: &Settings, but: Option<&Handle>) -> (usize, u64) {
        let counted = self.workspaces.iter().filter(|(handle, container)| Some(handle) != but && (container.running || !settings.sleeps));
        counted.fold((0, 0), |(many, bytes), (_, container)| (many + 1, bytes + container.counts(settings)))
    }
}

/// What there is under the names of one workspace, whoever made it.
pub(crate) struct Found {
    pub container: Option<Container>,
    pub network: Option<Network>,
    pub volumes: Vec<FoundVolume>,
    /// The name of a container that stands where the one that prepares the volumes would, and is not that.
    pub in_the_way: Option<String>,
}

pub(crate) struct Network {
    pub id: DockerId,
    pub name: String,
    pub made_here: bool,
}

pub(crate) struct FoundVolume {
    pub name: String,
    pub made_here: bool,
    /// Whether it has this workspace's label.
    pub of_workspace: bool,
    created_at: String,
}

/// What became of a volume that was put down for deletion.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Still {
    There,
    Gone,
    /// One that was made under its name since.
    Another,
    /// It has no longer the label by which it may be deleted.
    Unlabelled,
}

/// A script that did not do its work.
#[derive(Debug)]
pub(crate) struct ScriptFailed {
    /// It met something that is not this machine's to change, and changed nothing.
    pub met_anothers: bool,
    /// How far the making of a workspace was.
    pub step: Option<Step>,
    pub how: String,
    /// The end of what it said about it.
    pub said: String,
}

/// By what a workspace is removed.
pub(crate) enum By<'a> {
    /// The label of what this machine made, which the script looks at once more as it acts.
    Label,
    /// The container that the administrator adopted.
    Container(&'a DockerId),
}

pub(crate) struct Machine {
    settings: Arc<Settings>,
}

impl Machine {
    pub fn new(settings: Arc<Settings>) -> Self {
        Self { settings }
    }

    /// Every workspace, or those that run. It costs Docker a description of each.
    pub(crate) async fn census(&self, only_running: bool) -> Result<Census> {
        let listed = self.ask(if only_running { &["container", "ls", "--quiet", "--no-trunc"] } else { &["container", "ls", "--all", "--quiet", "--no-trunc"] }).await?;
        let ids: Vec<&str> = listed.split_whitespace().collect();
        let containers = if ids.is_empty() { vec![] } else { self.containers(&ids).await? };
        let hub_runs = containers.iter().any(|container| container.name == self.settings.hub_container && container.running);
        let workspaces = containers.into_iter().filter_map(|container| Some((container.workspace_of.clone()?, container))).collect();
        Ok(Census { workspaces, hub_runs })
    }

    pub async fn look(&self, handle: &Handle) -> Result<Found> {
        let (own, preparing) = (container_of(handle), format!("board-prep-{handle}"));
        let mut containers = self.containers(&[&own, &preparing]).await?;
        let mut take = |name: &str| containers.iter().position(|container| container.name == name).map(|at| containers.swap_remove(at));
        let (container, preparing) = (take(&own), take(&preparing));
        let volumes = self.volumes(&volumes_of(handle)).await?.into_iter().map(|volume| FoundVolume {
            made_here: volume.has(PROVISIONED, &self.settings.machine),
            of_workspace: volume.has(WORKSPACE, handle),
            name: volume.name,
            created_at: volume.created_at,
        });
        Ok(Found {
            container,
            network: self.network(&own).await?,
            volumes: volumes.collect(),
            // It is short-lived, and what one that was killed left behind the script removes.
            in_the_way: preparing.filter(|preparing| preparing.labelled.as_deref() != Some(handle)).map(|preparing| preparing.name),
        })
    }

    /// The container of a workspace's name, whoever made it.
    pub async fn container(&self, handle: &Handle) -> Result<Option<Container>> {
        self.containers(&[&container_of(handle)]).await.map(|found| found.into_iter().next())
    }

    /// Whether there is the image that workspaces are made of. None is ever fetched.
    pub(crate) async fn has_image(&self) -> Result<bool> {
        let ran = self.docker(&["image", "inspect", "--format", "{{.Id}}", &self.settings.image]).await?;
        match ran.is_ok() {
            true => Ok(!ran.out.trim().is_empty()),
            false if ran.err.to_lowercase().contains("no such image") => Ok(false),
            false => Err(failed(&["image", "inspect"], &ran)),
        }
    }

    /// Makes the workspace, or makes it again on what is there of it, and tells how far it is.
    pub async fn make(&self, handle: &Handle, token: &WorkspaceToken, mut on_step: impl FnMut(Step)) -> Result<(), ScriptFailed> {
        let mut last = None;
        let arguments = [handle, "--token-stdin", "--managed", &self.settings.machine, "--no-mark", "--no-wait", "--progress"];
        // By its input: an argument or an environment can be read by others on the machine.
        let input = format!("{}\n", token.secret());
        let made = self.script("add-workspace", &arguments, &input, MAKING, |line| {
            let step = line.strip_prefix("progress ").and_then(|step| serde_json::from_value(step.into()).ok());
            if let Some(step) = step {
                last = Some(step);
                on_step(step);
            }
        });
        made.await.map_err(|failed| ScriptFailed { step: last, ..failed })
    }

    /// Removes the container and the network of a workspace. Its volumes stay.
    pub async fn remove(&self, handle: &Handle, by: By<'_>) -> Result<(), ScriptFailed> {
        let by = match by {
            By::Label => ["--managed", &*self.settings.machine],
            By::Container(id) => ["--container-id", &*id.0],
        };
        self.script("remove-workspace", &[handle, "--no-revoke", by[0], by[1]], "", REMOVING, |_| ()).await
    }

    /// Which of those that a removal was to take are gone, whatever has their names now.
    pub(crate) async fn what_went(&self, removing: &Removing) -> Result<Vec<String>> {
        let mut gone = vec![];
        if let Some(Named { name, id }) = &removing.container
            && self.containers(&[&id.0]).await?.is_empty()
        {
            gone.push(format!("container {name}"));
        }
        if let Some(Named { name, id }) = &removing.network
            && self.network(name).await?.is_none_or(|now| now.id != *id)
        {
            gone.push(format!("network {name}"));
        }
        Ok(gone)
    }

    /// Starts a container as it is.
    pub async fn start(&self, container: &Container) -> Result<()> {
        self.ask(&["start", &container.id.0]).await.map(drop)
    }

    /// Stops a container. False when it did not stop by itself in its time and was killed.
    pub async fn stop(&self, container: &Container) -> Result<bool> {
        let (seconds, id) = (container.stop_seconds.to_string(), &*container.id.0);
        self.ask(&["stop", "--time", &seconds, id]).await?;
        let after = self.docker(&["container", "inspect", "--format", "{{.State.ExitCode}}", id]).await;
        Ok(after.is_ok_and(|ran| ran.out.trim().parse() != Ok(KILLED)))
    }

    /// How a volume is put down for deletion: as it is now, and with the label by which it is recognised.
    pub(crate) fn put_down(&self, volume: &FoundVolume, handle: &Handle) -> Volume {
        let (label, value) = if volume.made_here { (PROVISIONED, &*self.settings.machine) } else { (WORKSPACE, &**handle) };
        Volume { name: volume.name.clone(), created_at: volume.created_at.clone(), label: label.into(), value: value.into(), deleting_since: None }
    }

    /// What became of volumes that were put down for deletion.
    pub async fn still(&self, volumes: &[Volume]) -> Result<Vec<Still>> {
        let names: Vec<String> = volumes.iter().map(|volume| volume.name.clone()).collect();
        let found = self.volumes(&names).await?;
        let still = volumes.iter().map(|volume| match found.iter().find(|found| found.name == volume.name) {
            None => Still::Gone,
            Some(found) if found.created_at != volume.created_at => Still::Another,
            Some(found) if !found.has(&volume.label, &volume.value) => Still::Unlabelled,
            Some(_) => Still::There,
        });
        Ok(still.collect())
    }

    /// Docker refuses this for a volume that any container still uses.
    pub(crate) async fn delete_volume(&self, volume: &Volume) -> Result<()> {
        self.ask(&["volume", "rm", &volume.name]).await.map(drop)
    }

    /// The containers of these names or whole ids that there are.
    async fn containers(&self, wanted: &[&str]) -> Result<Vec<Container>> {
        let ran = self.docker(&[&["container", "inspect"], wanted].concat()).await?;
        if !ran.is_ok() && !only_missing(&ran.err) {
            return Err(failed(&["container", "inspect"], &ran));
        }
        let containers = read::<Inspected>("container inspect", &ran.out)?.into_iter().map(|inspected| self.read_container(inspected));
        // Docker also takes the beginning of an id.
        let is_wanted = |container: &Container| wanted.contains(&&*container.name) || wanted.contains(&&*container.id.0);
        containers.filter(|container| container.as_ref().map_or(true, is_wanted)).collect()
    }

    fn read_container(&self, inspected: Inspected) -> Result<Container> {
        let (config, state) = (inspected.config, inspected.state);
        let name = inspected.name.trim_start_matches('/').to_owned();
        let label = |label: &str| config.labels.as_ref().and_then(|labels| labels.get(label));
        let named: Option<Handle> = name.strip_prefix("board-ws-").and_then(|handle| handle.try_into().ok());
        Ok(Container {
            id: inspected.id.try_into()?,
            image: inspected.image,
            running: state.running,
            memory: u64::try_from(inspected.host_config.memory).unwrap_or(0),
            // Docker writes the year 1 for one that never did.
            started: state.started_at.parse().ok().filter(|at| *at > Time(0)),
            stop_seconds: config.stop_timeout.filter(|seconds| *seconds >= 0).unwrap_or(STOP_SECONDS).min(MOST_STOP_SECONDS),
            made_here: label(PROVISIONED).is_some_and(|machine| **machine == *self.settings.machine),
            workspace_of: named.filter(|handle| label(WORKSPACE).is_some_and(|of| **of == **handle)),
            labelled: label(WORKSPACE).cloned(),
            name,
        })
    }

    async fn network(&self, name: &str) -> Result<Option<Network>> {
        let listed = self.ask(&["network", "ls", "--no-trunc", "--format", "{{.Name}}"]).await?;
        if !listed.lines().any(|there| there.trim() == name) {
            return Ok(None);
        }
        let inspected = read::<InspectedNetwork>("network inspect", &self.ask(&["network", "inspect", name]).await?)?;
        let Some(network) = inspected.into_iter().find(|network| network.name == name) else { return Ok(None) };
        let made_here = network.labels.is_some_and(|labels| labels.get(PROVISIONED).is_some_and(|machine| **machine == *self.settings.machine));
        Ok(Some(Network { id: network.id.try_into()?, name: network.name, made_here }))
    }

    async fn volumes(&self, wanted: &[String]) -> Result<Vec<InspectedVolume>> {
        let listed = self.ask(&["volume", "ls", "--quiet"]).await?;
        let there: Vec<&str> = listed.lines().map(str::trim).filter(|name| wanted.iter().any(|wanted| wanted == name)).collect();
        if there.is_empty() {
            return Ok(vec![]);
        }
        read("volume inspect", &self.ask(&[&["volume", "inspect"], &*there].concat()).await?)
    }

    /// What Docker answers; an error when it does not do what it is asked.
    async fn ask(&self, arguments: &[&str]) -> Result<String> {
        let ran = self.docker(arguments).await?;
        if ran.is_ok() { Ok(ran.out) } else { Err(failed(arguments, &ran)) }
    }

    async fn docker(&self, arguments: &[&str]) -> Result<Ran> {
        let mut docker = self.program(&self.settings.docker);
        docker.args(arguments);
        program::run(docker, "", DOCKERS_TIME, |_| ()).await
    }

    async fn script(&self, name: &str, arguments: &[&str], input: &str, within: Duration, on_line: impl FnMut(&str)) -> Result<(), ScriptFailed> {
        let settings = &*self.settings;
        let mut bash = self.program(Path::new("/bin/bash"));
        bash.arg(settings.scripts_dir.join(name)).args(arguments).envs([
            ("BOARD_HUB_CONTAINER", &*settings.hub_container),
            ("BOARD_WORKSPACE_IMAGE", &settings.image),
            ("BOARD_WS_MEMORY", &settings.memory.text),
            ("BOARD_WS_CPUS", &settings.cpus),
            ("BOARD_WS_PIDS", &settings.pids.to_string()),
            ("BOARD_WS_ALLOWANCE", &settings.allowance.text),
            ("BOARD_WS_SUBNETS", &settings.subnets),
            ("BOARD_WS_SUBNET_SIZE", &settings.subnet_size),
        ]);
        if !settings.routes_checked.is_empty() {
            bash.env("BOARD_WS_ROUTES_CHECKED", &settings.routes_checked);
        }
        let failed = |met_anothers, how: String, said: &str| ScriptFailed { met_anothers, step: None, how, said: last_words(said) };
        match program::run(bash, input, within, on_line).await {
            Err(error) => Err(failed(false, format!("{error:#}"), "")),
            Ok(ran) if ran.is_ok() => Ok(()),
            Ok(ran) => Err(failed(ran.code() == Some(ANOTHERS), ran.ended.to_string(), &ran.err)),
        }
    }

    /// A program with the whole environment that every program gets here. Nothing in it is this program's own.
    fn program(&self, program: &Path) -> Command {
        let mut path = "/usr/local/bin:/usr/bin:/bin".to_owned();
        if let Some(dockers) = self.settings.docker.parent().filter(|folder| *folder != Path::new("/usr/local/bin")) {
            path = format!("{}:{path}", dockers.display());
        }
        let mut command = Command::new(program);
        command.env_clear().envs([
            ("PATH", &*path),
            ("HOME", "/tmp"),
            ("TMPDIR", "/tmp"),
            ("LANG", "C.UTF-8"),
            ("DOCKER_HOST", "unix:///var/run/docker.sock"),
            ("DOCKER_CONFIG", DOCKER_CONFIG),
        ]);
        command
    }
}

fn failed(arguments: &[&str], ran: &Ran) -> anyhow::Error {
    let lines: Vec<&str> = ran.err.trim().lines().collect();
    let said: String = lines[lines.len().saturating_sub(2)..].join(" ").chars().take(300).collect();
    let why = if said.is_empty() { format!("it {}", ran.ended) } else { said };
    // The command, such as `container inspect` or `start`, without what it was for.
    let command: Vec<&str> = arguments.iter().copied().take(2).take_while(|word| word.bytes().all(|byte| byte.is_ascii_lowercase())).collect();
    anyhow!("docker {} failed: {why}", command.join(" "))
}

/// Whether Docker described all it was asked for but containers that do not exist. When it cannot be reached at all, it
/// writes an empty list as well and ends with the same code.
fn only_missing(said: &str) -> bool {
    let mut lines = said.lines().filter(|line| !line.trim().is_empty()).peekable();
    lines.peek().is_some() && lines.all(|line| line.to_lowercase().contains("no such container"))
}

/// The end of what a script said, without a token, short enough for one line.
fn last_words(said: &str) -> String {
    const MOST: usize = 360;
    let said = redact(said);
    let lines: Vec<&str> = said.lines().map(str::trim).filter(|line| !line.is_empty()).collect();
    let end = lines[lines.len().saturating_sub(4)..].join(" / ");
    match end.char_indices().nth_back(MOST - 1) {
        Some((at, _)) if at > 0 => format!("…{}", &end[at..]),
        _ => end,
    }
}

fn read<T: DeserializeOwned>(asked: &str, answer: &str) -> Result<Vec<T>> {
    serde_json::from_str(answer).with_context(|| format!("docker {asked} gave no list as expected"))
}

// What is read of Docker's descriptions.

#[derive(Default, Deserialize)]
#[serde(rename_all = "PascalCase", default)]
struct Inspected {
    id: String,
    name: String,
    image: String,
    config: Config,
    state: Running,
    host_config: HostConfig,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "PascalCase", default)]
struct Config {
    labels: Option<BTreeMap<String, String>>,
    stop_timeout: Option<i64>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "PascalCase", default)]
struct Running {
    running: bool,
    started_at: String,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "PascalCase", default)]
struct HostConfig {
    memory: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct InspectedNetwork {
    id: String,
    name: String,
    labels: Option<BTreeMap<String, String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct InspectedVolume {
    name: String,
    created_at: String,
    labels: Option<BTreeMap<String, String>>,
}

impl InspectedVolume {
    fn has(&self, label: &str, value: &str) -> bool {
        self.labels.as_ref().and_then(|labels| labels.get(label)).is_some_and(|is| is == value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn docker_says_that_there_is_none_only_in_these_words() {
        assert!(only_missing("Error: No such container: board-ws-ann\nError response from daemon: no such container: board-prep-ann\n"));
        for said in ["", "\n", "Cannot connect to the Docker daemon", "Error: No such container: a\npermission denied"] {
            assert!(!only_missing(said), "{said:?}");
        }
    }

    #[test]
    fn what_docker_describes_is_that_container_only_when_name_and_label_say_so() {
        let machine = Machine::new(Arc::new(Settings::given(&[("PROVISION_MACHINE", "second")], false).unwrap()));
        let read = |name: &str, labels: &str, more: &str| {
            let text = format!(r#"[{{"Id":"{}","Name":"/{name}","Config":{{"Labels":{labels}}}{more}}}]"#, "a".repeat(64));
            machine.read_container(super::read::<Inspected>("container inspect", &text).unwrap().remove(0)).unwrap()
        };
        let ann = read("board-ws-ann", r#"{"board.workspace":"ann","board.provisioned":"second"}"#, r#","State":{"Running":true,"StartedAt":"2026-12-24T07:00:00.123456789Z"}"#);
        assert_eq!((ann.workspace_of.as_deref(), ann.made_here, ann.running, ann.started.unwrap().to_string()), (Some("ann"), true, true, "2026-12-24T07:00:00.123Z".into()));
        for (name, labels) in
            [("board-ws-ann", "null"), ("board-ws-ann", r#"{"board.workspace":"bob"}"#), ("ann", r#"{"board.workspace":"ann"}"#), ("board-ws-Ann", r#"{"board.workspace":"Ann"}"#)]
        {
            assert!(read(name, labels, "").workspace_of.is_none(), "{name} {labels}");
        }
        // One made by another provisioner is not this one's, and one that never started has no time.
        let other = read("board-ws-ann", r#"{"board.workspace":"ann","board.provisioned":"main"}"#, r#","State":{"StartedAt":"0001-01-01T00:00:00Z"}"#);
        assert_eq!((other.made_here, other.started), (false, None));
        for (stop_timeout, seconds) in [("null", 30), ("10", 10), ("600", 45), ("-1", 30)] {
            let text = format!(r#"[{{"Id":"{}","Name":"/x","Config":{{"StopTimeout":{stop_timeout}}}}}]"#, "a".repeat(64));
            let container = machine.read_container(super::read::<Inspected>("container inspect", &text).unwrap().remove(0)).unwrap();
            assert_eq!(container.stop_seconds, seconds);
        }
    }

    #[test]
    fn of_what_a_script_said_its_end_is_told_without_a_token() {
        assert_eq!(last_words("one\ntwo\n\n three \nfour\nfive\n"), "two / three / four / five");
        assert_eq!(last_words(&format!("no bw_{}\n", "t".repeat(43))), "no [token]");
        let long = last_words(&format!("{}end", "ä".repeat(500)));
        assert!(long.starts_with("…ä") && long.ends_with("end") && long.chars().count() == 361);
    }
}

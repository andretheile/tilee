//! The server that is looked after: its folder, its programs as Docker has them, and the release's scripts for it.

use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::anyhow;
use semver::Version;
use tilee_setup::{Person, Runs};
use tokio::time::{Instant, sleep};

use crate::program::{Failed, Program};
use crate::settings::{self, Settings};
use crate::talk::{Done, Ended};

/// The volume with its folder.
pub const VOLUME: &str = "tilee";

/// What compose/proxy.yaml calls its container, compose/tailscale.yaml its own, and this program the one that sends copies of
/// the backups away at night.
pub const CADDY: &str = "board-caddy";
pub const TUNNEL: &str = "board-tailscale";
pub const NIGHTS: &str = "board-copies";

/// How long until something is tried again.
pub const PAUSE: Duration = Duration::from_secs(5);

/// How each container, volume or network is listed that may be a workspace's, and each container beside that.
const OF_WORKSPACE: &str = "{{.Label \"board.workspace\"}}{{.Label \"board.aside\"}}|{{.Label \"board.provisioned\"}}";
const CONTAINER: &str = "{{.Names}}|{{.ID}}|{{.State}}|{{.Status}}|{{.Label \"com.docker.compose.project.working_dir\"}}|{{.Label \"board.role\"}}";

/// It was not so within the time there was for it.
pub struct TooLong;

pub struct Server {
    /// The release's files and `.env`, in the volume "tilee", at the path that it has on the machine.
    pub folder: PathBuf,
    /// Where that volume is for this program.
    pub mounted: PathBuf,
    /// The release's files in this program's own image, and that image.
    pub release: PathBuf,
    pub image: String,
    /// The repository whose releases it takes; none where it has images that were built here.
    pub repository: Option<String>,
    pub hub: String,
    pub provisioner: String,
    /// Where Docker's socket is on the machine.
    pub socket: String,
    /// How long anything is waited for, where that is given: the tests have no patience.
    pub patience: Option<Duration>,
}

/// A container, without what changes by itself: how long it has been as it is.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Container {
    pub name: String,
    id: String,
    /// `running`, `exited` or another word of Docker's.
    pub state: String,
    /// What it says of itself, if it says anything: `healthy`, `unhealthy` or `health: starting`.
    health: String,
    /// The folder that Compose made it from.
    pub from: String,
    role: String,
    marks: Marks,
}

/// What says of something in Docker that it belongs to a workspace: whose, and which machine's provisioner made it.
#[derive(Clone, PartialEq, Eq, Debug)]
struct Marks {
    workspace: String,
    made_by: String,
}

impl Server {
    pub fn from_env() -> Self {
        let given = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty());
        let or = |name: &str, usual: &str| given(name).unwrap_or_else(|| usual.to_owned());
        Self {
            folder: given("TILEE_FOLDER").unwrap_or_default().into(),
            mounted: or("TILEE_MOUNTED", "/tilee").into(),
            release: or("TILEE_RELEASE", "/opt/tilee").into(),
            image: given("TILEE_IMAGE").unwrap_or_default(),
            repository: (given("TILEE_IMAGES").as_deref() != Some("here")).then(|| or("OFFICIAL_BUILD_REPOSITORY", "andretheile/tilee")),
            hub: or("BOARD_HUB_CONTAINER", "board-hub"),
            provisioner: or("BOARD_PROVISIONER_CONTAINER", "board-provisioner"),
            socket: or("BOARD_DOCKER_SOCKET", "/var/run/docker.sock"),
            patience: given("TILEE_PATIENCE").and_then(|seconds| seconds.parse().ok()).map(Duration::from_secs),
        }
    }

    /// It started once.
    pub fn is_set_up(&self) -> bool {
        self.folder.join(".ready").exists()
    }

    pub fn env_file(&self) -> PathBuf {
        self.folder.join(".env")
    }
    pub fn settings(&self) -> Settings {
        Settings::read(&self.env_file())
    }
    pub fn set<'a>(&self, values: impl IntoIterator<Item = (&'a str, String)>) -> std::io::Result<()> {
        settings::write(&self.env_file(), values)
    }

    /// It has boards, and is not the plain chat alone: nobody has a workspace there then, and neither the program that makes
    /// them nor their image is on this machine.
    pub fn has_boards(&self) -> bool {
        self.settings().get("BOARDS") != "off"
    }

    /// The version that runs here, and the one that this program is of.
    pub fn versions(&self) -> Done<(Version, Version)> {
        version_of(&self.folder).zip(version_of(&self.release)).ok_or_else(|| Ended::Unexpected(anyhow!("a package.json without a version")))
    }

    /// A script of the release that runs here.
    pub fn script(&self, name: &str, arguments: &[&str]) -> Program {
        self.script_in(&self.folder, name, arguments)
    }
    /// The same of the release that is in this folder.
    pub fn script_in(&self, release: &Path, name: &str, arguments: &[&str]) -> Program {
        Program::new(release.join("scripts").join(name), arguments).with("BOARD_ENV_FILE", self.env_file())
    }

    pub fn compose(&self, arguments: &[&str]) -> Program {
        Program::docker(&[&["compose"], arguments].concat()).at(&self.folder)
    }

    /// Every container of this machine.
    pub async fn containers(&self) -> Result<Vec<Container>, Failed> {
        let listed = Program::docker(&["container", "ls", "--all", "--format", &format!("{CONTAINER}|{OF_WORKSPACE}")]).says().await?;
        Ok(listed.lines().filter_map(Container::read).collect())
    }
    /// The one of this name.
    pub async fn container(&self, name: &str) -> Option<Container> {
        self.containers().await.ok()?.into_iter().find(|one| one.name == name)
    }

    /// The names of every volume or network, whoever's it is, and of those that belong to this server's workspaces.
    pub async fn names_of(&self, kind: &str) -> Result<(Vec<String>, Vec<String>), Failed> {
        let machine = self.settings().get("PROVISION_MACHINE");
        let listed = Program::docker(&[kind, "ls", "--format", &format!("{{{{.Name}}}}|{OF_WORKSPACE}")]).says().await?;
        let found: Vec<_> = listed.lines().filter_map(|line| line.split_once('|')).filter_map(|(name, marks)| Some((name.to_owned(), Marks::read(marks)?))).collect();
        let of_workspaces = found.iter().filter(|(name, marks)| marks.whose(name, &machine).is_some()).map(|(name, _)| name.clone()).collect();
        Ok((found.into_iter().map(|(name, _)| name).collect(), of_workspaces))
    }

    /// Whether the hub runs, as far as anybody can tell.
    pub async fn runs_now(&self) -> Runs {
        self.runs(&self.containers().await.unwrap_or_default())
    }
    pub fn runs(&self, containers: &[Container]) -> Runs {
        let Some(hub) = containers.iter().find(|one| one.name == self.hub) else { return Runs::Stopped };
        match (&*hub.state, &*hub.health) {
            ("running", "healthy") => Runs::Yes,
            ("running", "health: starting") => Runs::Starting,
            ("running" | "restarting" | "paused", _) => Runs::No,
            _ => Runs::Stopped,
        }
    }

    /// The containers of this server itself: what Compose made from its folder, also of files that the operator added, the
    /// provisioner, and the one for the nights.
    pub fn own<'a>(&self, containers: &'a [Container]) -> impl Iterator<Item = &'a Container> {
        let is_own =
            |one: &Container| Path::new(&one.from) == self.folder || (one.role == "provisioner" && one.name == self.provisioner) || (one.role == "copies" && one.name == NIGHTS);
        containers.iter().filter(move |one| is_own(one))
    }

    /// The hub's command for the administrator.
    pub fn admin(&self, words: &[&str]) -> Program {
        Program::docker(&[&["exec", &*self.hub, "tilee-hub", "admin"], words].concat())
    }

    /// What does not work here, as the hub finds when it tries itself: a line each, which begins with whose or what it is. A hub
    /// from before 0.7.1 does not know the question, and ends with 2.
    pub async fn faults(&self) -> Result<Vec<String>, Failed> {
        match self.admin(&["try-itself"]).says_however_it_ends().await {
            (Err(Failed { code: Some(1), .. }), said) if !said.is_empty() => Ok(said.lines().map(str::to_owned).collect()),
            (ended, _) => ended.map(|()| Vec::new()),
        }
    }

    /// Who has an account here; none when nobody can tell. A hub from before 0.6.16 has it for people to read.
    pub async fn people(&self) -> Option<Vec<Person>> {
        if let Some(people) = self.admin(&["users", "--json"]).says().await.ok().and_then(|said| serde_json::from_str(&said).ok()) {
            return Some(people);
        }
        Some(self.admin(&["users"]).says().await.ok()?.lines().filter_map(listed).collect())
    }

    /// Who set this server up and has no account on it yet, if so: the link was never opened, and may be lost.
    pub fn awaits(&self, people: &[Person]) -> Option<String> {
        let admins = self.settings().get("ADMINS");
        let owner = admins.split([',', ' ']).next().filter(|owner| !owner.is_empty())?;
        people.iter().all(|person| person.handle != owner).then(|| owner.to_owned())
    }

    /// Tries this until it is so, for no longer than this.
    pub async fn waits_until(&self, within: Duration, mut is_so: impl AsyncFnMut() -> bool) -> Result<(), TooLong> {
        let until = Instant::now() + self.patience.unwrap_or(within);
        while !is_so().await {
            if Instant::now() >= until {
                return Err(TooLong);
            }
            sleep(PAUSE).await;
        }
        Ok(())
    }

    /// The newest release. None when it cannot be known, or this server is of none.
    pub async fn newest_release(&self) -> Option<Version> {
        let latest = format!("https://github.com/{}/releases/latest", self.repository.as_ref()?);
        let leads_to = Program::new("curl", &["--silent", "--max-time", "5", "--output", "/dev/null", "--write-out", "%{redirect_url}", &latest]).says().await.ok()?;
        Version::parse(leads_to.rsplit_once("/tag/v")?.1).ok()
    }
}

impl Container {
    fn read(line: &str) -> Option<Self> {
        let parts: Vec<&str> = line.splitn(7, '|').collect();
        let [name, id, state, status, from, role, marks] = parts.try_into().ok()?;
        let health = status.strip_suffix(')').and_then(|status| status.rsplit_once('(')).map_or("", |(_, health)| health);
        let [name, id, state, health, from, role] = [name, id, state, health, from, role].map(str::to_owned);
        Some(Self { name, id, state, health, from, role, marks: Marks::read(marks)? })
    }

    pub fn runs(&self) -> bool {
        self.state == "running"
    }

    /// Whose workspace it belongs to, on the machine that is called this.
    pub fn whose(&self, machine: &str) -> Option<&str> {
        self.marks.whose(&self.name, machine)
    }

    /// It is the workspace itself, and nothing that is made ready or kept for it.
    pub fn is_workspace(&self) -> bool {
        self.name.strip_prefix("board-ws-") == Some(&*self.marks.workspace)
    }
}

impl Marks {
    fn read(text: &str) -> Option<Self> {
        let (workspace, made_by) = text.split_once('|')?;
        Some(Self { workspace: workspace.to_owned(), made_by: made_by.to_owned() })
    }

    /// Whose it is, if it has both the mark and the name that `scripts/add-workspace` gives it. What another hub's provisioner
    /// made on this machine is not among them.
    fn whose(&self, name: &str, machine: &str) -> Option<&str> {
        let machine = if machine.is_empty() { "main" } else { machine };
        let is_here = self.made_by.is_empty() || self.made_by == machine;
        let rest = ["board-ws-", "board-prep-", "board-aside-"].iter().find_map(|what| name.strip_prefix(what))?.strip_prefix(&*self.workspace)?;
        (is_here && !self.workspace.is_empty() && (rest.is_empty() || rest.starts_with('-'))).then_some(&*self.workspace)
    }
}

/// One line of the hub's list of accounts for people.
fn listed(line: &str) -> Option<Person> {
    let handle = line.split(' ').next().filter(|handle| !handle.is_empty() && *handle != "HANDLE")?;
    let (is, state) = (if line.contains("[page account]") { "page" } else { "person" }, if line.contains("[suspended]") { "suspended" } else { "active" });
    Some(Person { handle: handle.to_owned(), name: String::new(), is: is.to_owned(), state: state.to_owned(), seen: None })
}

/// The version of the release whose files are in `folder`.
pub fn version_of(folder: &Path) -> Option<Version> {
    let about: serde_json::Value = serde_json::from_slice(&std::fs::read(folder.join("package.json")).ok()?).ok()?;
    Version::parse(about["version"].as_str()?).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn server() -> Server {
        Server {
            folder: "/volumes/tilee".into(),
            mounted: "/tilee".into(),
            release: "/opt/tilee".into(),
            image: String::new(),
            repository: None,
            hub: "board-hub".into(),
            provisioner: "board-provisioner".into(),
            socket: String::new(),
            patience: None,
        }
    }
    fn read(lines: &[&str]) -> Vec<Container> {
        lines.iter().map(|line| Container::read(line).unwrap()).collect()
    }

    #[test]
    fn whether_it_runs_is_what_docker_says_of_the_hub() {
        for (said, runs) in [
            ("running|Up 2 minutes (healthy)", Runs::Yes),
            ("running|Up 2 seconds (health: starting)", Runs::Starting),
            ("running|Up 2 minutes (unhealthy)", Runs::No),
            ("running|Up 2 minutes", Runs::No),
            ("restarting|Restarting (1) 2 seconds ago", Runs::No),
            ("paused|Up 2 minutes (Paused)", Runs::No),
            ("exited|Exited (0) 2 minutes ago", Runs::Stopped),
        ] {
            assert_eq!(server().runs(&read(&[&format!("board-hub|1|{said}|/volumes/tilee|||")])), runs, "{said}");
        }
        assert_eq!(server().runs(&[]), Runs::Stopped);
    }

    #[test]
    fn what_is_this_servers_has_its_labels_and_its_names() {
        let containers = read(&[
            "board-hub|1|running|Up (healthy)|/volumes/tilee|||",
            "extra|2|running|Up|/volumes/tilee|||",
            "other|3|running|Up|/srv/other|||",
            "board-provisioner|4|running|Up||provisioner||",
            "somebody|5|running|Up||provisioner||",
            "board-copies|6|running|Up||copies||",
            "board-ws-ann|7|running|Up|||ann|main",
            "board-prep-ben|8|running|Up|||ben|",
            "board-ws-carl|9|running|Up|||carl|second",
            "board-ws-dora|10|running|Up||||",
            "board-ws-emil|11|running|Up|||emma|",
        ]);
        assert_eq!(server().own(&containers).map(|one| &*one.name).collect::<Vec<_>>(), ["board-hub", "extra", "board-provisioner", "board-copies"]);
        let of = |machine: &str| containers.iter().filter_map(|one| one.whose(machine)).map(str::to_owned).collect::<Vec<_>>();
        assert_eq!((of(""), of("second")), (vec!["ann".to_owned(), "ben".to_owned()], vec!["ben".to_owned(), "carl".to_owned()]));
        assert_eq!(containers.iter().filter(|one| one.is_workspace()).count(), 2);
    }

    #[test]
    fn a_volume_is_somebodys_by_its_mark_and_its_name() {
        let whose = |name: &str, marks: &str| Marks::read(marks).unwrap().whose(name, "").map(str::to_owned);
        for (name, marks) in [("board-ws-ann-db", "ann|main"), ("board-aside-ann-repo", "ann|")] {
            assert_eq!(whose(name, marks).as_deref(), Some("ann"), "{name}");
        }
        for (name, marks) in [("try-ann-db", "ann|main"), ("board-ws-notes", "|"), ("board-ws-anna-db", "ann|main"), ("board-ws-ann-db", "ann|second")] {
            assert_eq!(whose(name, marks), None, "{name}");
        }
    }

    #[test]
    fn a_hub_from_before_has_its_accounts_for_people_to_read() {
        let said = "HANDLE  NAME\nann  Ann\nchoir  The choir [page account]\nben  Ben [suspended]\n\n";
        let people: Vec<_> = said.lines().filter_map(listed).map(|person| [person.handle, person.is, person.state].join(" ")).collect();
        assert_eq!(people, ["ann person active", "choir page active", "ben person suspended"]);
    }
}

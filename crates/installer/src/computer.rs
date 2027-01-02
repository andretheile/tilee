//! This computer, and Docker on it: where its program is, whether it answers, how it is installed and started. The
//! three systems stand beside each other here, and everything but the start of a process is the same code on each, so
//! that all of it is compiled and tested on one.
//!
//! Docker comes from Docker itself: Docker Desktop on a Mac and on Windows, Docker Engine on Linux. Where somebody tries it, it
//! is in a small Linux of Tilee's own on Windows (`own_linux`). What is run with an administrator's rights is a short script
//! (below), which the system asks the person for with its own window. On a Mac and on Windows it first checks that the download
//! is signed by Docker, Inc.

use std::ffi::{OsStr, OsString};
use std::io;
use std::net::{IpAddr, Ipv4Addr};
use std::path::{Path, PathBuf};
use std::process::{Output, Stdio};
use std::time::Duration;

use anyhow::{Context as _, Result, bail};
use serde::Serialize;
use tilee_setup::of_windows;
use tokio::process::Command;

use crate::own_linux::{Makings, OwnLinux};
use crate::setup::{Folder, NoPkexec};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum System {
    Mac,
    Windows,
    Linux,
}

#[derive(Clone)]
pub struct Computer {
    pub system: System,
    home: PathBuf,
    /// Docker's program when it was named (TILEE_DOCKER), in place of a search.
    named: Option<PathBuf>,
    /// `tilee-ai`, in the same way (TILEE_AI).
    pub named_ai: Option<PathBuf>,
    /// Windows: with what it has a small Linux of Tilee's own (`own_linux`); none where somebody named a Docker.
    pub makings: Option<Makings>,
}

/// Docker's command-line program.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Docker {
    program: PathBuf,
    way: Way,
}

/// How one gets to it.
#[derive(Clone, PartialEq, Eq, Debug)]
enum Way {
    Straight,
    /// Linux: this session is not in the group "docker" yet, though its person is.
    ThroughGroup,
    /// Windows: in the small Linux of Tilee's own, into which these words of `wsl.exe` lead.
    IntoOwnLinux(&'static [&'static str]),
}

/// How Docker Desktop starts, as its settings say.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Starts {
    /// As soon as somebody signs in to this computer.
    pub by_itself: bool,
    /// With its own window in front.
    pub with_window: bool,
}

#[derive(PartialEq, Eq, Debug)]
pub enum Found {
    Nothing,
    /// It is there and does not answer.
    Stopped(Docker),
    /// Linux: it runs, and this person may not use it.
    NotAllowed(Docker),
    Ready(Docker),
}

/// How an installation ended.
#[derive(PartialEq, Eq, Debug)]
pub enum Installed {
    Yes,
    /// Windows: it goes on after a restart of the computer.
    AfterRestart,
}

impl Computer {
    pub fn this(home: PathBuf, named: Option<PathBuf>, named_ai: Option<PathBuf>) -> Self {
        let system = match std::env::consts::OS {
            "macos" => System::Mac,
            "windows" => System::Windows,
            _ => System::Linux,
        };
        let is_tried = std::env::var_os("TILEE_OWN_LINUX").is_some_and(|tried| tried == "on");
        let makings = (system == System::Windows && named.is_none()).then(Makings::of_this_windows);
        Self { system, home, named, named_ai, makings }.with_own_linux_if(is_tried)
    }

    /// The small Linux is not for everybody yet: GitHub's Windows stopped answering with it now and then. Whoever tries it
    /// says so once, and has it for as long as their Tilee is in there.
    fn with_own_linux_if(self, is_tried: bool) -> Self {
        if is_tried || self.own_linux().is_some_and(|linux| linux.is_used()) { self } else { self.before_own_linux() }
    }

    /// The same computer as it is without that.
    pub fn before_own_linux(&self) -> Self {
        Self { makings: None, ..self.clone() }
    }

    /// What a release calls the program that makes this kind of computer the AI of a server; none where it has none.
    pub fn ai(&self) -> Option<&'static str> {
        match (self.system, std::env::consts::ARCH) {
            (System::Windows, "x86_64") => Some("tilee-ai-Windows-x86_64.exe"),
            (System::Mac, "aarch64") => Some("tilee-ai-Darwin-arm64"),
            (System::Linux, "x86_64") => Some("tilee-ai-Linux-x86_64"),
            _ => None,
        }
    }

    /// Whether this computer can be the AI of its server.
    pub fn brings_ai(&self) -> bool {
        self.ai().is_some() || self.named_ai.is_some()
    }

    /// Where Docker's program is on this system, wherever it came from. The search path of a program that was opened
    /// with a click has none of these on a Mac.
    fn places(&self) -> Vec<PathBuf> {
        let mut places = match self.system {
            System::Mac => vec![
                "/usr/local/bin/docker".into(),
                self.home.join(".docker/bin/docker"),
                self.home.join(".orbstack/bin/docker"),
                "/opt/homebrew/bin/docker".into(),
                self.desktop().join("Contents/Resources/bin/docker"),
            ],
            // Docker Desktop's, from before or as somebody's own.
            System::Windows => vec![program_files().join(r"Docker\Docker\resources\bin\docker.exe"), local_programs().join(r"DockerDesktop\resources\bin\docker.exe")],
            System::Linux => vec!["/usr/bin/docker".into(), "/usr/local/bin/docker".into(), "/snap/bin/docker".into()],
        };
        let name = if self.system == System::Windows { "docker.exe" } else { "docker" };
        // An entry may be empty, which would be the folder that somebody opened this program in.
        let folders = std::env::var_os("PATH").unwrap_or_default();
        places.extend(std::env::split_paths(&folders).filter(|folder| folder.is_absolute()).map(|folder| folder.join(name)));
        places
    }

    /// Docker Desktop itself: the application on a Mac, its program on Windows.
    fn desktop(&self) -> PathBuf {
        match self.system {
            System::Windows => {
                let everybodys = program_files().join(r"Docker\Docker\Docker Desktop.exe");
                if everybodys.exists() { everybodys } else { local_programs().join(r"DockerDesktop\Docker Desktop.exe") }
            }
            _ => "/Applications/Docker.app".into(),
        }
    }

    pub async fn docker(&self) -> Found {
        if let Some(linux) = self.own_linux().filter(OwnLinux::is_used) {
            let docker = linux.docker();
            return if docker.answers().await.is_ok() { Found::Ready(docker) } else { Found::Stopped(docker) };
        }
        let program = match &self.named {
            Some(named) => Some(named.clone()),
            None => self.places().into_iter().find(|place| place.is_file()),
        };
        let Some(program) = program else { return Found::Nothing };
        let docker = Docker { program, way: Way::Straight };
        let refused = match docker.answers().await {
            Ok(()) => return Found::Ready(docker),
            Err(why) => why.contains("permission denied"),
        };
        if self.system == System::Linux && refused {
            let through_group = Docker { way: Way::ThroughGroup, ..docker.clone() };
            return if through_group.answers().await.is_ok() { Found::Ready(through_group) } else { Found::NotAllowed(docker) };
        }
        Found::Stopped(docker)
    }

    /// Where Docker Desktop keeps what is set in it. An older one has it elsewhere, which is not looked for.
    fn settings_of_docker(&self) -> Option<PathBuf> {
        let folder = match self.system {
            System::Mac => self.home.join("Library/Group Containers/group.com.docker"),
            System::Windows => PathBuf::from(std::env::var_os("APPDATA")?).join("Docker"),
            System::Linux => return None,
        };
        Some(folder.join("settings-store.json"))
    }

    /// Before the first start of a Docker Desktop that was installed here a moment ago: it starts with the computer, as a
    /// server has to, and keeps its own window with its tour and its sign-in to itself. What is set already stays. The Linux in
    /// Windows that Docker works in would greet the person in a window of its own too, and holds that for done now.
    pub async fn quiets_docker(&self) -> Result<()> {
        if self.system == System::Windows {
            let greeted = ["add", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Lxss", "/v", "OOBEComplete", "/t", "REG_DWORD", "/d", "1", "/f"];
            // Without it there is a window more, and nothing else is different.
            let _ = said(command(of_windows("reg.exe")).args(greeted)).await;
        }
        let Some(file) = self.settings_of_docker() else { return Ok(()) };
        changes(&file, |settings| {
            for (name, value) in QUIET {
                settings.entry(name).or_insert(value.into());
            }
        })
        .await
    }

    /// The same for a Docker Desktop that was there before, when somebody wants it: it starts with the computer from now on,
    /// without its window. It reads that when it starts the next time, and until then nothing in it stops. Windows has a
    /// switch of its own for what starts with it. Docker hears of that one while it runs, and then writes all its settings
    /// anew, as it knows them: so they are looked at again until they stay.
    pub async fn keeps_docker_in_background(&self) -> Result<()> {
        let file = self.settings_of_docker().context("Docker Desktop's settings")?;
        if self.system == System::Windows {
            if said(command(of_windows("reg.exe")).args(["query", ENTRIES, "/v", ENTRY])).await.is_err() {
                said(command(of_windows("reg.exe")).args(["add", ENTRIES, "/v", ENTRY, "/t", "REG_SZ", "/f", "/d"]).arg(self.desktop())).await?;
            }
            said(command(of_windows("reg.exe")).args(["add", SWITCHES, "/v", ENTRY, "/t", "REG_BINARY", "/f", "/d", "000000000000000000000000"])).await?;
        }
        for _ in 0..6 {
            changes(&file, |settings| {
                for name in ["AutoStart", "OpenUIOnStartupDisabled"] {
                    settings.insert(name.to_owned(), true.into());
                }
            })
            .await?;
            if self.system != System::Windows {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_secs(5)).await;
            if self.desktop_starts().await == Some(Starts { by_itself: true, with_window: false }) {
                return Ok(());
            }
        }
        bail!("Docker Desktop has set its settings back: {}", file.display())
    }

    /// How Docker Desktop starts; none where that is not known, as with another Docker than Docker's, or does not matter.
    pub async fn desktop_starts(&self) -> Option<Starts> {
        if self.uses_own_linux() {
            return None;
        }
        let settings = tokio::fs::read(self.settings_of_docker()?).await.ok()?;
        let settings: serde_json::Value = serde_json::from_slice(&settings).ok()?;
        let mut by_itself = settings["AutoStart"] == true;
        if by_itself && self.system == System::Windows {
            let switch = said(command(of_windows("reg.exe")).args(["query", SWITCHES, "/v", ENTRY])).await;
            by_itself = !switch.is_ok_and(|switch| is_off(&switch));
        }
        Some(Starts { by_itself, with_window: settings["OpenUIOnStartupDisabled"] != true })
    }

    /// Whether Docker starts by itself, as far as that is known, with what `desktop_starts` says.
    pub fn docker_starts(&self, desktop: Option<Starts>) -> bool {
        self.system == System::Linux || self.uses_own_linux() || desktop.is_some_and(|starts| starts.by_itself)
    }

    /// Whether the Tilee of this computer is in the small Linux, or will be.
    pub fn uses_own_linux(&self) -> bool {
        self.own_linux().is_some_and(|linux| linux.is_used())
    }

    /// Where a program that runs says how to get to its page; for this person alone.
    pub fn running(&self) -> PathBuf {
        let folder = match self.system {
            System::Mac => self.home.join("Library/Application Support/Tilee Server"),
            System::Windows => std::env::var_os("LOCALAPPDATA").map_or_else(|| self.home.join("AppData/Local"), PathBuf::from).join("Tilee Server"),
            System::Linux => std::env::var_os("XDG_STATE_HOME").map_or_else(|| self.home.join(".local/state"), PathBuf::from).join("tilee-server"),
        };
        folder.join("running")
    }

    /// What this computer calls the person.
    pub fn name_of_person(&self) -> String {
        std::env::var(if self.system == System::Windows { "USERNAME" } else { "USER" }).unwrap_or_default()
    }

    /// Whether this can start what `start` starts.
    pub fn can_start(&self) -> bool {
        self.system == System::Linux || self.uses_own_linux() || self.desktop().exists()
    }

    /// Starts Docker, which then takes a while to answer.
    pub async fn start(&self) -> Result<()> {
        if let Some(linux) = self.own_linux().filter(OwnLinux::is_used) {
            return linux.starts().await;
        }
        match self.system {
            System::Mac => said(command("/usr/bin/open").arg("-g").arg(self.desktop())).await?,
            System::Windows => {
                command(self.desktop()).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().context("Docker Desktop")?;
                String::new()
            }
            System::Linux => with_rights(["systemctl", "enable", "--now", "docker"]).await?,
        };
        Ok(())
    }

    /// Where Docker's own installer is; Linux has a script in its place.
    pub fn download(&self) -> &'static str {
        match (self.system, std::env::consts::ARCH) {
            (System::Mac, "aarch64") => "https://desktop.docker.com/mac/main/arm64/Docker.dmg",
            (System::Mac, _) => "https://desktop.docker.com/mac/main/amd64/Docker.dmg",
            (System::Windows, "aarch64") => "https://desktop.docker.com/win/main/arm64/Docker%20Desktop%20Installer.exe",
            (System::Windows, _) => "https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe",
            (System::Linux, _) => "https://get.docker.com/",
        }
    }

    /// Installs what was downloaded to `file`, in whose folder there is nothing else, with an administrator's rights.
    pub async fn install(&self, file: &Path) -> Result<Installed> {
        let folder = file.parent().context("the download's folder")?;
        let person = self.person().await?;
        match self.system {
            System::Mac => {
                let script = folder.join("install.sh");
                tokio::fs::write(&script, INSTALL_ON_MAC).await?;
                let line = format!("/bin/sh {} {} {}", quoted(&script.to_string_lossy()), quoted(&file.to_string_lossy()), quoted(&person));
                // AppleScript's own quotes around the shell's.
                let line = line.replace('\\', r"\\").replace('"', "\\\"");
                said(command("/usr/bin/osascript").arg("-e").arg(format!("do shell script \"{line}\" with administrator privileges"))).await?;
                Ok(Installed::Yes)
            }
            System::Linux => {
                let script = folder.join("install.sh");
                tokio::fs::write(&script, INSTALL_ON_LINUX).await?;
                with_rights([OsStr::new("/bin/sh"), script.as_os_str(), file.as_os_str(), OsStr::new(&person)]).await?;
                Ok(Installed::Yes)
            }
            System::Windows => Ok(match as_administrator(&of_windows("powershell.exe"), INSTALL_ON_WINDOWS, &[&file.to_string_lossy(), &person]).await? {
                RESTART => Installed::AfterRestart,
                _ => Installed::Yes,
            }),
        }
    }

    /// Linux: lets this person use Docker, from the next session on, and here through `sg`.
    pub async fn allow(&self) -> Result<()> {
        // By its whole path: pkexec looks where this person finds programs, and that is not among them on Debian.
        with_rights(["/usr/sbin/usermod", "--append", "--groups", "docker", &self.person().await?]).await.map(drop)
    }

    /// Windows: opens this program again when the person has signed in after a restart, and restarts.
    pub async fn restart(&self) -> Result<()> {
        let this = std::env::current_exe()?;
        let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\RunOnce";
        said(command(of_windows("reg.exe")).args(["add", key, "/v", "TileeServer", "/t", "REG_SZ", "/f", "/d"]).arg(format!("\"{}\"", this.display()))).await?;
        said(command(of_windows("shutdown.exe")).args(["/r", "/t", "5"])).await.map(drop)
    }

    pub(crate) async fn person(&self) -> Result<String> {
        let name = match self.system {
            System::Windows => format!("{}\\{}", std::env::var("USERDOMAIN").unwrap_or_default(), std::env::var("USERNAME").unwrap_or_default()),
            _ => said(command("id").arg("-un")).await?.trim().to_owned(),
        };
        if name.is_empty() || name.contains(['"', '\'', '\n']) {
            bail!("the user name of this computer: {name:?}");
        }
        Ok(name)
    }
}

impl Docker {
    /// The one in Tilee's own small Linux, to which these words of `wsl.exe` lead.
    pub(crate) fn in_own_linux(wsl: PathBuf, words: &'static [&'static str]) -> Self {
        Self { program: wsl, way: Way::IntoOwnLinux(words) }
    }

    pub fn is_in_own_linux(&self) -> bool {
        matches!(self.way, Way::IntoOwnLinux(_))
    }

    /// `docker` with these arguments.
    pub fn command(&self, args: &[&str]) -> Command {
        let mut command = match self.way {
            Way::ThroughGroup => {
                let line: Vec<_> = std::iter::once(quoted(&self.program.to_string_lossy())).chain(args.iter().map(|arg| quoted(arg))).collect();
                let mut command = command("sg");
                command.args(["docker", "-c", &format!("exec {}", line.join(" "))]);
                command
            }
            Way::IntoOwnLinux(words) => {
                let mut command = command(&self.program);
                // What WSL says itself is in two bytes each letter otherwise.
                command.env("WSL_UTF8", "1").args(words).args(args);
                command
            }
            Way::Straight => {
                let mut command = command(&self.program);
                command.args(args);
                command
            }
        };
        // Beside it lies the program that it asks for a registry's sign-in, whether there is one or not.
        if let Some(folder) = self.program.parent() {
            let path = std::env::var_os("PATH").unwrap_or_default();
            let path = std::iter::once(folder.to_owned()).chain(std::env::split_paths(&path));
            command.env("PATH", std::env::join_paths(path).unwrap_or_else(|_| OsString::from(folder)));
        }
        command.kill_on_drop(true);
        command
    }

    /// Whether Docker itself answers, and what it said when not.
    pub(crate) async fn answers(&self) -> Result<(), String> {
        let asked = tokio::time::timeout(Duration::from_secs(20), said(&mut self.command(&["version", "--format", "{{.Server.Version}}"]))).await;
        match asked {
            // The small Linux of Tilee Server 0.7 says nothing when it is asked as it is now.
            Ok(Ok(version)) if version.trim().is_empty() => Err("no version".to_owned()),
            Ok(Ok(_)) => Ok(()),
            Ok(Err(why)) => Err(format!("{why:#}")),
            Err(_) => Err("no answer".to_owned()),
        }
    }

    /// Its server is a container from when it was set up, whether it runs or not.
    pub async fn has_tilee(&self) -> Option<bool> {
        let found = said(&mut self.command(&["container", "ls", "--all", "--quiet", "--filter", "name=^/board-hub$"])).await;
        found.ok().map(|found| !found.trim().is_empty())
    }

    /// Whether anything of a Tilee is there, also of one that was deleted or not finished. So it is when that cannot be told.
    pub async fn has_any_tilee(&self) -> bool {
        let found = said(&mut self.command(&["volume", "ls", "--quiet", "--filter", "name=^tilee$", "--filter", "name=^board-hub-data$"])).await;
        found.map_or(true, |found| !found.trim().is_empty())
    }

    /// What Docker calls this image, which another one of the same name has not; none when it is not here.
    pub async fn id_of(&self, image: &str) -> Option<String> {
        said(&mut self.command(&["image", "inspect", "--format", "{{.Id}}", image])).await.ok()
    }
    pub async fn has_image(&self, image: &str) -> bool {
        self.id_of(image).await.is_some()
    }

    /// Deletes those of these images that are there. A container that ends just now may use one for some seconds more, and
    /// a slow Mac needed fifteen for that.
    pub async fn forgets(&self, images: &[&str]) -> Result<()> {
        let until = tokio::time::Instant::now() + Duration::from_secs(120);
        for image in images {
            while self.has_image(image).await {
                let deleted = said(&mut self.command(&["image", "rm", image])).await;
                if deleted.is_err() && tokio::time::Instant::now() > until {
                    return deleted.map(drop);
                }
                tokio::time::sleep(Duration::from_millis(if deleted.is_ok() { 0 } else { 1000 })).await;
            }
        }
        Ok(())
    }

    /// Docker's socket as a container has to be given it: Docker Desktop has it at this place in its small machine,
    /// wherever it lies on the computer, and on Linux it may be a person's own.
    pub async fn socket(&self, system: System) -> String {
        const USUAL: &str = "/var/run/docker.sock";
        let is_desktop = async || said(&mut self.command(&["info", "--format", "{{.OperatingSystem}}"])).await.is_ok_and(|name| name.trim() == "Docker Desktop");
        if system != System::Linux || is_desktop().await {
            return USUAL.to_owned();
        }
        let host = match std::env::var("DOCKER_HOST") {
            Ok(host) if !host.is_empty() => host,
            _ => said(&mut self.command(&["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"])).await.unwrap_or_default(),
        };
        host.trim().strip_prefix("unix://").unwrap_or(USUAL).to_owned()
    }
}

/// This computer's address in its own network, which a container of Docker Desktop cannot know. Nothing is sent: the
/// system only says which address it would send from.
pub fn address_at_home() -> Option<String> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:9").ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(address) if address.is_private() => Some(address.to_string()),
        _ => None,
    }
}

/// This computer's address in its own network, where Tilee opens at another one that this computer no longer has.
pub fn moved_to(url: &str) -> Option<String> {
    let old: Ipv4Addr = url.strip_prefix("http://")?.split([':', '/']).next()?.parse().ok()?;
    // Nothing is sent here either: the system only says whether the address is one of its own.
    let is_gone = std::net::UdpSocket::bind((old, 0)).is_err_and(|error| error.kind() == io::ErrorKind::AddrNotAvailable);
    (old.is_private() && is_gone).then(address_at_home).flatten()
}

/// What routers put behind the name of a computer in their network: FRITZ!Box, Speedport, and most others.
const AT_HOME: [&str; 7] = ["fritz.box", "speedport.ip", "home", "lan", "home.arpa", "localdomain", "internal"];

/// The name by which the router knows this computer, if it leads to this `address`. It goes on doing so when the router gives
/// the computer another one.
pub async fn name_at_home(address: &str) -> Option<String> {
    let mut asks = command(if cfg!(windows) { of_windows("hostname.exe") } else { "uname".into() });
    asks.args((!cfg!(windows)).then_some("-n"));
    name_that_leads_to(address.parse().ok()?, &said(&mut asks).await.ok()?, |name| async move { addresses_of(&name).await }).await
}

async fn name_that_leads_to<Found>(this: Ipv4Addr, host: &str, finds: impl Fn(String) -> Found) -> Option<String>
where
    Found: Future<Output = Vec<Ipv4Addr>> + Send + 'static,
{
    let host = host.trim().split('.').next().unwrap_or_default().to_ascii_lowercase();
    if host.is_empty() || !host.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-') {
        return None;
    }
    let asked = AT_HOME.map(|network| {
        let name = format!("{host}.{network}");
        let found = tokio::spawn(tokio::time::timeout(Duration::from_secs(3), finds(name.clone())));
        (name, found)
    });
    for (name, found) in asked {
        // One that leads elsewhere, too, is another computer's or none of the router's.
        if matches!(found.await, Ok(Ok(found)) if !found.is_empty() && found.iter().all(|at| *at == this)) {
            return Some(name);
        }
    }
    None
}

/// What the network says to this name. A Windows answers by itself when it is asked for its own, whatever the router knows, and
/// only `nslookup` asks the router.
async fn addresses_of(name: &str) -> Vec<Ipv4Addr> {
    if cfg!(windows) {
        let mut asks = command(of_windows("nslookup.exe"));
        asks.args(["-type=A", &format!("{name}.")]).kill_on_drop(true);
        return said(&mut asks).await.map(|said| addresses_in(&said, name)).unwrap_or_default();
    }
    let found = tokio::net::lookup_host((name, 80)).await;
    found.into_iter().flatten().filter_map(|at| if let IpAddr::V4(at) = at.ip() { Some(at) } else { None }).collect()
}

/// It says who answers first, with an address, and then the name with its own.
fn addresses_in(said: &str, name: &str) -> Vec<Ipv4Addr> {
    let said = said.to_ascii_lowercase();
    said.split_once(name).into_iter().flat_map(|(_, its)| its.split([' ', '\t', '\r', '\n', ','])).filter_map(|word| word.parse().ok()).collect()
}

/// Opens an address in the person's browser.
pub fn open(system: System, address: &str) -> Result<()> {
    let mut command = match system {
        System::Mac => command("/usr/bin/open"),
        System::Windows => {
            let mut command = command(of_windows("rundll32.exe"));
            command.arg("url.dll,FileProtocolHandler");
            command
        }
        System::Linux => command("xdg-open"),
    };
    command.arg(address).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().context("the browser")?;
    Ok(())
}

/// Shows a folder in the system's own window for files.
pub fn open_folder(system: System, folder: &Path) -> Result<()> {
    let mut command = command(match system {
        System::Mac => "/usr/bin/open".into(),
        System::Windows => of_windows("explorer.exe"),
        System::Linux => "xdg-open".into(),
    });
    command.arg(folder).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().context("the folder")?;
    Ok(())
}

/// A program that opens no black window on Windows.
pub fn command(program: impl AsRef<OsStr>) -> Command {
    #[allow(unused_mut, reason = "only Windows changes it")]
    let mut command = Command::new(program);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    command
}

async fn output(command: &mut Command) -> Result<Output> {
    let name = command.as_std().get_program().to_string_lossy().into_owned();
    command.stdin(Stdio::null()).output().await.with_context(|| name)
}

/// What a program said, or what it complained of.
pub(crate) async fn said(command: &mut Command) -> Result<String> {
    let ended = output(command).await?;
    if !ended.status.success() {
        let why = last_lines(&ended.stderr);
        bail!("{}", if why.is_empty() { last_lines(&ended.stdout) } else { why });
    }
    Ok(String::from_utf8_lossy(&ended.stdout).into_owned())
}

/// Linux: runs this with an administrator's rights, for which the system asks the person.
async fn with_rights(program: impl IntoIterator<Item = impl AsRef<OsStr>>) -> Result<String> {
    let ran = said(command("pkexec").args(program)).await;
    ran.map_err(|why| if why.downcast_ref::<io::Error>().is_some_and(|error| error.kind() == io::ErrorKind::NotFound) { why.context(NoPkexec) } else { why })
}

/// Runs curl, which every one of the three systems has, into `file`.
pub fn fetching(address: &str, file: &Path) -> Command {
    let mut command = if cfg!(windows) { command(of_windows("curl.exe")) } else { command("curl") };
    command.args(["--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--retry", "3", "--output"]).arg(file).arg(address);
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).kill_on_drop(true);
    command
}

pub fn last_lines(said: &[u8]) -> String {
    let said = String::from_utf8_lossy(said);
    let lines: Vec<&str> = said.lines().map(str::trim_end).filter(|line| !line.is_empty()).collect();
    lines[lines.len().saturating_sub(12)..].join("\n")
}

/// Changes what Docker Desktop keeps of its settings, and leaves the rest of them.
async fn changes(file: &Path, change: impl FnOnce(&mut serde_json::Map<String, serde_json::Value>)) -> Result<()> {
    let mut settings = match tokio::fs::read(file).await {
        Ok(there) => serde_json::from_slice(&there).context("Docker's settings")?,
        Err(_) => serde_json::Map::new(),
    };
    change(&mut settings);
    tokio::fs::create_dir_all(file.parent().context("a folder")?).await?;
    Ok(tokio::fs::write(file, serde_json::to_vec_pretty(&settings)?).await?)
}

/// Whether an entry is switched off, from what `reg query` says of its switch: the first byte is odd then.
fn is_off(switch: &str) -> bool {
    let value = switch.split_whitespace().last().and_then(|value| value.get(..2));
    value.and_then(|first| u8::from_str_radix(first, 16).ok()).is_some_and(|first| first % 2 == 1)
}

/// For the Bourne shell.
fn quoted(word: &str) -> String {
    format!("'{}'", word.replace('\'', r"'\''"))
}

fn program_files() -> PathBuf {
    std::env::var_os("ProgramFiles").map_or_else(|| r"C:\Program Files".into(), PathBuf::from)
}

pub(crate) fn local_programs() -> PathBuf {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_default().join("Programs")
}

/// Windows: runs this script of PowerShell's with an administrator's rights, with these arguments and the place where it is to
/// write what happens. Gives back how it ended: with 0, or with `RESTART`.
pub(crate) async fn as_administrator(powershell: &Path, script: &str, args: &[&str]) -> Result<i32> {
    let folder = Folder::new().context("a folder")?;
    let (file, log) = (folder.path().join("script.ps1"), folder.path().join("script.log"));
    tokio::fs::write(&file, script).await?;
    let line = asks_for_administrator(&file, &[args, &[&log.to_string_lossy()]].concat());
    let ended = output(command(powershell).args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &line])).await?;
    match ended.status.code() {
        Some(code @ (0 | RESTART)) => Ok(code),
        code => {
            let log = tokio::fs::read(&log).await.map(|log| last_lines(&log)).unwrap_or_default();
            bail!("{}{log}\n({})", last_lines(&ended.stderr), code.unwrap_or(-1));
        }
    }
}

/// What PowerShell has to run so that Windows asks for an administrator, runs `script` with these arguments and gives
/// back how it ended.
fn asks_for_administrator(script: &Path, args: &[&str]) -> String {
    debug_assert!(args.iter().all(|word| !word.is_empty() && !word.starts_with('-')), "PowerShell loses the one and takes the other for a parameter's name: {args:?}");
    // Each argument in double quotes, as the new process reads them, within PowerShell's single ones.
    let quoted = |word: &str| format!("'\"{}\"'", word.replace('\'', "''"));
    let mut words = vec![
        "'-NoProfile'".to_owned(),
        "'-NonInteractive'".to_owned(),
        "'-ExecutionPolicy'".to_owned(),
        "'Bypass'".to_owned(),
        "'-File'".to_owned(),
        quoted(&script.to_string_lossy()),
    ];
    words.extend(args.iter().map(|arg| quoted(arg)));
    let powershell = of_windows("powershell.exe").to_string_lossy().replace('\'', "''");
    format!("$p = Start-Process -FilePath '{powershell}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList {}; exit $p.ExitCode", words.join(","))
}

/// $1 Docker.dmg, $2 who uses Docker.
const INSTALL_ON_MAC: &str = r#"set -e
volume="$(dirname "$1")/volume"
/usr/bin/hdiutil attach -quiet -nobrowse -readonly -mountpoint "$volume" "$1"
trap '/usr/bin/hdiutil detach -quiet "$volume" || true' EXIT
/usr/bin/codesign --verify --strict -R='anchor apple generic and certificate leaf[subject.OU] = "9BNSXJN65R"' "$volume/Docker.app"
"$volume/Docker.app/Contents/MacOS/install" --accept-license --user="$2"
"#;

/// $1 the script of get.docker.com, $2 who uses Docker.
const INSTALL_ON_LINUX: &str = r#"set -e
sh "$1"
usermod --append --groups docker "$2"
if command -v systemctl >/dev/null; then systemctl enable --now docker; fi
"#;

/// What Docker Desktop is told in place of its first questions ("Hide onboarding survey" and the like in its settings).
const QUIET: [(&str, bool); 4] = [("AutoStart", true), ("DisplayedOnboarding", true), ("OpenUIOnStartupDisabled", true), ("ShowInstallScreen", false)];

/// What starts with Windows for this person, the switch of each, which the Task Manager shows, and what Docker calls its own.
const ENTRIES: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
const SWITCHES: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
const ENTRY: &str = "Docker Desktop";

/// Windows' own number for "restart to finish".
pub(crate) const RESTART: i32 = 3010;
/// The installer, who uses Docker, and where to write what happened. Docker's small machine needs a part of Windows
/// (WSL 2) that comes with the first restart.
const INSTALL_ON_WINDOWS: &str = r#"param([string]$Installer, [string]$Person, [string]$Log)
$ErrorActionPreference = 'Stop'
Start-Transcript -Path $Log | Out-Null
try {
  $signed = Get-AuthenticodeSignature -LiteralPath $Installer
  if ($signed.Status -ne 'Valid' -or $signed.SignerCertificate.Subject -notmatch 'O="?Docker,? Inc') {
    Write-Output "The download is not signed by Docker: $($signed.Status) $($signed.SignerCertificate.Subject)"
    exit 1
  }
  $restart = $false
  $wsl = Join-Path ([Environment]::SystemDirectory) 'wsl.exe'
  & $wsl --status | Out-Null
  if ($LASTEXITCODE -ne 0) {
    & $wsl --install --no-distribution
    $restart = $true
  }
  $ended = Start-Process -FilePath $Installer -ArgumentList 'install', '--quiet', '--accept-license', '--backend=wsl-2' -Wait -PassThru
  if ($ended.ExitCode -notin 0, 3010, 1641) {
    Write-Output "Docker's installer ended with $($ended.ExitCode)"
    exit 1
  }
  if ($ended.ExitCode -ne 0) { $restart = $true }
  try { Add-LocalGroupMember -Group docker-users -Member $Person } catch { }
  if ($restart) { exit 3010 }
  exit 0
} catch {
  Write-Output "$_"
  exit 1
} finally {
  Stop-Transcript | Out-Null
}
"#;

#[cfg(test)]
mod tests {
    use super::*;

    fn computer(system: System) -> Computer {
        Computer { system, home: "/home/ann".into(), named: None, named_ai: None, makings: None }
    }

    #[tokio::test]
    async fn a_name_counts_when_the_router_leads_it_here_alone() {
        let here = Ipv4Addr::new(192, 168, 178, 20);
        let knows =
            |network: &'static str, found: &'static [Ipv4Addr]| move |name: String| async move { if name == format!("ann-pc.{network}") { found.to_vec() } else { Vec::new() } };
        const HERE: &[Ipv4Addr] = &[Ipv4Addr::new(192, 168, 178, 20)];
        const ALSO_ELSEWHERE: &[Ipv4Addr] = &[Ipv4Addr::new(192, 168, 178, 20), Ipv4Addr::new(192, 168, 178, 21)];
        assert_eq!(name_that_leads_to(here, "Ann-PC\r\n", knows("fritz.box", HERE)).await.as_deref(), Some("ann-pc.fritz.box"));
        assert_eq!(name_that_leads_to(here, "ann-pc.local\n", knows("lan", HERE)).await.as_deref(), Some("ann-pc.lan"));
        for (host, network, found) in [("ann-pc", "fritz.box", ALSO_ELSEWHERE), ("ann-pc", "example.org", HERE), ("Anns PC", "fritz.box", HERE), ("", "fritz.box", HERE)] {
            assert_eq!(name_that_leads_to(here, host, knows(network, found)).await, None, "{host} {network}");
        }
    }

    #[test]
    fn what_windows_is_told_of_a_name_is_what_stands_after_it() {
        let said = "Server:  fritz.box\r\nAddress:  192.168.178.1\r\n\r\nName:    ANN-PC.fritz.box\r\nAddresses:  192.168.178.20\r\n\t  192.168.178.21\r\n";
        assert_eq!(addresses_in(said, "ann-pc.fritz.box"), [Ipv4Addr::new(192, 168, 178, 20), Ipv4Addr::new(192, 168, 178, 21)]);
        assert!(addresses_in("Server:  fritz.box\r\nAddress:  192.168.178.1\r\n\r\n", "ann-pc.lan").is_empty());
    }

    /// This computer has neither of the two, and its own it still has.
    #[test]
    fn an_address_that_is_gone_is_followed_by_the_one_that_is_here() {
        assert_eq!(moved_to("http://10.255.254.253:4400"), address_at_home());
        if let Some(here) = address_at_home() {
            assert_eq!(moved_to(&format!("http://{here}:4400")), None);
        }
        for url in ["http://203.0.113.9:4400", "http://ann-pc.fritz.box:4400", "https://10.255.254.253", "http://localhost:4400", ""] {
            assert_eq!(moved_to(url), None, "{url}");
        }
    }

    #[test]
    fn who_has_tilee_in_the_small_linux_keeps_it() {
        let home = tempfile::tempdir().unwrap();
        let has = |is_tried| Computer { home: home.path().to_owned(), makings: Some(Makings::of_this_windows()), ..computer(System::Mac) }.with_own_linux_if(is_tried).own_linux();
        assert!(has(false).is_none() && has(true).is_some());
        let folder = home.path().join("Library/Application Support/Tilee Server/linux");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("ext4.vhdx"), "").unwrap();
        // Half a move does not count.
        assert!(has(false).is_none());
        std::fs::write(folder.join("used"), "").unwrap();
        assert!(has(false).is_some());
    }

    /// Docker is told before its first start what it would ask in its own window; what is set already stays.
    #[tokio::test]
    async fn docker_keeps_its_window_to_itself() {
        let home = tempfile::tempdir().unwrap();
        let mac = Computer { home: home.path().to_owned(), ..computer(System::Mac) };
        assert!(!mac.docker_starts(mac.desktop_starts().await));
        mac.quiets_docker().await.unwrap();
        assert!(mac.docker_starts(mac.desktop_starts().await));
        let file = home.path().join("Library/Group Containers/group.com.docker/settings-store.json");
        std::fs::write(&file, r#"{ "AutoStart": false, "MemoryMiB": 4096 }"#).unwrap();
        mac.quiets_docker().await.unwrap();
        let settings: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!((&settings["AutoStart"], &settings["MemoryMiB"], &settings["OpenUIOnStartupDisabled"]), (&false.into(), &4096.into(), &true.into()));
        assert!(!mac.docker_starts(mac.desktop_starts().await));
        computer(System::Linux).quiets_docker().await.unwrap();
    }

    /// One that was there before changes only when somebody wants that, and keeps everything else.
    #[tokio::test]
    async fn a_docker_from_before_goes_to_the_background() {
        let home = tempfile::tempdir().unwrap();
        let mac = Computer { home: home.path().to_owned(), ..computer(System::Mac) };
        assert_eq!(mac.desktop_starts().await, None);
        let file = home.path().join("Library/Group Containers/group.com.docker/settings-store.json");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, r#"{ "AutoStart": false, "MemoryMiB": 4096 }"#).unwrap();
        assert_eq!(mac.desktop_starts().await, Some(Starts { by_itself: false, with_window: true }));
        mac.keeps_docker_in_background().await.unwrap();
        assert_eq!(mac.desktop_starts().await, Some(Starts { by_itself: true, with_window: false }));
        let settings: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(settings["MemoryMiB"], 4096);
        // What cannot be read is not replaced.
        std::fs::write(&file, "no settings").unwrap();
        assert!(mac.keeps_docker_in_background().await.is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "no settings");
    }

    #[test]
    fn windows_has_a_switch_for_each_entry() {
        let says = |value: &str| format!("\r\n{SWITCHES}\r\n    Docker Desktop    REG_BINARY    {value}\r\n\r\n");
        for (value, off) in [("030000000000000000000000", true), ("0100000000000000", true), ("020000000000000000000000", false), ("000000000000000000000000", false)] {
            assert_eq!(is_off(&says(value)), off, "{value}");
        }
        assert!(!is_off(""));
    }

    #[test]
    fn docker_is_looked_for_where_each_system_has_it() {
        assert!(computer(System::Mac).places().contains(&"/Applications/Docker.app/Contents/Resources/bin/docker".into()));
        assert!(computer(System::Mac).places().contains(&"/home/ann/.docker/bin/docker".into()));
        assert!(computer(System::Linux).places().contains(&"/usr/bin/docker".into()));
        assert!(computer(System::Windows).places().iter().all(|place| place.to_string_lossy().ends_with("docker.exe")));
    }

    #[test]
    fn a_word_stays_one_word() {
        assert_eq!(quoted("it's $HOME"), r"'it'\''s $HOME'");
        let line = asks_for_administrator(Path::new(r"C:\Users\Ann O'Neil\install.ps1"), &[r"PC\ann"]);
        assert!(line.contains(r#"'"C:\Users\Ann O''Neil\install.ps1"','"PC\ann"'"#), "{line}");
        assert!(line.ends_with("exit $p.ExitCode"));
    }

    #[test]
    fn the_end_of_what_a_program_said() {
        let said: String = (1..=30).map(|n| format!("line {n}  \n\n")).collect();
        let last = last_lines(said.as_bytes());
        assert_eq!((last.lines().count(), last.lines().next()), (12, Some("line 19")));
        assert_eq!(last_lines(b""), "");
    }

    #[tokio::test]
    async fn a_program_that_fails_says_why() {
        let why = said(command("sh").args(["-c", "echo out; echo no >&2; exit 3"])).await.unwrap_err();
        assert_eq!(why.to_string(), "no");
        assert!(said(&mut command("tilee-has-no-such-program")).await.is_err());
    }
}

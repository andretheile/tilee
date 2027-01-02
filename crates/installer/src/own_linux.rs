//! Windows: a small Linux of Tilee's own with Docker in it, so that a server needs no Docker Desktop, which has to be
//! open all the time and shows itself. Windows has the place for it (WSL 2), the Linux is an Alpine as it is published, and
//! its Docker is Alpine's, which is brought up to date whenever it starts.
//!
//! A task of Windows starts it with the computer, before anybody signs in, and looks every few minutes whether it is still
//! there: somebody may put out all of WSL, and so does Windows when it updates that. For as long as the task's program
//! runs, so does the Linux. Making the task is for an administrator, and so is letting other devices in ([`OwnLinux::opens`]);
//! all else is this person's own.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use anyhow::{Context as _, Result, bail};
use sha2::{Digest as _, Sha256};
use tilee_setup::of_windows;
use tokio::io::AsyncWriteExt as _;
use tokio::process::Command;

use crate::computer::{Computer, Docker, Installed, RESTART, as_administrator, command, said};
use crate::own_place::{VERSION, is_newer};
use crate::setup::{Folder, download};
use crate::talk::Talk;

/// What WSL calls it, and what Windows calls the task.
const NAME: &str = "Tilee";
const TASK: &str = "Tilee Server";

/// The Alpine it begins with. From then on it follows `BRANCH`, which a newer Tilee Server moves on.
const ROOT: &str = "https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/x86_64/alpine-minirootfs-3.25.1-x86_64.tar.gz";
const ROOT_SUM: &str = "b1382140c8e6c1b83d2aa7a1e2f1ea96d049110e9e75f79ea64af63ec0fa5a53";
const BRANCH: &str = "v3.25";

/// Starts Docker in it, and ends with it.
const STARTS: &str = "/usr/local/bin/tilee-docker";
/// What it and Docker say.
const LOG: &str = "/var/log/tilee-docker.log";
/// What says in there that it is the one that is used, and no half of a move.
const USED: &str = "/var/lib/tilee-docker/used";

pub struct OwnLinux {
    /// Its disk, and beside that what is known of it.
    folder: PathBuf,
    makings: Makings,
}

/// The programs of Windows that make and keep it. The tests have others.
#[derive(Clone)]
pub struct Makings {
    pub wsl: PathBuf,
    pub tasks: PathBuf,
    pub registry: PathBuf,
    pub powershell: PathBuf,
    /// An Alpine in place of the one that is fetched.
    pub root: Option<PathBuf>,
}

impl Makings {
    pub fn of_this_windows() -> Self {
        Self { wsl: of_windows("wsl.exe"), tasks: of_windows("schtasks.exe"), registry: of_windows("reg.exe"), powershell: of_windows("powershell.exe"), root: None }
    }
}

impl Computer {
    /// None on a system that needs none.
    pub fn own_linux(&self) -> Option<OwnLinux> {
        let makings = self.makings.clone()?;
        Some(OwnLinux { folder: self.running().with_file_name("linux"), makings })
    }
}

impl OwnLinux {
    fn wsl(&self, args: &[&str]) -> Command {
        let mut command = command(&self.makings.wsl);
        // What it says itself is in two bytes each letter otherwise.
        command.env("WSL_UTF8", "1").args(args);
        command
    }

    /// A program in it.
    fn inside(&self, args: &[&str]) -> Command {
        let mut command = self.wsl(&["-d", NAME, "-u", "root", "--exec"]);
        command.args(args);
        command
    }

    fn task(&self, does: &[&str]) -> Command {
        let mut command = command(&self.makings.tasks);
        command.args(does).args(["/tn", TASK]);
        command
    }

    pub fn docker(&self) -> Docker {
        Docker::in_own_linux(self.makings.wsl.clone(), &["-d", NAME, "-u", "root", "--exec", "/usr/bin/docker"])
    }

    /// Whether Tilee is in there, or will be.
    pub fn is_used(&self) -> bool {
        self.folder.join("used").exists() && self.folder.join("ext4.vhdx").exists()
    }

    /// Whether the Tilee that moved here is still where it was before, too.
    pub fn has_left_one(&self) -> bool {
        std::fs::read_to_string(self.folder.join("used")).is_ok_and(|from| from == LEFT)
    }

    /// From now on it is the one. `left` when another one is still where that came from.
    pub async fn is_the_one(&self, left: bool) -> Result<()> {
        said(&mut self.inside(&["/bin/sh", "-c", "mkdir -p \"$(dirname \"$0\")\" && touch \"$0\"", USED])).await?;
        Ok(tokio::fs::write(self.folder.join("used"), if left { LEFT } else { "" }).await?)
    }

    /// Whether an administrator has done their part.
    pub async fn is_prepared(&self) -> bool {
        said(&mut self.wsl(&["--version"])).await.is_ok() && said(&mut self.task(&["/query"])).await.is_ok()
    }

    /// Has an administrator do that: WSL, and the task.
    pub async fn prepares(&self, computer: &Computer) -> Result<Installed> {
        let code = as_administrator(&self.makings.powershell, PREPARES, &[&computer.person().await?, STARTS]).await?;
        Ok(if code == RESTART { Installed::AfterRestart } else { Installed::Yes })
    }

    /// Makes it anew, with Docker in it. It does not run yet.
    pub async fn makes(&self, talk: &Talk) -> Result<()> {
        // One that was not finished, as the computer went off meanwhile.
        self.forgets().await?;
        // It would greet the person in a window of its own.
        let greeted = ["add", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Lxss", "/v", "OOBEComplete", "/t", "REG_DWORD", "/d", "1", "/f"];
        let _ = said(command(&self.makings.registry).args(greeted)).await;
        let fetched = Folder::new().context("a folder")?;
        let root = if let Some(root) = &self.makings.root {
            root.clone()
        } else {
            let root = fetched.path().join("linux.tar.gz");
            download(talk, ROOT, &root).await?;
            if sum(&root).await? != ROOT_SUM {
                bail!("{ROOT} sent something else than the file");
            }
            root
        };
        tokio::fs::create_dir_all(&self.folder).await?;
        said(self.wsl(&["--import", NAME]).arg(&self.folder).arg(&root).args(["--version", "2"])).await?;
        self.writes("/etc/wsl.conf", SETTINGS).await?;
        self.writes(STARTS, &starts()).await?;
        said(&mut self.inside(&["/sbin/apk", "add", "--no-cache", "docker", "docker-cli-compose", "passt"])).await?;
        // It reads its settings when it starts.
        said(&mut self.wsl(&["--terminate", NAME])).await.map(drop)
    }

    /// Starts Docker in it, and waits until that answers. One that is not used yet only runs for as long as this person is
    /// signed in.
    pub async fn starts(&self) -> Result<()> {
        if self.is_used() {
            self.follows_program().await?;
            if said(&mut self.task(&["/run"])).await.is_ok() && self.answers_within(Duration::from_secs(120)).await {
                return Ok(());
            }
        }
        // Once this one has ended, the task does it: one at a time has Docker.
        self.inside(&[STARTS, "now"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().context("WSL")?;
        if self.answers_within(Duration::from_secs(300)).await {
            return Ok(());
        }
        bail!("{}", said(&mut self.inside(&["/usr/bin/tail", "-n", "12", LOG])).await.unwrap_or_else(|why| format!("{why:#}")))
    }

    async fn answers_within(&self, patience: Duration) -> bool {
        let until = tokio::time::Instant::now() + patience;
        while self.docker().answers().await.is_err() {
            if tokio::time::Instant::now() > until {
                return false;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        true
    }

    /// What starts it is of this version, unless a newer Tilee Server was here.
    async fn follows_program(&self) -> Result<()> {
        let there = said(&mut self.inside(&["/bin/cat", STARTS])).await.unwrap_or_default();
        let of = there.lines().find_map(|line| line.strip_prefix(OF)).unwrap_or_default();
        if there == starts() || is_newer(of, VERSION) { Ok(()) } else { self.writes(STARTS, &starts()).await }
    }

    async fn writes(&self, file: &str, text: &str) -> Result<()> {
        let mut writer = self.inside(&["/bin/sh", "-c", "cat > \"$0\" && chmod 755 \"$0\"", file]).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn()?;
        writer.stdin.take().context("an input")?.write_all(text.as_bytes()).await?;
        let ended = writer.wait_with_output().await?;
        if !ended.status.success() {
            bail!("{file}: {}", crate::computer::last_lines(&ended.stderr));
        }
        Ok(())
    }

    /// Whether the home network gets in at these ports and at no others.
    pub async fn has_open(&self, ports: &[u16]) -> bool {
        self.open().await == listed(ports)
    }

    async fn open(&self) -> String {
        tokio::fs::read_to_string(self.folder.join("ports")).await.unwrap_or_default()
    }

    /// Sees to that, which an administrator has to allow. By itself Windows leads only this computer to what answers in the
    /// Linux.
    pub async fn opens(&self, ports: &[u16]) -> Result<()> {
        let (before, wanted) = (self.open().await, listed(ports));
        for port in ports.iter().filter(|port| !before.split(',').any(|open| open == port.to_string())) {
            std::net::TcpListener::bind(("0.0.0.0", *port)).with_context(|| format!("port {port}"))?;
        }
        // Where WSL has Windows' own network, somebody set that up, and both would want the same port.
        let network = said(&mut self.inside(&["wslinfo", "--networking-mode"])).await.unwrap_or_default();
        let leads = if network.trim() == "mirrored" { "no" } else { "yes" };
        as_administrator(&self.makings.powershell, OPENS, &[&format!("ports:{before}"), &format!("ports:{wanted}"), leads]).await?;
        Ok(tokio::fs::write(self.folder.join("ports"), wanted).await?)
    }

    /// Deletes it with everything in it, and the task.
    pub async fn goes(&self) -> Result<()> {
        if !self.has_open(&[]).await {
            self.opens(&[]).await?;
        }
        let _ = tokio::fs::remove_file(self.folder.join("ports")).await;
        if said(&mut self.task(&["/query"])).await.is_ok() {
            said(&mut self.task(&["/delete", "/f"])).await?;
        }
        self.forgets().await
    }

    /// The same without the task, which finds nothing to start then.
    pub async fn forgets(&self) -> Result<()> {
        if said(&mut self.wsl(&["--list", "--quiet"])).await.is_ok_and(|names| names.lines().any(|name| name.trim() == NAME)) {
            said(&mut self.wsl(&["--unregister", NAME])).await?;
        }
        let _ = tokio::fs::remove_file(self.folder.join("used")).await;
        let _ = tokio::fs::remove_dir(&self.folder).await;
        Ok(())
    }
}

/// In the file "used": the Tilee from before has not been deleted yet.
const LEFT: &str = "left";

fn listed(ports: &[u16]) -> String {
    ports.iter().map(u16::to_string).collect::<Vec<_>>().join(",")
}

async fn sum(file: &Path) -> Result<String> {
    let bytes = tokio::fs::read(file).await?;
    Ok(Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect())
}

/// It starts no program of Windows, which whoever has its Docker could make it do.
const SETTINGS: &str = "[interop]\nenabled=false\nappendWindowsPath=false\n";

/// Before the version of the program that wrote it.
const OF: &str = "# Written by Tilee Server ";

fn starts() -> String {
    STARTS_DOCKER.replace("{of}", &format!("{OF}{VERSION}")).replace("{used}", USED).replace("{branch}", BRANCH).replace("{log}", LOG)
}

const STARTS_DOCKER: &str = r#"#!/bin/sh
{of}
# Docker in this small Linux. Windows starts this with the computer, and every few minutes: then it ends at once.
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
[ -e {used} ] || [ "$1" = now ] || exit 0
# All Linuxes of WSL share one network, and of two Dockers in there, each takes away the rules by which the other's containers
# reach each other. So this one has a network of its own. pasta leads out of it, and to what is open in it. What is open for this
# computer alone stays so, and nothing in it reaches what is open for the computer alone outside.
network=/run/tilee-network
leads() {
  pgrep pasta >/dev/null || pasta --netns "$network" --config-net --runas 0 --host-lo-to-ns-lo --no-map-gw -t auto -u auto -T none -U none --quiet 9>&-
}
exec 9>/run/tilee-docker.lock
flock -n 9 || { leads; exit 0; }
nsenter --net="$network" true 2>/dev/null || { touch "$network" && unshare --net="$network" true; }
log={log}
if [ "$(wc -c 2>/dev/null <"$log" || echo 0)" -gt 5000000 ]; then mv "$log" "$log.1"; fi
exec >>"$log" 2>&1
echo "$(date -u +%FT%TZ) begins"
# Before anything runs in it, and without a connection on another day.
for part in main community; do echo "https://cdn.alpinelinux.org/{branch}/$part"; done >/etc/apk/repositories
timeout 300 apk upgrade --no-cache --available || echo "not brought up to date"
echo "$(date -u +%FT%TZ) starts Docker"
leads
exec nsenter --net="$network" dockerd --log-level warn
"#;

/// Who uses it, what starts Docker in it, and where to write what happened. For somebody who is an administrator Windows
/// starts it before anybody has signed in. For anybody else that wants their password, so it starts when they sign in, and
/// `conhost --headless` keeps a black window away.
const PREPARES: &str = r#"param([string]$Person, [string]$Starts, [string]$Log)
$ErrorActionPreference = 'Stop'
Start-Transcript -Path $Log | Out-Null
try {
  $restart = $false
  $system = [Environment]::SystemDirectory
  $wsl = Join-Path $system 'wsl.exe'
  & $wsl --status | Out-Null
  if ($LASTEXITCODE -ne 0) {
    & $wsl --install --no-distribution
    $restart = $true
  } else {
    & $wsl --version | Out-Null
    if ($LASTEXITCODE -ne 0) { & $wsl --update }
  }
  $one = ([Security.Principal.NTAccount]$Person).Translate([Security.Principal.SecurityIdentifier])
  $runs = "-d Tilee -u root --exec $Starts"
  if ($one -eq [Security.Principal.WindowsIdentity]::GetCurrent().User) {
    $does = New-ScheduledTaskAction -Execute $wsl -Argument $runs
    $who = New-ScheduledTaskPrincipal -UserId $one.Value -LogonType S4U
    $first = New-ScheduledTaskTrigger -AtStartup
  } else {
    $does = New-ScheduledTaskAction -Execute (Join-Path $system 'conhost.exe') -Argument "--headless `"$wsl`" $runs"
    $who = New-ScheduledTaskPrincipal -UserId $one.Value -LogonType Interactive
    $first = New-ScheduledTaskTrigger -AtLogOn -User $Person
  }
  $again = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5)
  $how = New-ScheduledTaskSettingsSet -ExecutionTimeLimit 0 -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
  Register-ScheduledTask -Force -TaskName 'Tilee Server' -Action $does -Principal $who -Settings $how -Trigger $first, $again | Out-Null
  # From now on it is this person's own, to start and to delete.
  $service = New-Object -ComObject Schedule.Service
  $service.Connect()
  $service.GetFolder('\').GetTask('Tilee Server').SetSecurityDescriptor("D:(A;;FA;;;BA)(A;;FA;;;SY)(A;;FA;;;$($one.Value))", 0)
  if ($restart) { exit 3010 }
  exit 0
} catch {
  Write-Output "$_"
  exit 1
} finally {
  Stop-Transcript | Out-Null
}
"#;

/// The ports that were open before and those that shall be, each behind "ports:", and whether Windows has to lead there. It
/// leads to `::1`, as this service of Windows' starts before the Linux, and would find itself at `127.0.0.1` then. Where WSL has
/// Windows' own network, there is a firewall of its own before the Linux, by this number of WSL's.
const OPENS: &str = r#"param([string]$Before, [string]$Now, [string]$Leads, [string]$Log)
$ErrorActionPreference = 'Stop'
Start-Transcript -Path $Log | Out-Null
try {
  $netsh = Join-Path ([Environment]::SystemDirectory) 'netsh.exe'
  $of = { param($ports) $ports.Substring(6).Split(',') | Where-Object { $_ } }
  foreach ($port in & $of $Before) { & $netsh interface portproxy delete v4tov6 listenaddress=0.0.0.0 listenport=$port | Out-Null }
  Get-NetFirewallRule -Name 'Tilee-Server' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  $own = Get-Command New-NetFirewallHyperVRule -ErrorAction SilentlyContinue
  if ($own) { Get-NetFirewallHyperVRule -Name 'Tilee-Server' -ErrorAction SilentlyContinue | Remove-NetFirewallHyperVRule }
  $ports = @(& $of $Now)
  if ($ports.Count -gt 0) {
    New-NetFirewallRule -Name 'Tilee-Server' -DisplayName 'Tilee Server' -Direction Inbound -Action Allow -Protocol TCP -LocalPort $ports | Out-Null
    if ($Leads -eq 'yes') {
      foreach ($port in $ports) {
        & $netsh interface portproxy add v4tov6 listenaddress=0.0.0.0 listenport=$port connectaddress=::1 connectport=$port
        if ($LASTEXITCODE -ne 0) { throw "port $port" }
      }
    } elseif ($own) {
      New-NetFirewallHyperVRule -Name 'Tilee-Server' -DisplayName 'Tilee Server' -Direction Inbound -Action Allow -VMCreatorId '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}' -Protocol TCP -LocalPorts $ports | Out-Null
    }
  }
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

    #[test]
    fn what_starts_docker_is_whole() {
        let starts = starts();
        assert!(!["{of}", "{used}", "{branch}", "{log}"].iter().any(|gap| starts.contains(gap)) && starts.contains(&format!("\n{OF}{VERSION}\n")), "{starts}");
        let read = std::process::Command::new("sh").args(["-n", "-c", &starts]).status();
        assert!(cfg!(windows) || read.unwrap().success());
        // It begins with an Alpine of the branch that it follows.
        assert!(ROOT.contains(&format!("/alpine/{BRANCH}/releases/")));
    }

    #[tokio::test]
    async fn a_file_is_known_by_its_sum() {
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), "abc").unwrap();
        assert_eq!(sum(file.path()).await.unwrap(), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn it_is_used_once_it_is_whole() {
        let folder = tempfile::tempdir().unwrap();
        let linux = OwnLinux { folder: folder.path().to_owned(), makings: Makings::of_this_windows() };
        std::fs::write(folder.path().join("ext4.vhdx"), "").unwrap();
        assert!(!linux.is_used());
        std::fs::write(folder.path().join("used"), "").unwrap();
        assert!(linux.is_used() && !linux.has_left_one());
        std::fs::write(folder.path().join("used"), LEFT).unwrap();
        assert!(linux.is_used() && linux.has_left_one());
    }
}

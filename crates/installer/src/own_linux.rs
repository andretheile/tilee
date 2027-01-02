//! Windows: a small Linux of Tilee's own with Docker in it, so that a server needs no Docker Desktop, which has to be
//! open all the time and shows itself. Windows has the place for it (WSL 2), the Linux is an Alpine as it is published, and
//! its Docker is Alpine's, which is brought up to date whenever it starts. What runs in there is `tilee-docker.sh`, which also
//! says how that Docker and the Linux around it are renewed as a whole, while everybody's data stays.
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

/// The Alpine that it is, and the one whose packages each system in it is made of. A system stays with its branch until it is
/// renewed: going on to the next one in place could not be taken back.
const ROOT: &str = "https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/x86_64/alpine-minirootfs-3.25.1-x86_64.tar.gz";
const ROOT_SUM: &str = "b1382140c8e6c1b83d2aa7a1e2f1ea96d049110e9e75f79ea64af63ec0fa5a53";
const BRANCH: &str = "v3.25";

/// Starts Docker in it, and ends with it.
const STARTS: &str = "/usr/local/bin/tilee-docker";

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
        Docker::in_own_linux(self.makings.wsl.clone(), &["-d", NAME, "-u", "root", "--exec", STARTS, "in", "one", "docker"])
    }
    /// The one in the system that is to take its place.
    pub fn next_docker(&self) -> Docker {
        Docker::in_own_linux(self.makings.wsl.clone(), &["-d", NAME, "-u", "root", "--exec", STARTS, "in", "other", "docker"])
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
        self.has_done("used").await?;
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
        said(&mut self.inside(&[STARTS, "makes", "one"])).await?;
        // It reads its settings when it starts.
        said(&mut self.wsl(&["--terminate", NAME])).await.map(drop)
    }

    /// Starts Docker in it, and waits until that answers. One that is not used yet only runs for as long as this person is
    /// signed in.
    pub async fn starts(&self) -> Result<()> {
        if self.is_used() {
            self.follows_program().await?;
            if said(&mut self.task(&["/run"])).await.is_ok() && answers_within(&self.docker(), Duration::from_secs(120)).await {
                return Ok(());
            }
        }
        // Once this one has ended, the task does it: one at a time has Docker.
        self.begins("now")?;
        if answers_within(&self.docker(), Duration::from_secs(300)).await {
            return Ok(());
        }
        bail!("{}", said(&mut self.inside(&[STARTS, "log"])).await.unwrap_or_else(|why| format!("{why:#}")))
    }

    /// Makes the next Linux with its Docker beside the one that runs, and starts it, without anybody's data.
    pub async fn makes_next(&self) -> Result<()> {
        self.follows_program().await?;
        said(&mut self.inside(&[STARTS, "makes", "other"])).await?;
        self.begins("tries")?;
        if !answers_within(&self.next_docker(), Duration::from_secs(120)).await {
            bail!("Docker does not answer in the new Linux");
        }
        Ok(())
    }

    /// The next one becomes the one, with everybody's data. It is on trial until `stays`.
    pub async fn changes(&self) -> Result<()> {
        self.has_done("changes").await?;
        self.starts().await
    }
    /// One that is on trial makes room for the one before.
    pub async fn goes_back(&self) -> Result<()> {
        self.ends_trial().await?;
        self.starts().await
    }
    /// The same where nobody knows whether one is, without waiting for its Docker.
    pub async fn ends_trial(&self) -> Result<()> {
        self.follows_program().await?;
        self.has_done("back").await
    }
    /// The one stays, and the other is deleted.
    pub async fn stays(&self) -> Result<()> {
        self.has_done("stays").await
    }

    async fn has_done(&self, what: &str) -> Result<()> {
        said(&mut self.inside(&[STARTS, what])).await.map(drop)
    }

    /// Has it do something that goes on for as long as this program runs.
    fn begins(&self, what: &str) -> Result<()> {
        self.inside(&[STARTS, what]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().context("WSL").map(drop)
    }

    /// What starts it is of this version, unless a newer Tilee Server was here.
    async fn follows_program(&self) -> Result<()> {
        let there = said(&mut self.inside(&["/bin/cat", STARTS])).await.unwrap_or_default();
        let of = there.lines().find_map(|line| line.strip_prefix(OF)).unwrap_or_default();
        // That of 0.7 knows of no system in it. What it runs ends here, and the one of now takes that over (`takes_over`).
        if !there.is_empty() && !there.contains("/tilee/one") {
            // Without that the task would be taken for one that runs for a moment more, and not be started again.
            let _ = said(&mut self.task(&["/end"])).await;
            said(&mut self.wsl(&["--terminate", NAME])).await?;
        } else if there == starts() || is_newer(of, VERSION) {
            return Ok(());
        }
        self.writes(STARTS, &starts()).await
    }

    /// In place of the file, which may be running.
    async fn writes(&self, file: &str, text: &str) -> Result<()> {
        let mut writer = self
            .inside(&["/bin/sh", "-c", "cat > \"$0.new\" && chmod 755 \"$0.new\" && mv \"$0.new\" \"$0\"", file])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()?;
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

async fn answers_within(docker: &Docker, patience: Duration) -> bool {
    let until = tokio::time::Instant::now() + patience;
    while docker.answers().await.is_err() {
        if tokio::time::Instant::now() > until {
            return false;
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    true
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
    // Git on a Windows may have written its lines as Windows does.
    include_str!("tilee-docker.sh").replace('\r', "").replace("{of}", &format!("{OF}{VERSION}")).replace("{branch}", BRANCH)
}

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
        assert!(!["{of}", "{branch}"].iter().any(|gap| starts.contains(gap)) && starts.contains(&format!("\n{OF}{VERSION}\n")), "{starts}");
        let read = std::process::Command::new("sh").args(["-n", "-c", &starts]).status();
        assert!(cfg!(windows) || read.unwrap().success());
        // Both are the same Alpine.
        assert!(ROOT.contains(&format!("/alpine/{BRANCH}/releases/")));
    }

    /// The small Linux as a folder, with the script in it. Of its programs there is only what moves and deletes files.
    #[cfg(unix)]
    struct Inside(tempfile::TempDir);

    #[cfg(unix)]
    impl Inside {
        fn new() -> Self {
            let inside = Self(tempfile::tempdir().unwrap());
            let at = inside.0.path().to_str().unwrap();
            let here = |script: String| {
                let places = [
                    ("=/var/lib/tilee-docker", "=/its/before"),
                    (" /var/lib/docker", " /its/docker"),
                    ("/run/tilee", "/its/run"),
                    ("/tilee", "/its/disk"),
                    ("/proc/mounts", "/its/mounts"),
                    (" /etc/apk", " /its/apk"),
                    ("PATH=", "PATH=/its/programs:"),
                    ("/its/", &format!("{at}/")),
                ];
                places.iter().fold(script, |script, (there, here)| script.replace(there, here))
            };
            for folder in ["programs", "apk/keys", "before", "disk/volumes/ann"] {
                std::fs::create_dir_all(inside.at(folder)).unwrap();
            }
            inside.writes("disk/volumes/ann/file", "everybody's");
            inside.writes("mounts", "/dev/sdc / ext4 rw 0 0\n");
            let nothing = |code| format!("#!/bin/sh\nexit {code}\n");
            for (name, program) in [
                ("script", here(starts())),
                ("programs/apk", nothing(0)),
                ("programs/flock", nothing(0)),
                ("programs/pgrep", nothing(1)),
                ("programs/unshare", nothing(0)),
                ("programs/sleep", nothing(0)),
            ] {
                inside.writes(name, &program);
            }
            inside
        }
        fn at(&self, name: &str) -> PathBuf {
            self.0.path().join(name)
        }
        /// By another process, as `program` in tests/conversation.rs: some are run.
        fn writes(&self, name: &str, text: &str) {
            let does = r#"mkdir -p "$(dirname "$0")" && printf %s "$1" > "$0" && chmod 755 "$0""#;
            let written = std::process::Command::new("sh").args(["-c", does]).arg(self.at(name)).arg(text).status();
            assert!(written.unwrap().success());
        }
        fn reads(&self, name: &str) -> String {
            std::fs::read_to_string(self.at(name)).unwrap_or_default()
        }
        fn does(&self, words: &[&str]) -> bool {
            let ended = std::process::Command::new(self.at("script")).args(words).output().unwrap();
            assert_eq!(self.reads("disk/volumes/ann/file"), "everybody's", "{words:?}: {}", String::from_utf8_lossy(&ended.stderr));
            ended.status.success()
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_system_goes_alone_and_never_with_what_is_mounted_in_it() {
        let inside = Inside::new();
        for (one, wants, gone, stays) in
            [(None, "one", "a", "b"), (Some("b\n"), "other", "a", "b"), (Some("a\n"), "other", "b", "a"), (Some(""), "one", "a", "b"), (Some(" "), "other", "b", "a")]
        {
            inside.writes("disk/a/old", "");
            inside.writes("disk/b/old", "");
            if let Some(one) = one {
                inside.writes("disk/one", one);
            }
            assert!(inside.does(&["makes", wants]), "{one:?}");
            assert!(!inside.at(&format!("disk/{gone}/old")).exists() && inside.at(&format!("disk/{stays}/old")).exists(), "{one:?}");
        }
        inside.writes("disk/one", "a\n");
        inside.writes("disk/b/old", "");
        for words in [&["makes"][..], &["makes", "both"]] {
            assert!(!inside.does(words) && inside.at("disk/a/old").exists() && inside.at("disk/b/old").exists(), "{words:?}");
        }

        let disk = inside.at("disk").display().to_string();
        for mounted in [format!("C:\\134 {disk}/b/mnt/c 9p rw 0 0\n"), format!("/dev/sdc {disk}/b ext4 rw 0 0\n")] {
            inside.writes("mounts", &mounted);
            assert!(!inside.does(&["makes", "other"]) && !inside.does(&["stays"]) && inside.at("disk/b/old").exists(), "{mounted}");
        }
        std::fs::remove_file(inside.at("mounts")).unwrap();
        assert!(!inside.does(&["stays"]) && inside.at("disk/b/old").exists(), "nobody knows what is mounted");
        inside.writes("mounts", &format!("/dev/sdc {disk}/a/mnt ext4 rw 0 0\n"));
        assert!(inside.does(&["stays"]) && !inside.at("disk/b").exists() && inside.at("disk/a/old").exists());
    }

    /// Of 0.7, with Docker in this Linux itself. The power may go at any time, and there may be no connection for a while.
    #[cfg(unix)]
    #[test]
    fn one_from_before_is_taken_over_with_all_that_its_docker_had() {
        let inside = Inside::new();
        std::fs::rename(inside.at("disk/volumes"), inside.at("volumes")).unwrap();
        let of_before = || {
            inside.writes("before/used", "");
            inside.writes("docker/image", "its images");
            std::fs::rename(inside.at("volumes"), inside.at("docker/volumes")).unwrap();
        };
        of_before();
        let task = || std::process::Command::new(inside.at("script")).status().unwrap().success();
        // While its Docker still runs, nothing is touched.
        inside.writes("programs/pgrep", "#!/bin/sh\n[ \"$1\" = dockerd ]\n");
        assert!(!task() && inside.reads("docker/volumes/ann/file") == "everybody's");
        inside.writes("programs/pgrep", "#!/bin/sh\nexit 1\n");

        inside.writes("programs/apk", "#!/bin/sh\nexit 1\n");
        assert!(!inside.does(&[]) && inside.reads("docker/image") == "its images");
        inside.writes("programs/apk", "#!/bin/sh\n");
        assert!(inside.does(&[]));
        assert_eq!(inside.reads("disk/a/var/lib/docker/image"), "its images");
        assert!(inside.at("disk/used").exists() && !inside.at("docker").exists() && !inside.at("before/used").exists());

        // Broken off at the end.
        inside.writes("before/used", "");
        assert!(inside.does(&[]) && !inside.at("before/used").exists());
        assert_eq!(inside.reads("disk/a/var/lib/docker/image"), "its images");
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

//! This computer: where the program keeps what it needs, what the computer is called, and how the program starts by itself.

use std::env;
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use anyhow::{Context as _, Result, bail};
use serde::{Deserialize, Serialize};
use tilee_rules::computer::ComputerToken;
use tilee_setup::of_windows;

use crate::own::Own;

/// What it keeps between two starts.
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Kept {
    pub server: Option<Server>,
    /// The name of the model that it fetched, once one was chosen.
    pub model: Option<String>,
    /// The one that answers instead, which this computer had before.
    pub own: Option<Own>,
    /// Whether it starts by itself. Nothing before anybody was asked.
    pub starts_by_itself: Option<bool>,
}

/// The server that has its AI from here.
#[derive(Clone, Serialize, Deserialize)]
pub struct Server {
    pub origin: String,
    pub token: ComputerToken,
    /// The file with the authority that signs its certificate, where that is its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authority: Option<String>,
}

/// The program's own folder. Nothing else on the computer is touched, but for the entry by which it starts by itself.
pub struct Folder(PathBuf);

impl Folder {
    /// Where programs of this system keep such things; `TILEE_AI_FOLDER` names another place, such as a larger disk.
    pub fn of_this_computer() -> Result<Self> {
        let set = |name: &str| env::var_os(name).filter(|value| !value.is_empty()).map(PathBuf::from);
        let folder = set("TILEE_AI_FOLDER").or_else(|| {
            if cfg!(windows) {
                Some(set("LOCALAPPDATA")?.join("Tilee AI"))
            } else if cfg!(target_os = "macos") {
                Some(set("HOME")?.join("Library/Application Support/Tilee AI"))
            } else {
                Some(set("XDG_DATA_HOME").or_else(|| Some(set("HOME")?.join(".local/share")))?.join("tilee-ai"))
            }
        });
        Self::at(folder.context("there is no folder of yours to keep the model in: name one with TILEE_AI_FOLDER")?)
    }

    pub fn at(folder: PathBuf) -> Result<Self> {
        fs::create_dir_all(&folder).with_context(|| format!("the folder {} cannot be made", folder.display()))?;
        Ok(Self(folder))
    }

    pub fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }

    /// Nobody else uses it while this is there: a second program would answer the same questions again.
    pub fn alone(&self) -> Result<File> {
        let lock = File::create(self.path("lock"))?;
        match lock.try_lock() {
            Ok(()) => Ok(lock),
            Err(fs::TryLockError::WouldBlock) => bail!("this program runs on this computer already: close its other window first, and try again"),
            Err(fs::TryLockError::Error(error)) => Err(error.into()),
        }
    }

    pub fn kept(&self) -> Result<Kept> {
        match fs::read(self.path("settings.json")) {
            Ok(kept) => {
                serde_json::from_slice(&kept).with_context(|| format!("{} cannot be read; connect this computer again with a new code", self.path("settings.json").display()))
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Kept::default()),
            Err(error) => Err(error.into()),
        }
    }

    /// The whole of it or nothing is written, and nobody else reads it: with the token anybody could answer in the place of
    /// this computer.
    pub fn keep(&self, kept: &Kept) -> Result<()> {
        let (file, new) = (self.path("settings.json"), self.path("settings.new"));
        let mut options = OpenOptions::new();
        options.create(true).write(true).truncate(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut to = options.open(&new)?;
        to.write_all(&serde_json::to_vec_pretty(kept)?)?;
        to.sync_all()?;
        drop(to);
        Ok(fs::rename(new, file)?)
    }

    /// Deletes all of it.
    pub fn remove(self) -> io::Result<()> {
        fs::remove_dir_all(self.0)
    }
}

/// What people call this computer.
pub fn name() -> String {
    let said = |program: &str, arguments: &[&str]| {
        let said = Command::new(program).args(arguments).stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
        Some(String::from_utf8_lossy(&said.stdout).trim().to_owned()).filter(|name| !name.is_empty())
    };
    let named = if cfg!(windows) {
        env::var("COMPUTERNAME").ok()
    } else if cfg!(target_os = "macos") {
        said("scutil", &["--get", "ComputerName"])
    } else {
        fs::read_to_string("/proc/sys/kernel/hostname").ok().map(|name| name.trim().to_owned())
    };
    named.unwrap_or_else(|| "?".to_owned())
}

/// The entry by which a program starts when its person signs in to the computer. It is one of this person alone, and needs
/// no rights of an administrator.
pub struct Entry {
    /// The program, in its own folder: where it was downloaded to it may be deleted.
    program: PathBuf,
    /// Where the entry stands, where that is a file.
    file: Option<PathBuf>,
}

const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
const NAME: &str = "Tilee AI";

impl Entry {
    pub fn of(folder: &Folder) -> Self {
        let home = |inside: &str| env::var_os("HOME").map(|home| Path::new(&home).join(inside));
        let file = if cfg!(target_os = "macos") {
            home("Library/LaunchAgents/app.tilee.ai.plist")
        } else if cfg!(windows) {
            None
        } else {
            let own = env::var_os("XDG_CONFIG_HOME").filter(|value| !value.is_empty()).map(PathBuf::from).or_else(|| home(".config"));
            own.map(|own| own.join("systemd/user/tilee-ai.service"))
        };
        Self { program: folder.path(&format!("tilee-ai{}", env::consts::EXE_SUFFIX)), file }
    }

    /// Has the program start by itself from the next time on.
    pub fn make(&self) -> Result<()> {
        let running = env::current_exe()?;
        if running != self.program {
            // One that is there may be running, and Windows writes over no such program.
            let old = self.program.with_extension("old");
            _ = fs::remove_file(&old);
            _ = fs::rename(&self.program, &old);
            fs::copy(&running, &self.program).with_context(|| format!("the program cannot be copied to {}", self.program.display()))?;
        }
        if cfg!(windows) {
            let start = format!("\"{}\" {}", of_windows("cmd.exe").display(), self.in_small_window());
            return run(&of_windows("reg.exe"), ["add", RUN_KEY, "/v", NAME, "/t", "REG_SZ", "/d", &start, "/f"].map(OsString::from));
        }
        let file = self.file.as_ref().context("this computer has no folder of yours (HOME)")?;
        fs::create_dir_all(file.parent().context("it has a folder")?)?;
        fs::write(file, if cfg!(target_os = "macos") { self.launch_agent() } else { self.unit() })?;
        if cfg!(target_os = "linux") {
            run("systemctl".as_ref(), ["--user", "daemon-reload"].map(OsString::from))?;
            run("systemctl".as_ref(), ["--user", "enable", "tilee-ai.service"].map(OsString::from))?;
        }
        Ok(())
    }

    /// Starts it now, as it starts by itself later. It lives on when the window that this one is in is closed.
    pub fn start(&self) -> Result<()> {
        #[cfg(windows)]
        {
            // Its quotes are for cmd.exe, which reads them in another way than other programs.
            let started = std::os::windows::process::CommandExt::raw_arg(&mut Command::new(of_windows("cmd.exe")), self.in_small_window()).status()?;
            if started.success() { Ok(()) } else { bail!("cmd.exe did not start it") }
        }
        #[cfg(not(windows))]
        if cfg!(target_os = "macos") {
            run("launchctl".as_ref(), [OsString::from("load"), self.file.as_ref().context("there is no entry")?.into()])
        } else {
            run("systemctl".as_ref(), ["--user", "start", "tilee-ai.service"].map(OsString::from))
        }
    }

    /// Ends the one that started by itself, which nobody sees: whoever starts it by hand wants to see what it does. That of
    /// Windows has a window that can be closed.
    pub fn stop(&self) {
        let Some(file) = self.file.as_ref().filter(|file| file.exists()) else { return };
        _ = if cfg!(target_os = "macos") {
            run("launchctl".as_ref(), [OsString::from("unload"), file.into()])
        } else {
            run("systemctl".as_ref(), ["--user", "stop", "tilee-ai.service"].map(OsString::from))
        };
    }

    /// The same on Windows, where it is found by its place. It is not in `stop`, as whoever closes a window knows better.
    pub fn ends_window(&self) {
        if cfg!(windows) {
            let program = self.program.display().to_string().replace('\'', "''");
            let ends = format!(
                "Get-Process tilee-ai -ErrorAction SilentlyContinue | Where-Object {{ $_.Path -eq '{program}' -and $_.Id -ne {} }} | Stop-Process -Force",
                std::process::id()
            );
            _ = run(&of_windows("powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", &ends].map(OsString::from));
        }
    }

    /// How cmd.exe starts it in a window of its own, which is small at first and can be closed.
    fn in_small_window(&self) -> String {
        format!(r#"/c start "{NAME}" /min "{}""#, self.program.display())
    }

    /// It no longer does. That it never did is no failure.
    pub fn remove(&self) {
        if cfg!(windows) {
            _ = run(&of_windows("reg.exe"), ["delete", RUN_KEY, "/v", NAME, "/f"].map(OsString::from));
        }
        let Some(file) = self.file.as_ref().filter(|file| file.exists()) else { return };
        if cfg!(target_os = "linux") {
            _ = run("systemctl".as_ref(), ["--user", "disable", "tilee-ai.service"].map(OsString::from));
        }
        _ = fs::remove_file(file);
    }

    fn launch_agent(&self) -> String {
        let shown = |path: PathBuf| path.display().to_string().replace('&', "&amp;").replace('<', "&lt;");
        let (program, log) = (shown(self.program.clone()), shown(self.program.with_extension("log")));
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>app.tilee.ai</string>
  <key>ProgramArguments</key><array><string>{program}</string></array>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>{log}</string>
  <key>StandardErrorPath</key><string>{log}</string>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
"#
        )
    }

    fn unit(&self) -> String {
        // A percent sign stands for something else in such a file.
        let program = self.program.display().to_string().replace('\\', r"\\").replace('"', "\\\"").replace('%', "%%");
        format!("[Unit]\nDescription=The AI of a Tilee server\n\n[Service]\nExecStart=\"{program}\"\nRestart=on-failure\nRestartSec=30\n\n[Install]\nWantedBy=default.target\n")
    }
}

fn run(program: &Path, arguments: impl IntoIterator<Item = OsString>) -> Result<()> {
    let said = Command::new(program).args(arguments).stdin(Stdio::null()).output().with_context(|| format!("{} does not start", program.display()))?;
    if !said.status.success() {
        bail!("{}: {}", program.display(), String::from_utf8_lossy(&said.stderr).trim());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_it_keeps_is_there_again_and_for_nobody_else() {
        let data = tempfile::tempdir().unwrap();
        let folder = Folder::at(data.path().join("Tilee AI")).unwrap();
        assert!(folder.kept().unwrap().server.is_none());
        let token = ComputerToken::try_from(format!("bh_{}", "a".repeat(43))).unwrap();
        let server = Some(Server { origin: "https://tilee.example".into(), token: token.clone(), authority: None });
        folder.keep(&Kept { server, model: Some("Qwen3.5-4B".into()), ..Kept::default() }).unwrap();
        let kept = folder.kept().unwrap();
        assert!(kept.server.is_some_and(|server| server.token == token) && kept.model.as_deref() == Some("Qwen3.5-4B"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            assert_eq!(fs::metadata(folder.path("settings.json")).unwrap().permissions().mode() & 0o777, 0o600);
        }
    }

    #[test]
    fn only_one_program_uses_the_folder() {
        let data = tempfile::tempdir().unwrap();
        let folder = Folder::at(data.path().to_owned()).unwrap();
        let first = folder.alone().unwrap();
        assert!(folder.alone().is_err());
        drop(first);
        // A program that another test starts has every open file of this one for a moment, and the lock with it.
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while folder.alone().is_err() {
            assert!(std::time::Instant::now() < until, "the folder is not free again");
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }

    #[test]
    fn a_folder_with_other_letters_is_written_as_the_system_reads_it() {
        let entry = Entry { program: r#"/home/a&b/100%/tilee "ai""#.into(), file: None };
        assert!(entry.launch_agent().contains(r#"<string>/home/a&amp;b/100%/tilee "ai"</string>"#));
        assert!(entry.unit().contains(r#"ExecStart="/home/a&b/100%%/tilee \"ai\"""#));
    }
}

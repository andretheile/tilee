//! Where Tilee Server stays once there is a Tilee to look after. On Windows it is a file among somebody's downloads, so a
//! copy gets a folder of its own and an entry in the Start menu. A Mac has the applications for that, and on Linux the
//! package sees to it.

use std::path::{Path, PathBuf};
use std::process::Stdio;

use anyhow::{Context as _, Result};
use tilee_setup::of_windows;

use crate::computer::{Computer, System, command, local_programs, said};

/// The version of this program, as the release that built it says.
pub const VERSION: &str = match option_env!("TILEE_VERSION") {
    Some(version) => version,
    None => "0.0.0",
};

/// Makes the entry TILEE_ENTRY for the program TILEE_PROGRAM.
const MAKES_ENTRY: &str =
    "$ErrorActionPreference = 'Stop'; $entry = (New-Object -ComObject WScript.Shell).CreateShortcut($env:TILEE_ENTRY); $entry.TargetPath = $env:TILEE_PROGRAM; $entry.Save()";
/// The program may be the one that runs, whose file Windows lets nobody delete until it has ended.
const TAKES_AWAY: &str = "Wait-Process -Id $env:TILEE_ENDS -ErrorAction SilentlyContinue; Remove-Item -Recurse -Force -LiteralPath $env:TILEE_FOLDER";

/// The folder of its own, and the entry in the Start menu.
fn on_windows() -> Option<(PathBuf, PathBuf)> {
    let entries = PathBuf::from(std::env::var_os("APPDATA")?).join(r"Microsoft\Windows\Start Menu\Programs");
    Some((local_programs().join("Tilee Server"), entries.join("Tilee Server.lnk")))
}

fn powershell(script: &str) -> tokio::process::Command {
    let mut command = command(of_windows("powershell.exe"));
    command.args(["-NoProfile", "-NonInteractive", "-Command", script]);
    command
}

impl Computer {
    /// Keeps this program where the person finds it later, unless a newer one is there. Whether that is new.
    pub async fn keeps_program(&self) -> Result<bool> {
        let Some((folder, entry)) = on_windows().filter(|_| self.system == System::Windows) else { return Ok(false) };
        let (this, program) = (std::env::current_exe()?, folder.join("Tilee Server.exe"));
        if this != program && !is_newer(&said(command(&program).arg("--version")).await.unwrap_or_default(), VERSION) {
            replaces(&this, &program).await.with_context(|| program.display().to_string())?;
        }
        if entry.exists() {
            return Ok(false);
        }
        said(powershell(MAKES_ENTRY).env("TILEE_ENTRY", &entry).env("TILEE_PROGRAM", &program)).await?;
        Ok(true)
    }

    /// Takes that away again as soon as this program has ended.
    pub fn takes_program_away(&self) -> Result<()> {
        let Some((folder, entry)) = on_windows().filter(|(folder, _)| self.system == System::Windows && folder.exists()) else { return Ok(()) };
        let _ = std::fs::remove_file(entry);
        let mut last = powershell(TAKES_AWAY);
        last.env("TILEE_FOLDER", folder).env("TILEE_ENDS", std::process::id().to_string());
        last.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
        Ok(())
    }
}

/// Puts the bytes of this program there, without the mark of a download: the person has agreed to open it already.
async fn replaces(this: &Path, program: &Path) -> Result<()> {
    tokio::fs::create_dir_all(program.parent().context("a folder")?).await?;
    let new = program.with_extension("new");
    tokio::fs::write(&new, tokio::fs::read(this).await?).await?;
    Ok(tokio::fs::rename(&new, program).await?)
}

/// Whether what a program says of its version is above this one. What says nothing is not.
pub(crate) fn is_newer(said: &str, version: &str) -> bool {
    let numbers = |version: &str| -> Vec<u32> { version.trim().split(['.', '-']).map_while(|number| number.parse().ok()).collect() };
    numbers(said) > numbers(version)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_older_download_does_not_replace_a_newer_program() {
        assert!(is_newer("0.6.10\r\n", "0.6.9"));
        for there in ["0.6.9\n", "0.6.8", "", "no version"] {
            assert!(!is_newer(there, "0.6.9"), "{there:?}");
        }
    }

    #[tokio::test]
    async fn its_place_is_made_and_filled_anew() {
        let folder = tempfile::tempdir().unwrap();
        let (this, program) = (folder.path().join("download"), folder.path().join("Tilee Server/Tilee Server.exe"));
        for version in ["first", "second"] {
            std::fs::write(&this, version).unwrap();
            replaces(&this, &program).await.unwrap();
            assert_eq!(std::fs::read_to_string(&program).unwrap(), version);
        }
        assert_eq!(std::fs::read_dir(program.parent().unwrap()).unwrap().count(), 1);
    }
}

//! `tilee-installer`: opens the installer's page in the browser and ends when that is closed and nothing is at work.
// Windows opens no black window beside it.
#![cfg_attr(windows, windows_subsystem = "windows")]

use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use anyhow::{Context as _, Result};
use tilee_installer::computer::{self, Computer};
use tilee_installer::page::{Installer, router};
use tilee_installer::setup::random;

const USAGE: &str = "Usage: tilee-installer [--no-browser]

Sets up a Tilee of your own on this computer and looks after it, in the browser.

  --no-browser  prints the page's address in place of opening it

Settings (environment):
  TILEE_DOCKER        Docker's program, where it is in no usual place
  TILEE_AI            tilee-ai, in place of the release's
  TILEE_SERVER_IMAGE  another image of the ready server (docker/README.md, \"The ready server\")
  TILEE_IMAGES=here   takes the images board-hub, board-workspace and board-provisioner of this computer";

/// The page is loaded anew within seconds, or not at all. One in a sleeping tab is silent for longer.
const AFTER_LEAVING: Duration = Duration::from_secs(10);
const AFTER_SILENCE: Duration = Duration::from_secs(1800);

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let ended = match args[..] {
        [] if on_its_own() => return ExitCode::SUCCESS,
        // macOS gives an application that somebody opened an argument of its own.
        [] | [STAY] => serve(true),
        ["--no-browser"] => serve(false),
        ["--version"] => {
            println!("{}", option_env!("TILEE_VERSION").unwrap_or("0.0.0"));
            Ok(())
        }
        _ => {
            println!("{USAGE}");
            return ExitCode::from(if args == ["--help"] { 0 } else { 2 });
        }
    };
    match ended {
        Ok(()) => ExitCode::SUCCESS,
        Err(why) => {
            eprintln!("tilee-installer: {why:#}");
            ExitCode::FAILURE
        }
    }
}

const STAY: &str = "--stay";

/// On a Mac, an application that runs without a window of its own cannot be opened a second time, when somebody closed
/// the page say. So the one that was opened starts a copy of itself, which goes on, and ends. The copy is a file of its
/// own: macOS runs a downloaded application from a place that it takes away once the application has ended.
fn on_its_own() -> bool {
    let start = || -> Result<()> {
        let this = std::env::current_exe()?;
        let copy = std::env::temp_dir().join(format!("tilee-installer-{}", random()));
        // Its bytes alone, without the mark of a download: the person has agreed to open it already.
        std::fs::write(&copy, std::fs::read(&this)?)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            use std::os::unix::process::CommandExt as _;
            use std::process::Stdio;
            std::fs::set_permissions(&copy, std::fs::Permissions::from_mode(0o700))?;
            let mut command = std::process::Command::new(&copy);
            command.arg(STAY).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).process_group(0).spawn()?;
        }
        Ok(())
    };
    let is_an_application = cfg!(target_os = "macos") && std::env::current_exe().is_ok_and(|this| this.to_string_lossy().contains(".app/Contents/MacOS/"));
    is_an_application && start().is_ok()
}

#[tokio::main]
async fn serve(browser: bool) -> Result<()> {
    let home = std::env::home_dir().context("this person's folder")?;
    let named = |name: &str| std::env::var_os(name).map(PathBuf::from);
    let computer = Computer::this(home.clone(), named("TILEE_DOCKER"), named("TILEE_AI"));
    let system = computer.system;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.context("an address for the page")?;
    let installer = Installer::new(computer, home, listener.local_addr()?, random());
    if browser {
        computer::open(system, &installer.address())?;
    }
    // Also where the browser did not open, for whoever started this in a terminal.
    println!("{}", installer.address());
    let over = async {
        while !installer.talk.is_over(AFTER_LEAVING, AFTER_SILENCE) {
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    };
    let serving = axum::serve(listener, router(installer.clone()));
    tokio::select! {
        ended = async { serving.await } => ended.context("the page")?,
        () = installer.closed.notified() => tokio::time::sleep(Duration::from_millis(300)).await,
        () = over => {}
    }
    if std::env::args().any(|arg| arg == STAY) {
        let _ = std::fs::remove_file(std::env::current_exe()?);
    }
    Ok(())
}

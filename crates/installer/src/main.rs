//! `tilee-server`: opens the installer's page, in a window of its own or in the browser, and ends when that is closed and
//! nothing is at work.
// Windows opens no black window beside it.
#![cfg_attr(windows, windows_subsystem = "windows")]

use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context as _, Result};
use tilee_installer::computer::{self, Computer};
use tilee_installer::own_account::OwnAccount;
use tilee_installer::own_place::VERSION;
use tilee_installer::page::{Installer, is_here, router};
use tilee_installer::setup::random;
use tilee_installer::talk::Patience;

#[cfg(any(windows, target_os = "macos"))]
mod window;

const USAGE: &str = "Usage: tilee-server [--no-browser]

Sets up a Tilee of your own on this computer and looks after it, in a window of its own or in the browser.

  --no-browser  prints the page's address in place of opening it

Settings (environment):
  TILEE_DOCKER        Docker's program, where it is in no usual place
  TILEE_AI            tilee-ai, in place of the release's
  TILEE_SERVER_IMAGE  another image of the ready server (docs/running-a-server.md, \"The ready server\")
  TILEE_IMAGES=here   takes the images board-hub, board-workspace and board-provisioner of this computer";

/// The page is loaded anew within seconds, or somebody closed it.
const LOADED_ANEW: Duration = Duration::from_secs(4);
const PATIENCE: Patience = Patience { after_leaving: LOADED_ANEW, with_silence: Duration::from_secs(1800), with_answers: Duration::from_secs(12 * 3600) };

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args[..] {
        [] => {
            #[cfg(any(windows, target_os = "macos"))]
            if window::is_possible() {
                window::run(|window| serve(&Place::Window(window)));
            }
            serve(&Place::Browser).into()
        }
        ["--no-browser"] => serve(&Place::Nowhere).into(),
        ["--version"] => {
            println!("{VERSION}");
            ExitCode::SUCCESS
        }
        _ => {
            println!("{USAGE}");
            ExitCode::from(if args == ["--help"] { 0 } else { 2 })
        }
    }
}

/// Where the page opens.
enum Place {
    #[cfg(any(windows, target_os = "macos"))]
    Window(window::Window),
    Browser,
    /// Whoever started this opens its address.
    Nowhere,
}

impl Place {
    fn opens(&self, installer: &Arc<Installer>) -> Result<()> {
        #[cfg(any(windows, target_os = "macos"))]
        if let Self::Window(window) = self {
            window.shows(installer);
            return Ok(());
        }
        computer::open(installer.computer.system, &installer.address())
    }
}

/// Serves the page until it is over, and says how that ended.
fn serve(place: &Place) -> u8 {
    match serves(place) {
        Ok(()) => 0,
        Err(why) => {
            eprintln!("tilee-server: {why:#}");
            1
        }
    }
}

#[tokio::main]
async fn serves(place: &Place) -> Result<()> {
    let home = std::env::home_dir().context("this person's folder")?;
    let named = |name: &str| std::env::var_os(name).map(PathBuf::from);
    let computer = Computer::this(home.clone(), named("TILEE_DOCKER"), named("TILEE_AI"));
    let running = computer.running();
    // Somebody closed the page and opened this once more: they come back to where they were.
    if let Ok(address) = std::fs::read_to_string(&running)
        && is_here(&address, !matches!(place, Place::Nowhere)).await
    {
        println!("{}", address.trim());
        return Ok(());
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.context("an address for the page")?;
    let installer = Installer::new(computer, home, listener.local_addr()?, random());
    if let Err(why) = keeps(&running, &installer.address()) {
        eprintln!("tilee-server: {}: {why}", running.display());
    }
    if !matches!(place, Place::Nowhere) {
        place.opens(&installer)?;
    }
    // Also where the browser did not open, for whoever started this in a terminal.
    println!("{}", installer.address());
    let over = async {
        loop {
            if !matches!(place, Place::Nowhere) && installer.talk.calls_back(LOADED_ANEW) {
                let _ = place.opens(&installer);
            }
            if installer.talk.is_over(&PATIENCE) {
                break;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    };
    let wanted = async {
        loop {
            installer.wanted.notified().await;
            let _ = place.opens(&installer);
        }
    };
    let serving = axum::serve(OwnAccount(listener), router(installer.clone()));
    tokio::select! {
        ended = async { serving.await } => ended.context("the page")?,
        () = installer.closed.notified() => tokio::time::sleep(Duration::from_millis(300)).await,
        () = over => {}
        () = wanted => {}
    }
    if std::fs::read_to_string(&running).is_ok_and(|address| address == installer.address()) {
        let _ = std::fs::remove_file(&running);
        let _ = running.parent().map(std::fs::remove_dir);
    }
    if installer.talk.is_gone() {
        installer.computer.takes_program_away()?;
    }
    Ok(())
}

/// Writes the page's address, with which anybody could use it, into a file of this person's alone.
fn keeps(file: &Path, address: &str) -> std::io::Result<()> {
    if let Some(folder) = file.parent() {
        std::fs::create_dir_all(folder)?;
    }
    let _ = std::fs::remove_file(file);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    std::io::Write::write_all(&mut options.open(file)?, address.as_bytes())
}

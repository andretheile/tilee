//! The program: `tilee-hub` runs the hub, and `tilee-hub admin <command>` does what an operator wants of it. Whoever runs its
//! image asks it `tilee-hub healthy` and `tilee-hub data-versions` ([`tilee_hub::image`]).

use std::io::{self, BufRead as _, Read as _};
use std::process::{ExitCode, exit};
use std::sync::Arc;
use std::time::Duration;

use tilee_disk::allow_many_files;
use tilee_hub::{Hub, NotStarted, Parts, admin, image};
use tilee_kit::settings::Env;
use tilee_kit::{Clock, Console, Log, Tuning};
use tokio::signal::unix::{SignalKind, signal};
use tokio::time::timeout;

/// Whoever stops the hub waits this long at most.
const TO_STOP: Duration = Duration::from_secs(3);

struct Terminal;

impl Console for Terminal {
    fn out(&self, line: String) {
        println!("{line}");
    }

    fn say(&self, line: String) {
        eprintln!("{line}");
    }

    fn read(&self, most: u64) -> io::Result<Vec<u8>> {
        let mut read = Vec::new();
        io::stdin().take(most + 1).read_to_end(&mut read)?;
        Ok(read)
    }

    fn line(&self, most: u64) -> io::Result<Vec<u8>> {
        let mut read = Vec::new();
        io::stdin().lock().take(most).read_until(b'\n', &mut read)?;
        Ok(read)
    }
}

#[tokio::main]
async fn main() -> ExitCode {
    let env = Env::of_process();
    let words: Vec<String> = std::env::args().skip(1).collect();
    let Some((first, command)) = words.split_first() else { return run(&env).await };
    match first.as_str() {
        "admin" => admin(&env, command, Clock::new(), tilee_net::Parts::default(), Arc::new(Terminal)).await.into(),
        "healthy" if image::is_well(&env).await => ExitCode::SUCCESS,
        "healthy" => ExitCode::FAILURE,
        "data-versions" => match image::data_versions(&env) {
            Ok(versions) => {
                println!("{versions}");
                ExitCode::SUCCESS
            }
            Err(wrong) => {
                eprintln!("Configuration error: {wrong}");
                ExitCode::FAILURE
            }
        },
        other => {
            eprintln!("tilee-hub runs the hub, and `tilee-hub admin <command>` an operator's command; it does not know \"{other}\"");
            ExitCode::from(2)
        }
    }
}

async fn run(env: &Env) -> ExitCode {
    allow_many_files();
    let parts = Parts { tuning: Tuning::default(), clock: Clock::new(), log: Log::to_stdout(), net: tilee_net::Parts::default() };
    let hub = match Hub::start(env, parts).await {
        Ok(hub) => hub,
        Err(NotStarted::Settings(wrong)) => {
            eprintln!("Configuration error: {wrong}");
            return ExitCode::FAILURE;
        }
        Err(NotStarted::Port(error)) => {
            eprintln!("The hub does not start: {error}. PORT and WIDGET_PORT set its ports.");
            return ExitCode::FAILURE;
        }
    };
    match hub.about().await {
        Ok(about) => println!("{about}"),
        Err(refusal) => eprintln!("{refusal}"),
    }
    stopped().await;
    if timeout(TO_STOP, hub.stop()).await.is_err() {
        // Something still holds on to a thread, which the end of `main` would wait for.
        exit(0);
    }
    ExitCode::SUCCESS
}

/// Waits until somebody wants the program to end.
async fn stopped() {
    let (Ok(mut asked), Ok(mut interrupted)) = (signal(SignalKind::terminate()), signal(SignalKind::interrupt())) else {
        return std::future::pending().await;
    };
    tokio::select! {
        _ = asked.recv() => {}
        _ = interrupted.recv() => {}
    }
}

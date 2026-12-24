//! `board-provisioner run` is the provisioner itself. Every other command is the administrator's or a script's, and
//! speaks with the one that runs.

use std::process::ExitCode;

use tilee_clock::Clock;
use tilee_log::Log;
use tilee_provisioner::{Settings, run_command, start};
use tilee_rules::provisioning::redact;
use tokio::signal::unix::{SignalKind, signal};

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let words: Vec<String> = std::env::args().skip(1).collect();
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    let settings = match Settings::from_env() {
        Ok(settings) => settings,
        Err(error) => {
            eprintln!("board-provisioner: the settings are not right: {error:#}");
            return ExitCode::FAILURE;
        }
    };
    if words == ["run"] {
        return run(settings).await;
    }
    let ended = run_command(&words, &settings, &mut std::io::stdin()).await;
    if !ended.out.is_empty() {
        println!("{}", ended.out);
    }
    if !ended.err.is_empty() {
        eprintln!("{}", ended.err);
    }
    ended.code.into()
}

async fn run(settings: Settings) -> ExitCode {
    // Whatever a line says, no token is in it.
    let log = Log::new(Box::new(|line| println!("{}", redact(&line))));
    let refused = |reason: &dyn std::fmt::Display| {
        log.error("provisioner.refused", &[("reason", reason)]);
        ExitCode::FAILURE
    };
    if rustix::process::geteuid().is_root() {
        return refused(&"it does not run as root");
    }
    let signals = (signal(SignalKind::terminate()), signal(SignalKind::interrupt()));
    let (Ok(mut term), Ok(mut int)) = signals else { return refused(&"it cannot hear when it is to stop") };
    let mut running = match start(settings, Clock::new(), log.clone()) {
        Ok(running) => running,
        Err(error) => return refused(&format!("{error:#}")),
    };
    let signal = tokio::select! {
        _ = term.recv() => "SIGTERM",
        _ = int.recv() => "SIGINT",
        () = running.failed() => {
            // Docker starts it again, and it goes on with what it has written down.
            log.error("provisioner.failed", &[("message", &"a part of it has failed, so it ends")]);
            return ExitCode::FAILURE;
        }
    };
    log.info("provisioner.stopping", &[("signal", &signal)]);
    running.stop().await;
    ExitCode::SUCCESS
}

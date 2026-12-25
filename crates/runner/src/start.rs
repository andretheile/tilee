//! How the runner starts, and how it ends.

use std::os::unix::net::UnixListener;
use std::process::ExitCode;

use tilee_log::Log;
use tilee_workspace::start::FileSpace;
use tokio::signal::unix::{SignalKind, signal};

use crate::settings::{Env, Settings, TOGETHER};
use crate::users::Users;
use crate::workspace;

const REFUSED_ALONE: &str = "the runner starts only inside the workspace image, whose start program keeps the agents, the scripts and the runner apart as users of their own; \
     run on its own, everything it starts would run as you, with your files, keys and logins in reach. Start the workspace with compose.workspace.yaml instead \
     (docker/README.md, \"A workspace on your own computer\")";
const REFUSED_ROOT: &str = "refusing to run as root; run the runner as its own user (uid 1001, \"runner\")";

/// The program, until it is told to stop (0), or cannot go on (1). The container starts it again then.
pub fn run() -> ExitCode {
    let log = Log::to_stdout();
    let refused = |reason: &str| {
        log.warn("runner.refused", &[("reason", &reason)]);
        ExitCode::FAILURE
    };
    if rustix::process::getuid().is_root() {
        return refused(REFUSED_ROOT);
    }
    let env = Env::of(std::env::vars_os());
    // On a developer's machine nothing was handed over.
    let handed = tilee_workspace::start::handed().ok();
    let users = match &handed {
        Some(_) => Users::apart(),
        None if env.get(TOGETHER) == Some("1") => Users::together(),
        None => return refused(REFUSED_ALONE),
    };
    let settings = match Settings::read(&env, handed.as_ref().map(|handed| handed.token.as_path())) {
        Ok(settings) => settings,
        Err(wrong) => {
            log.warn("runner.config", &[("error", &wrong)]);
            return ExitCode::FAILURE;
        }
    };
    let (front, files) = handed.map_or((None, FileSpace::Missing), |handed| (Some(handed.front), handed.files));
    let ended = tokio::runtime::Runtime::new().map(|runtime| runtime.block_on(until_an_end(&settings, users, front, files, &log)));
    ended.unwrap_or_else(|error| {
        log.warn("runner.start-failed", &[("error", &error)]);
        ExitCode::FAILURE
    })
}

async fn until_an_end(settings: &Settings, users: Users, front: Option<UnixListener>, files: FileSpace, log: &Log) -> ExitCode {
    let stop = async {
        let signal = told_to_stop().await;
        log.info("runner.stopped", &[("signal", &signal)]);
    };
    tokio::select! {
        ended = workspace::run(settings, users.clone(), front, files, log, stop) => match ended {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                log.warn("runner.start-failed", &[("error", &error)]);
                ExitCode::FAILURE
            }
        },
        // Nothing in the container can start the service again.
        service = users.gone() => {
            log.warn("exec.service-gone", &[("service", &service), ("effect", &"the runner stops, and the container restarts")]);
            ExitCode::FAILURE
        }
    }
}

async fn told_to_stop() -> &'static str {
    let wait = async |kind: SignalKind, name| {
        match signal(kind) {
            Ok(mut told) => told.recv().await,
            Err(_) => std::future::pending().await,
        };
        name
    };
    tokio::select! {
        name = wait(SignalKind::terminate(), "SIGTERM") => name,
        name = wait(SignalKind::interrupt(), "SIGINT") => name,
    }
}

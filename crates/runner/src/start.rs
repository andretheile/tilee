//! How the runner starts, and how it ends.

use std::error::Error;
use std::process::ExitCode;

use tilee_log::Log;
use tilee_net::{Net, Parts};
use tilee_workspace::start::{FileSpace, Handed, Role};
use tokio::net::UnixStream;
use tokio::signal::unix::{SignalKind, signal};

use crate::connector;
use crate::database::Database;
use crate::hub::Hub;
use crate::settings::{Env, Settings, TOGETHER};
use crate::users::Users;
use crate::workspace::{self, Place};

const REFUSED_ALONE: &str = "the runner starts only inside the workspace image, whose start program keeps the agents, the scripts and the runner apart as users of their own; \
     run on its own, everything it starts would run as you, with your files, keys and logins in reach. Start the workspace with compose.workspace.yaml instead \
     (docs/running-a-server.md, \"A workspace on your own computer\")";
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
    if handed.is_none() && env.get(TOGETHER) != Some("1") {
        return refused(REFUSED_ALONE);
    }
    let settings = match Settings::read(&env, handed.as_ref().map(|handed| handed.token.as_path())) {
        Ok(settings) => settings,
        Err(wrong) => {
            log.warn("runner.config", &[("error", &wrong)]);
            return ExitCode::FAILURE;
        }
    };
    let ended = tokio::runtime::Runtime::new().map_err(Into::into).and_then(|runtime| runtime.block_on(until_an_end(&settings, handed, &log)));
    ended.unwrap_or_else(|error| {
        log.warn("runner.start-failed", &[("error", &error)]);
        ExitCode::FAILURE
    })
}

async fn until_an_end(settings: &Settings, handed: Option<Handed>, log: &Log) -> Result<ExitCode, Box<dyn Error>> {
    const RESTARTS: &str = "the runner stops, and the container restarts";
    let hub = Hub::new(Net::new(Parts::default())?, settings.hub.clone(), &settings.token)?;
    let (is_apart, mut place) = (handed.is_some(), Place { front: None, files: FileSpace::Missing });
    let (mut role, mut supervisor) = (Role::Workspace, None);
    if let Some(Handed { front, files, database, role: started_as, .. }) = handed {
        (role, place) = (started_as, Place { front: Some(front), files });
        supervisor = database.map(|stream| stream.set_nonblocking(true).and_then(|()| UnixStream::from_std(stream))).transpose()?;
    }
    let database = Database::open(supervisor, hub.clone(), log.clone());
    let users = if is_apart { Users::apart(database.clone()) } else { Users::together() };
    let stop = async {
        let signal = told_to_stop().await;
        log.info("runner.stopped", &[("signal", &signal)]);
    };
    let runs = async {
        match (role, place.front) {
            (Role::Connector, Some(front)) => connector::run(settings, hub, users.clone(), front, log, stop).await,
            (_, front) => workspace::run(settings, hub, users.clone(), database.clone(), Place { front, ..place }, log, stop).await.map(|()| ExitCode::SUCCESS),
        }
    };
    let ended = tokio::select! {
        ended = runs => ended,
        // Nothing in the container can start the service again, nor the database.
        service = users.gone() => {
            log.warn("exec.service-gone", &[("service", &service), ("effect", &RESTARTS)]);
            Ok(ExitCode::FAILURE)
        }
        reason = database.ended() => {
            log.error("db.server-ended", &[("reason", &reason), ("effect", &RESTARTS)]);
            Ok(ExitCode::FAILURE)
        }
    };
    database.stop().await;
    ended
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

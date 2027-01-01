//! `tilee-runner`: a workspace's side of the hub.
//!
//! It runs in the workspace's container as a user of its own, holds the workspace's token and secrets, and alone speaks
//! with the hub. What works with files that an agent or a tile may have written runs as other users ([`users`]).

#[cfg(target_os = "linux")]
mod agents;
#[cfg(target_os = "linux")]
mod allowance;
#[cfg(target_os = "linux")]
mod board;
#[cfg(target_os = "linux")]
mod callers;
#[cfg(target_os = "linux")]
mod check;
#[cfg(target_os = "linux")]
mod connector;
#[cfg(target_os = "linux")]
mod database;
#[cfg(target_os = "linux")]
mod guided;
#[cfg(target_os = "linux")]
mod hub;
#[cfg(target_os = "linux")]
mod kept;
#[cfg(target_os = "linux")]
mod mail;
#[cfg(target_os = "linux")]
mod notes;
#[cfg(target_os = "linux")]
mod own_file;
#[cfg(target_os = "linux")]
mod person;
#[cfg(target_os = "linux")]
mod projects;
#[cfg(target_os = "linux")]
mod proxy;
#[cfg(target_os = "linux")]
mod repo;
#[cfg(target_os = "linux")]
mod reports;
#[cfg(target_os = "linux")]
mod runs;
#[cfg(target_os = "linux")]
mod said;
#[cfg(target_os = "linux")]
mod scripts;
#[cfg(target_os = "linux")]
mod sealed;
#[cfg(target_os = "linux")]
mod secrets;
#[cfg(target_os = "linux")]
mod see;
#[cfg(target_os = "linux")]
mod settings;
#[cfg(target_os = "linux")]
mod sleep;
#[cfg(target_os = "linux")]
mod socket;
#[cfg(target_os = "linux")]
mod start;
#[cfg(target_os = "linux")]
mod tidy;
#[cfg(target_os = "linux")]
mod triggers;
#[cfg(target_os = "linux")]
mod uploads;
#[cfg(target_os = "linux")]
mod users;
#[cfg(target_os = "linux")]
mod workspace;

#[cfg(target_os = "linux")]
fn main() -> std::process::ExitCode {
    start::run()
}

#[cfg(not(target_os = "linux"))]
fn main() -> std::process::ExitCode {
    eprintln!("tilee-runner runs only on Linux, in the workspace's image");
    std::process::ExitCode::FAILURE
}

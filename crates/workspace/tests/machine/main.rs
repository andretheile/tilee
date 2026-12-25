//! The services, the shells and the start program in a container of their own, with the image's real users.
//!
//! They need root, and a kernel that gives it namespaces, overlays and a packet filter; no Docker.
//! `cargo test -p tilee-workspace -- --ignored`, as root.

#![cfg(target_os = "linux")]

mod assistant_tables;
mod container;
mod database;
mod fenced;
mod look;
mod network;
mod open;
mod prepare;
mod projects;
mod queries;
mod services;
mod shell;
mod start;
mod terminal;

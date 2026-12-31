//! What a workspace's container is made of.
//!
//! One program, `tilee-workspace`, called by many names. Each is started by its full path as one user of
//! the image and does one thing, so that a user who is steered by somebody else reaches only what that
//! thing is. Whatever another user may change at the same moment is reached through descriptors alone
//! ([`folder`]), and never through a link.

#![cfg(target_os = "linux")]

mod agents;
pub mod database;
pub mod exec;
pub mod fenced;
pub mod find;
mod folder;
mod follow;
mod home;
pub mod ids;
pub mod kept;
pub mod login;
pub mod mail;
pub mod memory;
pub mod open;
mod opencode;
mod prepare;
pub mod processes;
pub mod program;
pub mod projects;
pub mod refusal;
pub mod repo;
pub mod request;
mod share;
pub mod size;
mod stand_ins;
pub mod start;
mod step;
mod terminal;
pub mod tidy;
mod upload;
mod volumes;
mod wire;

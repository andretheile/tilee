//! What a workspace's container is made of.
//!
//! One program, `tilee-workspace`, called by many names. Each is started by its full path as one user of
//! the image and does one thing, so that a user who is steered by somebody else reaches only what that
//! thing is. Whatever another user may change at the same moment is reached through descriptors alone
//! ([`folder`]), and never through a link.

#![cfg(target_os = "linux")]

pub mod agents;
mod exec;
pub mod folder;
pub mod home;
mod ids;
pub mod login;
pub mod memory;
mod processes;
pub mod program;
pub mod refusal;
pub mod repo;
pub mod share;
pub mod stand_ins;
pub mod start;
mod step;
pub mod upload;
mod wire;

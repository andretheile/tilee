//! The link between the hub and the other machines that workspaces run on.
//!
//! On one machine the provisioner reaches the hub through a Unix socket and the workspaces reach it at
//! `hub:4400`. On another machine this program stands in for the hub: it offers both there, and carries
//! every connection, encrypted, to its other end beside the hub. So the hub, the provisioner and the
//! workspaces are the same programs on one machine and on twenty, and a server with one machine runs
//! nothing of this.
//!
//! ```text
//!   other machine                                      hub's machine
//!   provisioner ── hub.sock ─┐                      ┌─ hub.sock ── hub
//!                            ├─ machine ══ TLS ══ gate
//!   workspaces ─ hub:4400 ───┘                      └─ hub:4400 ── hub
//! ```

pub mod code;
pub mod gate;
pub mod keys;
pub mod machine;
mod pipe;
pub mod state;
pub mod tls;

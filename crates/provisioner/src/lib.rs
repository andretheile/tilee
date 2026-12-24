//! The provisioner makes, removes, stops and starts the workspaces of one machine. The hub asks for that in jobs, and
//! this program, which alone has Docker's socket, decides with the administrator's settings whether it is done.
//!
//! It is built for a hub that is not its owner's any more: whatever comes from there is a wish. All that a job says is
//! what is to be done and for which handle; everything else is set here. What a day may bring is limited, what was
//! made by hand is never touched, and what a person made is deleted only days after the job that asked for it.
//!
//! - `desk`: decides about jobs, and what is to be written down before something is done.
//! - `state`: what is written down.
//! - `hub`: the connection, over which jobs come and reports go.
//! - `machine`: Docker and the two scripts.
//! - `work`, `removal`: what the jobs do.
//! - `commands`, `administrator`: how the administrator asks, and what is answered.
//! - `provisioner`: brings them together.

mod administrator;
mod commands;
mod desk;
mod hub;
mod machine;
mod provisioner;
mod removal;
mod settings;
mod state;
mod work;

pub use commands::{Ended, run_command};
pub use provisioner::{Running, start};
pub use settings::Settings;

#[cfg(test)]
mod tests;

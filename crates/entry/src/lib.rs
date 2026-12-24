//! How people get into Tilee. Whatever way somebody comes, it ends in one place, which begins their session
//! (`Server::begin_session`).

mod mail;
pub mod passkeys;
mod server;

pub use mail::{Mail, Notice, Report};
pub use server::{Server, Session};

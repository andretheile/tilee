//! What the hub's parts keep as files in its data folder.
//!
//! - `files.rs`: files and folders that are never reached through a link.
//! - `limit.rs`: how many of them a program may have open.
//! - `place.rs`: a folder that is always the old one or the new one, never half of each.

mod files;
mod limit;
mod place;

pub use files::*;
pub use limit::allow_many_files;
pub use place::{NewFolder, Place, Replaced};

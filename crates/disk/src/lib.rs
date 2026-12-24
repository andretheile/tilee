//! What the hub's parts keep as files in its data folder.
//!
//! - `files.rs`: files and folders that are never reached through a link.
//! - `place.rs`: a folder that is always the old one or the new one, never half of each.

mod files;
mod place;

pub use files::*;
pub use place::{NewFolder, Place, Replaced};

//! How browsers reach the hub, and everything that is sent to them as files.
//!
//! - [`Ports`]: the hub's two ports, one for the page and one for the tiles, each with the names it answers under. Who
//!   somebody is counted as behind a proxy is found out here, and connections that go nowhere end here.
//! - [`Serving::also`]: further doors, for programs beside the hub.
//! - [`Build`]: the files of the page, as they are built.
//! - [`Compressed`]: the documents of the tiles on their way, compressed once for everybody who gets the same.
//! - [`send`] and [`ForAnybody`]: a file from the disk; [`unless_held`]: something in memory that browsers keep.
//! - [`apart`] and [`refused`]: what a browser may do with the files of strangers, and with what they get instead.
//!
//! Who may have what is decided before, by the area whose route it is.

mod address;
mod apart;
mod build;
mod compressed;
mod connection;
mod file;
mod negotiate;
mod ports;

pub use apart::{apart, refused};
pub use build::{Build, Document};
pub use compressed::{Compressed, Version};
pub use file::{ForAnybody, Loads, send, unless_held};
pub use ports::{Door, Ports, Serving};

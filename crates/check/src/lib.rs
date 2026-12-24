//! What a person learns about a tile before others get it: what is wrong with its files, and what would be better.
//!
//! - [`Copy`]: a tile that its owner offers to others, or has offered.
//! - [`published_tile`] and [`published_site`]: what somebody's program publishes from outside.
//! - [`gallery`]: what other people's galleries have, and what somebody proposes to one.
//!
//! Every text here is hostile: somebody's agent wrote it, and everybody on the server would get it. So nothing
//! here fails on a text, and each check takes time that grows with the length of what it reads and with nothing
//! else. A check is the first line of defence and never the only one: a tile runs in its frame under its
//! policy, whatever its text says.

/// An expression that is made once, when it is first used.
macro_rules! regex {
    ($name:ident, $pattern:expr) => {
        static $name: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new($pattern).expect("the expression is one"));
    };
}

mod copy;
mod cover;
pub mod gallery;
mod html;
mod page;
mod private;
mod problem;
mod project;
mod published;
mod reading;

pub use copy::{Copy, Left};
pub use problem::{Problem, Reason};
pub use project::{Project, ShownProject};
pub use published::{Refused, Site, Tile, Why, published_site, published_tile};

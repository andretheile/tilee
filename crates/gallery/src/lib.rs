//! What tiles are made from and handed on by. The gallery has starters, which anybody takes a tile from, and
//! ideas in words for the assistant. A tile is shown by a document that the hub makes from its page, and its
//! page may name scripts at two code hosts, which the hub serves itself.

/// An expression that is made once, when it is first used.
macro_rules! regex {
    ($name:ident, $pattern:expr) => {
        static $name: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new($pattern).expect("the expression is one"));
    };
}

mod document;
mod libraries;
mod starters;

pub use document::{Answer, Documents, Tile, page_problems};
pub use libraries::ScriptsFrom;
pub use starters::{Idea, IdeaWords, Starter, Starters};

/// A file of a tile that is handed on, as text. A `refresh`, `connect` or `job` script among them may be run.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct File {
    pub path: String,
    pub content: String,
}

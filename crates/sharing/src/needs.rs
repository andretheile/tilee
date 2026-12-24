//! What sharing needs of areas that are built at the same time. Each function goes from here once the crate that has the
//! answer is there.

use std::pin::Pin;

use tilee_kit::{Answer, Everyone};

/// An answer that comes later.
pub type Later<T> = Pin<Box<dyn Future<Output = Answer<T>> + Send>>;

/// The answers of other areas.
pub trait Needs: Send + Sync {
    /// Whether the record of where a tile's page came from may still be on its way.
    fn is_arriving(&self, everyone: &Everyone<'_>, owner: &str, name: &str) -> Answer<bool>;

    /// The tiles of an account that another system writes, by a push address.
    fn pushed(&self, everyone: &Everyone<'_>, owner: &str) -> Answer<Vec<String>>;

    /// Has a question go to a person's phone, where they have one: [`crate::Sharing::in_telegram`] says what it says then.
    fn asks_on_phone(&self, person: &str, question: &str);

    /// Tells a person something about a tile, on their phone.
    fn tells(&self, person: &str, line: Line);

    /// The title of a person's routine.
    fn routine(&self, person: &str, routine: &str) -> Later<Option<String>>;
}

/// Something that a person is told about a tile.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Line {
    /// The tile as their board names it.
    pub tile: String,
    pub title: String,
    /// The name of its owner, for somebody else's.
    pub owner: Option<String>,
    pub text: String,
}

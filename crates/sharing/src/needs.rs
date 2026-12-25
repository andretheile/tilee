//! What sharing needs of areas that are built at the same time. Each function goes from here once the crate that has the
//! answer is there.

use std::pin::Pin;

use tilee_kit::live::Stream;
use tilee_kit::{Answer, Everyone};

/// An answer that comes later.
pub type Later<T> = Pin<Box<dyn Future<Output = Answer<T>> + Send>>;

/// The answers of other areas.
pub trait Needs: Send + Sync {
    /// Whether the record of where a tile's page came from may still be on its way.
    fn is_arriving(&self, everyone: &Everyone<'_>, owner: &str, name: &str) -> Answer<bool>;

    /// The tiles of an account that another system writes, by a push address.
    fn pushed(&self, everyone: &Everyone<'_>, owner: &str) -> Answer<Vec<String>>;

    /// Has a live connection of the page say what every one of them says first.
    fn greets(&self, stream: Stream) -> Stream;

    /// The title of a person's routine.
    fn routine(&self, person: &str, routine: &str) -> Later<Option<String>>;
}

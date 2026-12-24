//! What this area needs of others that are being written at the same time. Each of these goes when the function it stands
//! for is there.

use std::any::Any;
use std::pin::Pin;
use std::sync::Arc;

use tilee_kit::Answer;

use crate::tile::{Tile, Tiles};

pub type Later<'a, T> = Pin<Box<dyn Future<Output = Answer<T>> + Send + 'a>>;

/// Which of the two views of a board.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum View {
    /// As it is being worked on.
    Draft,
    /// As it was committed last: what others see, and what runs.
    Published,
}

pub trait Others: Send + Sync + 'static {
    /// `boards`: the tiles of a board.
    fn tiles<'a>(&'a self, account: &'a str, view: View) -> Later<'a, Arc<Tiles>>;

    /// `rules`: a `widget.json` as a board reads it, or `None` when it is none.
    fn tile(&self, widget_json: &[u8]) -> Option<Tile>;

    /// `boards`: a place for something large that the workspace sends, taken until what is given is dropped.
    fn arriving(&self, account: &str, bytes: usize) -> Answer<Box<dyn Any + Send>>;

    /// `boards`: whether the account may keep this many bytes of files for its connectors, in the place of those it has.
    fn has_room<'a>(&'a self, account: &'a str, bytes: u64) -> Later<'a, ()>;
}

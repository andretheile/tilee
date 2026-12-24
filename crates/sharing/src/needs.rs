//! What sharing needs of areas that are built at the same time. Each function goes from here once the crate that has the
//! answer is there.

use std::collections::{BTreeMap, BTreeSet};
use std::pin::Pin;

use serde::Serialize;
use tilee_boards::TileId;
use tilee_kit::live::Stream;
use tilee_kit::{Answer, Everyone, Time};
use tilee_rules::names::TileName;

/// An answer that comes later.
pub type Later<T> = Pin<Box<dyn Future<Output = Answer<T>> + Send>>;

/// The answers of other areas.
pub trait Needs: Send + Sync {
    /// Whether the record of where a tile's page came from may still be on its way.
    fn is_arriving(&self, everyone: &Everyone<'_>, owner: &str, name: &str) -> Answer<bool>;

    /// The tiles of an account that another system writes, by a push address.
    fn pushed(&self, everyone: &Everyone<'_>, owner: &str) -> Answer<Vec<String>>;

    /// Adds to what others are shown of these tiles what is not in their files: a revision in which the pictures count that
    /// were given to a tile, and where its site is. The answer has the same tiles in the same order.
    fn complete(&self, looks: Vec<Look>) -> Later<Vec<Look>>;

    /// The picture that an account put behind its board.
    fn picture(&self, account: &str) -> Later<Option<Picture>>;

    /// Has a live connection of the page say what every one of them says first.
    fn greets(&self, stream: Stream) -> Stream;

    /// Has a question go to a person's phone, where they have one: [`crate::Sharing::in_telegram`] says what it says then.
    fn asks_on_phone(&self, person: &str, question: &str);

    /// Tells a person something about a tile, on their phone.
    fn tells(&self, person: &str, line: Line);

    /// The runs of an account that wrote its notes, by the marks that the notes have: the first eight characters of a run's
    /// id. One that is gone, or that two runs could be, is left out.
    fn writers(&self, account: &str, marks: BTreeSet<String>) -> Later<BTreeMap<String, Writer>>;

    /// Whether this run answers its person in the chat of the board itself: not in that of a tile, nor to an app.
    fn is_for_the_board(&self, account: &str, run: &str) -> Later<bool>;

    /// The title of a person's routine.
    fn routine(&self, person: &str, routine: &str) -> Later<Option<String>>;
}

/// What others are shown of a tile.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Look {
    pub tile: TileId,
    /// Another one whenever the tile shows something else.
    pub revision: String,
    /// For a tile that shows a site.
    pub site: Option<Site>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Site {
    pub name: TileName,
    /// Where everybody finds it, once it is published.
    #[serde(rename = "public")]
    pub address: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Picture {
    /// Another one for each picture.
    pub version: String,
    /// Where a page finds it.
    pub address: String,
}

/// The run that wrote a note.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Writer {
    pub conversation: String,
    /// Its answer, while the chat still shows that.
    pub message: Option<String>,
    pub at: Time,
    /// The title of the routine that it did.
    pub routine: Option<String>,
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

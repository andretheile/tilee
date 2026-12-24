//! A board that is shown, to which every area adds what it knows of it.

use std::collections::BTreeMap;
use std::sync::Arc;

use futures_util::future::BoxFuture;
use serde::Serialize;
use serde_json::{Map, Value};
use tilee_kit::live::Stream;
use tilee_kit::{Answer, Caller};
use tilee_rules::problems::{Problem, Problems};

use crate::board::Board;
use crate::{Boards, View};

/// What an area adds to a board that is shown, and to the live connection of its pages: a routine's next run, who else
/// may see a tile, what is wrong with a connector.
///
/// The parts are asked one after another, in the order in which they were added ([`crate::Boards::adds`]), and each sees
/// what those before it gave. An area that has something to say before another one and something after it has two parts.
pub trait Part: Send + Sync + 'static {
    /// Adds to what is answered for a board.
    fn adds<'a>(&'a self, shown: &'a mut Shown) -> BoxFuture<'a, Answer<()>> {
        _ = shown;
        Box::pin(async { Ok(()) })
    }

    /// Adds to the live connection of a page that was opened, such as what it hears besides, or what it is told at once
    /// ([`Stream::line`]).
    fn opens(&self, caller: &Caller, stream: Stream) -> Stream {
        _ = caller;
        stream
    }
}

/// A board while it is made ready to be shown.
pub struct Shown {
    pub caller: Caller,
    pub view: View,
    pub to: To,
    pub board: Arc<Board>,
    /// The tiles that Today names, own ones and others' (`@owner/name`). They are on the board too.
    pub now: Vec<String>,
    /// What is said of each tile: the account's own by their names, and those of others as `@owner/name`.
    pub tiles: BTreeMap<String, Fields>,
    /// What is said of the board as a whole.
    pub answer: Fields,
    /// What is wrong besides what is wrong in its files.
    pub problems: Problems,
}

/// Who a board is shown to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum To {
    /// A page. It says when somebody comes to it anew.
    Page { visit: bool },
    /// Whoever builds the board and wants to know what is wrong with it: of all that is added, the problems count.
    Builder,
}

/// Fields of an answer in JSON.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Fields(Map<String, Value>);

impl Fields {
    /// `what` is something that can always be written as JSON.
    pub fn set(&mut self, name: &str, what: impl Serialize) {
        self.0.insert(name.to_owned(), serde_json::to_value(what).unwrap_or_default());
    }

    #[must_use]
    pub fn get(&self, name: &str) -> Option<&Value> {
        self.0.get(name)
    }
}

impl Boards {
    /// A board with what every part knows of it.
    pub(crate) async fn show(&self, caller: Caller, view: View, to: To) -> Answer<Shown> {
        let board = self.board(&caller.account, view).await?;
        let mut shown = Shown { caller, view, to, board, now: Vec::new(), tiles: BTreeMap::new(), answer: Fields::default(), problems: Problems::default() };
        for part in self.parts() {
            part.adds(&mut shown).await?;
        }
        Ok(shown)
    }
}

impl Shown {
    /// All that is wrong with the board.
    pub(crate) fn wrong(self) -> Vec<Problem> {
        self.board.problems.iter().cloned().chain(self.problems.list()).collect()
    }
}

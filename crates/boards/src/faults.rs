//! What went wrong in the tiles while they were shown, for whoever builds them. It is kept in memory for ten minutes, and
//! no longer than the page it happened in: a tile that was just mended has none.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::Time;
use tilee_rules::names::TileName;

use crate::View;
use crate::board::Board;

const KEPT: Duration = Duration::from_secs(10 * 60);
const OF_A_TILE: usize = 20;
const OF_A_BOARD: usize = 200;

#[derive(Default)]
pub(crate) struct Faults(Mutex<HashMap<Key, Vec<Fault>>>);

type Key = (Arc<str>, View);

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[schemars(rename = "RuntimeError")]
pub(crate) struct Fault {
    #[serde(rename = "widget")]
    tile: TileName,
    message: String,
    stack: String,
    at: Time,
    /// The source that publishes the tile. What its page said is the source's, and not told.
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<TileName>,
    /// Of the page it happened in, if the tile has one.
    #[serde(skip)]
    revision: Option<String>,
}

const NOT_TOLD: &str = "its page reported an error while it ran; the widget is published by its source, whose text is not shown";

impl Faults {
    pub fn add(&self, account: &Arc<str>, view: View, board: &Board, fault: (TileName, String, String), now: Time) {
        let (tile, message, stack) = fault;
        let revision = board.tiles.get(&tile).map(|tile| tile.revision.clone());
        let mut all = self.all();
        let faults = recent(&mut all, &(Arc::clone(account), view), now);
        // A tile in which the same goes wrong again and again has it once.
        faults.retain(|fault| fault.tile != tile || fault.message != message || fault.stack != stack);
        faults.push(Fault { tile: tile.clone(), message, stack, at: now, source: None, revision });
        let mut too_many = faults.iter().filter(|fault| fault.tile == tile).count().saturating_sub(OF_A_TILE);
        faults.retain(|fault| {
            let goes = fault.tile == tile && too_many > 0;
            too_many -= usize::from(goes);
            !goes
        });
        faults.drain(..faults.len().saturating_sub(OF_A_BOARD));
    }

    /// Drops those of a tile whose message begins so.
    pub fn drop(&self, account: &Arc<str>, view: View, tile: &str, beginning: &str) {
        if let Some(faults) = self.all().get_mut(&(Arc::clone(account), view)) {
            faults.retain(|fault| &*fault.tile != tile || !fault.message.starts_with(beginning));
        }
    }

    /// Those that hold for the board as it is, the oldest first.
    pub fn of(&self, account: &Arc<str>, view: View, board: &Board, now: Time) -> Vec<Fault> {
        let mut all = self.all();
        let faults = recent(&mut all, &(Arc::clone(account), view), now);
        faults.retain(|fault| {
            let (then, now) = (fault.revision.as_ref(), board.tiles.get(&fault.tile).map(|tile| &tile.revision));
            then.is_none() || now.is_none() || then == now
        });
        let told = |fault: &Fault| match board.tiles.get(&fault.tile).and_then(|tile| tile.manifest.published.as_ref()) {
            Some(from) => Fault { message: NOT_TOLD.to_owned(), stack: String::new(), source: Some(from.source.clone()), ..fault.clone() },
            None => fault.clone(),
        };
        faults.iter().map(told).collect()
    }

    pub fn forget(&self, account: &Arc<str>) {
        self.all().retain(|(of, _), _| of != account);
    }

    fn all(&self) -> MutexGuard<'_, HashMap<Key, Vec<Fault>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn recent<'a>(all: &'a mut HashMap<Key, Vec<Fault>>, key: &Key, now: Time) -> &'a mut Vec<Fault> {
    // Every board is looked through, so that one nobody asks for leaves nothing behind.
    all.retain(|_, faults| {
        faults.retain(|fault| fault.at + KEPT >= now);
        !faults.is_empty()
    });
    all.entry(key.clone()).or_default()
}

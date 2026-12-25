//! Whose turn it is to keep a file, and how often each tile may.
//!
//! One file is copied at a time. The tiles take turns in the order in which they began to wait, so that none that asks
//! all the time keeps the others from it, and each has limits of its own: what one does costs no other anything.

use std::collections::{BTreeMap, VecDeque};
use std::time::Duration;

use tilee_rules::names::TileName;
use tokio::time::Instant;

/// So many files are kept for a tile in an hour, or read at least.
const KEEPS: Limit = Limit { most: 600, within: Duration::from_secs(60 * 60) };
/// So many of its asks may fail at once in a minute.
const FAILURES: Limit = Limit { most: 60, within: Duration::from_secs(60) };
/// A tile waits for as long as it goes on to ask, which `bin/board` does every second.
const WAITS: Duration = Duration::from_secs(10);
const AGAIN: Duration = Duration::from_secs(1);

#[derive(Clone, Copy)]
pub struct Limit {
    pub most: usize,
    pub within: Duration,
}

/// The moments that count towards a limit.
#[derive(Default)]
pub struct Times(VecDeque<Instant>);

impl Times {
    /// How long until there may be one more, if there may be none now.
    pub fn wait(&mut self, limit: Limit, now: Instant) -> Option<Duration> {
        while self.0.front().is_some_and(|&first| now.duration_since(first) >= limit.within) {
            self.0.pop_front();
        }
        let first = self.0.front().filter(|_| self.0.len() >= limit.most)?;
        Some(limit.within.saturating_sub(now.duration_since(*first)))
    }

    pub fn add(&mut self, now: Instant) {
        self.0.push_back(now);
    }
}

#[derive(Default)]
pub struct Turns {
    /// A file is being copied.
    is_taken: bool,
    waiting: BTreeMap<TileName, Waiting>,
    tiles: BTreeMap<TileName, Tile>,
}

struct Waiting {
    since: Instant,
    asked: Instant,
}

#[derive(Default)]
struct Tile {
    keeps: Times,
    failures: Times,
}

/// Why it is not a tile's turn, and in how long it may ask again.
#[derive(Debug, PartialEq, Eq)]
pub enum NotNow {
    TooManyKept {
        most: usize,
        again: Duration,
    },
    TooManyFailed {
        most: usize,
        again: Duration,
    },
    /// So many files are copied before.
    Wait {
        ahead: usize,
        is_copying: bool,
        again: Duration,
    },
}

impl Turns {
    /// Takes the turn of a tile, if it is its turn. It has to be given back.
    pub fn take(&mut self, tile: &TileName, now: Instant) -> Result<(), NotNow> {
        let own = self.tiles.entry(tile.clone()).or_default();
        let too_often = (own.keeps.wait(KEEPS, now).map(|again| NotNow::TooManyKept { most: KEEPS.most, again }))
            .or_else(|| own.failures.wait(FAILURES, now).map(|again| NotNow::TooManyFailed { most: FAILURES.most, again }));
        if let Some(too_often) = too_often {
            self.waiting.remove(tile);
            return Err(too_often);
        }
        self.waiting.retain(|_, waiting| now.duration_since(waiting.asked) <= WAITS);
        let since = self.waiting.get(tile).map_or(now, |waiting| waiting.since);
        let before = self.waiting.iter().filter(|(other, waiting)| *other != tile && waiting.since < since).count();
        let ahead = before + usize::from(self.is_taken);
        if ahead > 0 {
            self.waiting.insert(tile.clone(), Waiting { since, asked: now });
            return Err(NotNow::Wait { ahead, is_copying: self.is_taken, again: AGAIN });
        }
        self.waiting.remove(tile);
        self.is_taken = true;
        Ok(())
    }

    /// The copy is over. `has_read` is whether anything was read for it.
    pub fn give_back(&mut self, tile: &TileName, has_read: bool, now: Instant) {
        self.is_taken = false;
        let own = self.tiles.entry(tile.clone()).or_default();
        if has_read { &mut own.keeps } else { &mut own.failures }.add(now);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tile(name: &str) -> TileName {
        name.try_into().unwrap()
    }

    #[test]
    fn tiles_take_turns_in_the_order_in_which_they_began_to_wait() {
        let (mut turns, mut now) = (Turns::default(), Instant::now());
        let [a, b, c] = ["a", "b", "c"].map(tile);
        let ahead = |asked: Result<(), NotNow>| match asked {
            Err(NotNow::Wait { ahead, is_copying, .. }) => (ahead, is_copying),
            other => panic!("{other:?}"),
        };
        turns.take(&a, now).unwrap();
        for (tile, before) in [(&b, 1), (&c, 2), (&a, 3)] {
            now += Duration::from_millis(20);
            assert_eq!(ahead(turns.take(tile, now)), (before, true));
        }
        turns.give_back(&a, true, now);
        assert_eq!((ahead(turns.take(&a, now)), ahead(turns.take(&c, now))), ((2, false), (1, false)));
        turns.take(&b, now).unwrap();
        turns.give_back(&b, true, now);
        // One that asks no more is not waited for.
        now += WAITS / 2;
        assert_eq!(ahead(turns.take(&a, now)), (1, false));
        now += WAITS / 2 + Duration::from_millis(1);
        turns.take(&a, now).unwrap();
    }

    #[test]
    fn each_tile_has_its_own_limits() {
        let (mut turns, now) = (Turns::default(), Instant::now());
        let [a, b] = ["a", "b"].map(tile);
        for _ in 0..FAILURES.most {
            turns.take(&a, now).unwrap();
            turns.give_back(&a, false, now);
        }
        assert_eq!(turns.take(&a, now), Err(NotNow::TooManyFailed { most: 60, again: FAILURES.within }));
        let later = now + FAILURES.within;
        for _ in 0..KEEPS.most {
            turns.take(&a, later).unwrap();
            turns.give_back(&a, true, later);
        }
        assert_eq!(turns.take(&a, later + AGAIN), Err(NotNow::TooManyKept { most: 600, again: KEEPS.within - AGAIN }));
        turns.take(&b, later).unwrap();
        turns.give_back(&b, true, later);
        turns.take(&a, later + KEEPS.within).unwrap();
    }
}

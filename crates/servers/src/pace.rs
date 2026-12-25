//! What is only remembered for minutes and never written down: which messages were seen, and how many came.

use std::collections::{HashMap, HashSet, VecDeque};
use std::hash::Hash;

use crate::Millis;
use crate::keys::Random;
use crate::name::ServerName;

const MINUTE: Millis = 60_000;
const HOUR: Millis = 60 * MINUTE;

/// How far a message's time may be from this server's clock.
pub(crate) const CLOCKS_DIFFER: Millis = 5 * MINUTE;

/// The most keys that are counted at once, so that nobody fills the memory with names they make up.
const MOST_KEYS: usize = 10_000;

/// Counts by key, all forgotten together when their time is over.
struct Counts<K> {
    every: Millis,
    since: Millis,
    counts: HashMap<K, u32>,
}

impl<K: Hash + Eq> Counts<K> {
    fn new(every: Millis) -> Self {
        Self { every, since: 0, counts: HashMap::new() }
    }

    /// Counts one more, unless there were `most` already.
    fn take(&mut self, key: K, most: u32, now: Millis) -> bool {
        if !(self.since..self.since + self.every).contains(&now) {
            self.since = now;
            self.counts.clear();
        }
        if self.counts.len() >= MOST_KEYS && !self.counts.contains_key(&key) {
            return false;
        }
        let count = self.counts.entry(key).or_default();
        let free = *count < most;
        *count += u32::from(free);
        free
    }
}

/// The messages that a server could send again as they are: those whose time would still be taken.
#[derive(Default)]
struct Seen {
    nonces: HashSet<Random>,
    /// Until when each is remembered, in the order they came.
    until: VecDeque<(Millis, Random)>,
}

/// What came from other servers lately.
pub struct Pace {
    messages: Counts<ServerName>,
    /// Servers with which nothing is shared, all of them together: anybody can have as many as they have names.
    strangers: Counts<()>,
    offers: Counts<ServerName>,
    cards: Counts<()>,
    /// Servers whose card was asked for lately because of a message that nobody we know had signed.
    asked: Counts<ServerName>,
    seen: HashMap<ServerName, Seen>,
}

/// Messages a minute from all servers together with which nothing is shared.
pub const STRANGERS_A_MINUTE: u32 = 600;
/// Cards a minute that this server fetches because a message named their server.
pub(crate) const CARDS_A_MINUTE: u32 = 30;

impl Default for Pace {
    fn default() -> Self {
        Self {
            messages: Counts::new(MINUTE),
            strangers: Counts::new(MINUTE),
            offers: Counts::new(HOUR),
            cards: Counts::new(MINUTE),
            asked: Counts::new(5 * MINUTE),
            seen: HashMap::new(),
        }
    }
}

impl Pace {
    pub fn seen(&self, from: &ServerName, nonce: &Random) -> bool {
        self.seen.get(from).is_some_and(|seen| seen.nonces.contains(nonce))
    }

    /// Whether one more message of `from` is taken. Its nonce is remembered then, and only then, so that
    /// what is remembered is no more than what the pace lets in.
    pub fn message(&mut self, from: &ServerName, nonce: Random, most: u32, stranger: bool, now: Millis) -> bool {
        if (stranger && !self.strangers.take((), STRANGERS_A_MINUTE, now)) || !self.messages.take(from.clone(), most, now) {
            return false;
        }
        let seen = self.seen.entry(from.clone()).or_default();
        seen.nonces.insert(nonce);
        // The message may be as far ahead of our clock as it may be behind it, and is refused after that.
        seen.until.push_back((now + 2 * CLOCKS_DIFFER, nonce));
        true
    }

    pub fn offer(&mut self, from: &ServerName, most: u32, now: Millis) -> bool {
        self.offers.take(from.clone(), most, now)
    }

    /// Whether the card of a server that a message named is fetched: once in five minutes for each, and not too many.
    pub fn card(&mut self, of: &ServerName, now: Millis) -> bool {
        self.asked.take(of.clone(), 1, now) && self.cards.take((), CARDS_A_MINUTE, now)
    }

    /// Forgets the messages that would not be taken again anyway.
    pub fn forget(&mut self, now: Millis) {
        self.seen.retain(|_, seen| {
            while seen.until.front().is_some_and(|(until, _)| *until < now) {
                if let Some((_, nonce)) = seen.until.pop_front() {
                    seen.nonces.remove(&nonce);
                }
            }
            !seen.nonces.is_empty()
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn name(text: &str) -> ServerName {
        ServerName::parse(text).unwrap()
    }

    #[test]
    fn a_message_is_remembered_as_long_as_it_would_be_taken() {
        let (mut pace, from, nonce) = (Pace::default(), name("a.example"), Random::random());
        assert!(!pace.seen(&from, &nonce));
        assert!(pace.message(&from, nonce, 5, false, 1000));
        assert!(pace.seen(&from, &nonce));
        assert!(!pace.seen(&name("b.example"), &nonce));
        pace.forget(1000 + 2 * CLOCKS_DIFFER);
        assert!(pace.seen(&from, &nonce));
        pace.forget(1001 + 2 * CLOCKS_DIFFER);
        assert!(!pace.seen(&from, &nonce) && pace.seen.is_empty());
    }

    #[test]
    fn each_server_has_a_pace_and_strangers_have_one_together() {
        let (mut pace, now) = (Pace::default(), 5_000_000);
        let mut say = |from: &str, stranger, now| pace.message(&name(from), Random::random(), 2, stranger, now);
        assert!(say("a.example", false, now) && say("a.example", false, now) && !say("a.example", false, now));
        assert!(say("b.example", false, now) && say("a.example", false, now + MINUTE));
        let taken = (0..1000).filter(|n| say(&format!("s{n}.example"), true, now + 2 * MINUTE)).count();
        assert_eq!(taken, STRANGERS_A_MINUTE as usize);
        assert!(say("a.example", false, now + 2 * MINUTE));
    }

    #[test]
    fn a_message_that_was_refused_is_not_remembered() {
        let mut pace = Pace::default();
        for _ in 0..100 {
            pace.message(&name("a.example"), Random::random(), 3, false, 1);
        }
        assert_eq!(pace.seen[&name("a.example")].nonces.len(), 3);
    }

    #[test]
    fn a_clock_that_is_set_back_does_not_stop_anyone() {
        let mut counts = Counts::new(MINUTE);
        assert!(counts.take((), 1, 10 * MINUTE) && !counts.take((), 1, 10 * MINUTE));
        assert!(counts.take((), 1, 5 * MINUTE));
    }
}

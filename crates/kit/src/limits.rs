//! How often something may be tried or asked for, kept in memory alone. Every key counts in a window that slides: what
//! was counted is forgotten when it is as old as the window.
//!
//! A table has room for a number of keys. What a full one does depends on what it guards:
//!
//! - [`Failures::new`], [`Rate::new`]: it refuses new keys, for what must not be guessed. If it forgot a key instead,
//!   somebody who makes up enough others could have the count of their own guesses forgotten. So that one visitor cannot
//!   fill it and keep everybody else out, no network gets more than its share of the room: a /48 (of IPv4 a /24) a 64th,
//!   and a /32 (a /16) a 16th. To fill it takes at least 16 of the latter.
//! - `forgetting`: the key that was counted longest ago makes room, for what is only to be asked in measure. Nobody is
//!   refused because of others.

use std::collections::{BTreeMap, HashMap};
use std::hash::Hash;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use crate::Time;
use crate::clients::{Client, Network};

const KEYS: usize = 10_000;
/// What part of the room a client's narrow and its wide network may have.
const SHARES: [usize; 2] = [64, 16];

/// Not now, but after this long.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Wait(pub Duration);

impl Wait {
    /// From one moment to another; none when that is over.
    #[must_use]
    pub fn until(then: Time, now: Time) -> Self {
        Self(Duration::from_millis(u64::try_from(then.0 - now.0).unwrap_or(0)))
    }

    /// In whole minutes, for a person: at least one, and never too few.
    #[must_use]
    pub fn minutes(self) -> u64 {
        u64::try_from(self.0.as_millis().div_ceil(60_000)).unwrap_or(u64::MAX).max(1)
    }
}

/// Failed tries: whoever failed too often has to wait before the next one.
pub struct Failures<K> {
    most: usize,
    window: Duration,
    keys: usize,
    forgets: bool,
    table: Mutex<Table<K>>,
}

struct Table<K> {
    counted: HashMap<K, Counted>,
    /// The keys in the order in which they were last counted.
    order: BTreeMap<u64, K>,
    next: u64,
    /// How many keys the clients of a network made, where that is limited.
    networks: HashMap<Network, usize>,
}

struct Counted {
    /// When, the oldest first; never empty.
    at: Vec<Time>,
    place: u64,
    networks: Option<[Network; 2]>,
}

impl<K: Clone + Eq + Hash> Failures<K> {
    /// `most` failures of a key within `window`.
    #[must_use]
    pub fn new(most: usize, window: Duration) -> Self {
        let table = Table { counted: HashMap::new(), order: BTreeMap::new(), next: 0, networks: HashMap::new() };
        Self { most, window, keys: KEYS, forgets: false, table: Mutex::new(table) }
    }

    /// With room for so many keys, and not for 10,000.
    #[must_use]
    pub fn room_for(self, keys: usize) -> Self {
        Self { keys, ..self }
    }

    /// Full, it forgets the key that was counted longest ago, and refuses nobody.
    #[must_use]
    pub fn forgetting(self) -> Self {
        Self { forgets: true, ..self }
    }

    /// Whether `key` may try now. `from` is the client that asks, whose networks a new key counts for.
    pub fn check(&self, key: &K, from: Option<Client>, now: Time) -> Result<(), Wait> {
        self.check_in(&mut self.table(), key, from, now)
    }

    /// Counts a failure.
    pub fn fail(&self, key: K, from: Option<Client>, now: Time) {
        self.count(&mut self.table(), key, from, now);
    }

    /// Checks and counts at once, so that nothing comes between.
    fn take(&self, key: K, from: Option<Client>, now: Time) -> Result<(), Wait> {
        let mut table = self.table();
        self.check_in(&mut table, &key, from, now)?;
        self.count(&mut table, key, from, now);
        Ok(())
    }

    /// Forgets the failures of `key`, such as when it got in.
    pub fn clear(&self, key: &K) {
        self.table().remove(key);
    }

    /// Whether anything of `key` is counted.
    pub fn holds(&self, key: &K) -> bool {
        self.table().counted.contains_key(key)
    }

    /// How many keys there are.
    pub fn len(&self) -> usize {
        self.table().counted.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Takes back what was counted last.
    fn give_back(&self, key: &K) {
        let mut table = self.table();
        let Some(counted) = table.counted.get_mut(key) else { return };
        counted.at.pop();
        if counted.at.is_empty() {
            table.remove(key);
        }
    }

    fn table(&self) -> MutexGuard<'_, Table<K>> {
        self.table.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn check_in(&self, table: &mut Table<K>, key: &K, from: Option<Client>, now: Time) -> Result<(), Wait> {
        table.forget_ended(key, self.start(now));
        if let Some(counted) = table.counted.get(key) {
            // It may try again once fewer than `most` are left in the window.
            return match counted.at.len().checked_sub(self.most) {
                Some(over) => Err(self.until_forgotten(counted.at.get(over).copied(), now)),
                None => Ok(()),
            };
        }
        if self.forgets {
            return Ok(());
        }
        table.make_room(self.start(now));
        if table.counted.len() >= self.keys {
            return Err(self.until_forgotten(table.oldest(), now));
        }
        if from.and_then(Client::networks).is_some_and(|networks| self.is_crowded(table, networks)) {
            return Err(Wait(self.window));
        }
        Ok(())
    }

    fn count(&self, table: &mut Table<K>, key: K, from: Option<Client>, now: Time) {
        table.forget_ended(&key, self.start(now));
        // A table that refuses may get a few more, of requests that were checked at the same moment.
        if self.forgets && table.counted.len() >= self.keys && !table.counted.contains_key(&key) {
            table.remove_oldest();
        }
        let networks = if self.forgets { None } else { from.and_then(Client::networks) };
        table.count(key, networks, now);
    }

    fn is_crowded(&self, table: &Table<K>, networks: [Network; 2]) -> bool {
        networks.iter().zip(SHARES).any(|(network, share)| table.networks.get(network).copied().unwrap_or(0) >= (self.keys / share).max(1))
    }

    /// What was counted at this moment or before is forgotten.
    fn start(&self, now: Time) -> Time {
        Time(now.0.saturating_sub(millis(self.window)))
    }

    fn until_forgotten(&self, counted: Option<Time>, now: Time) -> Wait {
        counted.map_or(Wait(Duration::ZERO), |at| Wait::until(at + self.window, now))
    }
}

fn millis(duration: Duration) -> i64 {
    i64::try_from(duration.as_millis()).unwrap_or(i64::MAX)
}

impl<K: Clone + Eq + Hash> Table<K> {
    /// Counts `key` once more, which puts it at the end of the order.
    fn count(&mut self, key: K, networks: Option<[Network; 2]>, now: Time) {
        let place = self.next;
        self.next += 1;
        if let Some(counted) = self.counted.get_mut(&key) {
            counted.at.push(now);
            self.order.remove(&counted.place);
            counted.place = place;
        } else {
            for network in networks.iter().flatten() {
                *self.networks.entry(*network).or_default() += 1;
            }
            self.counted.insert(key.clone(), Counted { at: vec![now], place, networks });
        }
        self.order.insert(place, key);
    }

    /// Forgets what was counted of `key` until `start`.
    fn forget_ended(&mut self, key: &K, start: Time) {
        let Some(counted) = self.counted.get_mut(key) else { return };
        counted.at.retain(|at| *at > start);
        if counted.at.is_empty() {
            self.remove(key);
        }
    }

    /// Forgets the keys of which nothing was counted after `start`. They are at the front of the order.
    fn make_room(&mut self, start: Time) {
        while self.oldest().is_some_and(|last| last <= start) {
            self.remove_oldest();
        }
    }

    /// When the key that is first in the order was last counted.
    fn oldest(&self) -> Option<Time> {
        let (_, key) = self.order.first_key_value()?;
        self.counted.get(key)?.at.last().copied()
    }

    fn remove_oldest(&mut self) {
        if let Some(key) = self.order.first_key_value().map(|(_, key)| key.clone()) {
            self.remove(&key);
        }
    }

    fn remove(&mut self, key: &K) {
        let Some(counted) = self.counted.remove(key) else { return };
        self.order.remove(&counted.place);
        for network in counted.networks.iter().flatten() {
            if let Some(keys) = self.networks.get_mut(network) {
                *keys -= 1;
                if *keys == 0 {
                    self.networks.remove(network);
                }
            }
        }
    }
}

/// Whom requests are counted under: a client, or whatever else has an account's or a thing's name.
pub trait Asker: Clone + Eq + Hash {
    /// The client whose networks it counts for in a table that refuses.
    fn client(&self) -> Option<Client> {
        None
    }
}

impl Asker for Client {
    fn client(&self) -> Option<Client> {
        Some(*self)
    }
}

impl Asker for String {}

impl Asker for Arc<str> {}

/// All who ask, together.
impl Asker for () {}

/// Something of an account, for each client that asks for it.
impl Asker for (String, Client) {
    fn client(&self) -> Option<Client> {
        Some(self.1)
    }
}

/// Requests: so many for each key within a window. Those that are refused are not counted, so whoever goes on asking is
/// let in as soon as somebody who waits.
pub struct Rate<K>(Failures<K>);

impl<K: Asker> Rate<K> {
    #[must_use]
    pub fn new(most: usize, window: Duration) -> Self {
        Self(Failures::new(most, window))
    }

    /// With room for so many keys, and not for 10,000.
    #[must_use]
    pub fn room_for(self, keys: usize) -> Self {
        Self(self.0.room_for(keys))
    }

    /// Full, it forgets the key that asked longest ago, and refuses nobody.
    #[must_use]
    pub fn forgetting(self) -> Self {
        Self(self.0.forgetting())
    }

    /// Lets a request go ahead and counts it, or says how long to wait.
    pub fn take(&self, key: K, now: Time) -> Result<(), Wait> {
        let from = key.client();
        self.0.take(key, from, now)
    }

    /// Whether one would go ahead, without counting it.
    pub fn check(&self, key: &K, now: Time) -> Result<(), Wait> {
        self.0.check(key, key.client(), now)
    }

    /// Gives back the latest request, which was refused for another reason.
    pub fn give_back(&self, key: &K) {
        self.0.give_back(key);
    }

    /// Forgets what was counted of `key`, such as when its account is deleted.
    pub fn forget(&self, key: &K) {
        self.0.clear(key);
    }

    pub fn holds(&self, key: &K) -> bool {
        self.0.holds(key)
    }
}

/// How many of something are open for each key, such as the live connections of a client.
pub struct Opened<K: Eq + Hash>(Arc<Mutex<HashMap<K, usize>>>);

/// One that is open, until this is dropped.
pub struct Open<K: Eq + Hash> {
    all: Arc<Mutex<HashMap<K, usize>>>,
    key: K,
}

impl<K: Eq + Hash> Default for Opened<K> {
    fn default() -> Self {
        Self(Arc::default())
    }
}

impl<K: Clone + Eq + Hash> Opened<K> {
    /// Opens one more, unless `most` are open for `key`.
    pub fn open(&self, key: K, most: usize) -> Option<Open<K>> {
        let mut open = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let count = open.get(&key).copied().unwrap_or(0);
        if count >= most {
            return None;
        }
        open.insert(key.clone(), count + 1);
        Some(Open { all: Arc::clone(&self.0), key })
    }
}

impl<K: Eq + Hash> Drop for Open<K> {
    fn drop(&mut self) {
        let mut open = self.all.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(count) = open.get_mut(&self.key) {
            *count -= 1;
            if *count == 0 {
                open.remove(&self.key);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::net::IpAddr;

    use super::*;

    const MINUTE: Duration = Duration::from_secs(60);
    const QUARTER: Duration = Duration::from_secs(15 * 60);
    const NOW: Time = Time(1_798_099_200_000);

    fn after(minutes: i64) -> Time {
        Time(NOW.0 + minutes * 60_000)
    }

    fn client(address: &str) -> Client {
        address.parse::<IpAddr>().unwrap().into()
    }

    fn key(name: &str) -> String {
        name.to_owned()
    }

    #[test]
    fn five_failures_wait_until_the_first_is_forgotten() {
        let failures = Failures::new(5, QUARTER);
        for _ in 0..4 {
            failures.fail("k", None, NOW);
        }
        assert_eq!(failures.check(&"k", None, NOW), Ok(()));
        failures.fail("k", None, after(1));
        assert_eq!(failures.check(&"k", None, after(1)), Err(Wait(14 * MINUTE)));
        assert_eq!(failures.check(&"other", None, after(1)), Ok(()));
        assert!(failures.check(&"k", None, Time(after(15).0 - 1)).is_err());
        assert_eq!(failures.check(&"k", None, after(15)), Ok(()));
        failures.clear(&"k");
        assert!(!failures.holds(&"k") && failures.is_empty());
    }

    #[test]
    fn a_request_that_is_refused_is_not_counted() {
        let rate = Rate::new(3, MINUTE);
        for _ in 0..3 {
            assert_eq!(rate.take(key("a"), NOW), Ok(()));
        }
        for _ in 0..100 {
            assert_eq!(rate.take(key("a"), NOW), Err(Wait(MINUTE)));
        }
        assert_eq!(rate.take(key("b"), NOW), Ok(()));
        assert_eq!(rate.take(key("a"), after(1)), Ok(()));
    }

    #[test]
    fn a_request_can_be_given_back_and_an_account_forgotten() {
        let rate = Rate::new(1, MINUTE);
        assert_eq!(rate.take(key("a"), NOW), Ok(()));
        assert!(rate.check(&key("a"), NOW).is_err());
        rate.give_back(&key("a"));
        assert!(!rate.holds(&key("a")));
        assert_eq!(rate.take(key("a"), NOW), Ok(()));
        rate.forget(&key("a"));
        assert_eq!(rate.check(&key("a"), NOW), Ok(()));
        rate.give_back(&key("nobody"));
    }

    #[test]
    fn a_full_table_refuses_new_keys_and_never_forgets_a_count() {
        let failures = Failures::new(5, QUARTER).room_for(1000);
        for _ in 0..5 {
            failures.fail("alice".to_owned(), None, NOW);
        }
        for n in 0..10_000 {
            let made_up = format!("r{n}");
            if failures.check(&made_up, None, after(1)).is_ok() {
                failures.fail(made_up, None, after(1));
            }
        }
        assert_eq!(failures.len(), 1000);
        assert_eq!(failures.check(&key("alice"), None, after(1)), Err(Wait(14 * MINUTE)));
        // There is room again when what was counted longest ago is forgotten.
        assert_eq!(failures.check(&key("bob"), None, after(2)), Err(Wait(13 * MINUTE)));
        assert_eq!(failures.check(&key("bob"), None, after(15)), Ok(()));
        assert_eq!(failures.len(), 999);
        assert_eq!(failures.check(&key("bob"), None, after(16)), Ok(()));
        assert!(failures.is_empty());
    }

    #[test]
    fn a_table_that_forgets_refuses_nobody_because_of_others() {
        let rate = Rate::new(2, MINUTE).room_for(3).forgetting();
        assert!(rate.take(key("a"), NOW).is_ok() && rate.take(key("a"), NOW).is_ok() && rate.take(key("a"), NOW).is_err());
        for name in ["b", "c", "d"] {
            assert_eq!(rate.take(key(name), NOW), Ok(()));
        }
        assert!(!rate.holds(&key("a")));
        assert!(rate.take(key("d"), NOW).is_ok() && rate.take(key("d"), NOW).is_err());
        // Counted again, a key is the last to go.
        assert!(rate.take(key("b"), NOW).is_ok() && rate.take(key("e"), NOW).is_ok());
        assert!(rate.holds(&key("b")) && !rate.holds(&key("c")));
    }

    /// Whoever has a whole /48 cannot fill the tables of signing in, however long they go on, and the limits that make
    /// guessing slow hold meanwhile.
    #[test]
    fn no_network_gets_more_than_its_share() {
        let tries = Rate::new(30, QUARTER);
        let failures = Failures::new(5, QUARTER).room_for(50_000);
        let of_attacker = |n: usize| client(&format!("2001:db8:7:{n:x}::1"));
        let flood = |now| {
            let let_in = (0..10_000).map(of_attacker).enumerate().filter(|(n, from)| {
                let made_up = (format!("made-up-{n}"), *from);
                let goes_ahead = tries.take(*from, now).is_ok();
                if goes_ahead && failures.check(&made_up, Some(*from), now).is_ok() {
                    failures.fail(made_up, Some(*from), now);
                }
                goes_ahead
            });
            let_in.count()
        };
        assert_eq!(flood(NOW), 156);
        for minute in [5, 10, 15, 20] {
            flood(after(minute));
            for other in ["203.0.113.9", "2a00:1450:4001:81c::1", &format!("2001:db8:8:{minute}::1")] {
                assert_eq!(tries.check(&client(other), after(minute)), Ok(()));
                assert_eq!(failures.check(&(key("alice"), client(other)), Some(client(other)), after(minute)), Ok(()));
            }
        }

        // Nor with many made-up logins from a few addresses.
        let mut pairs = 0;
        for from in (0..100).map(of_attacker) {
            for n in 0..30 {
                let made_up = (format!("made-up-{n}"), from);
                if tries.take(from, after(40)).is_ok() && failures.check(&made_up, Some(from), after(40)).is_ok() {
                    failures.fail(made_up, Some(from), after(40));
                    pairs += 1;
                }
            }
        }
        assert_eq!(pairs, 50_000 / 64);

        // Five /48s fill the share of their /32.
        for (site, n) in (16..21).flat_map(|site| (0..200).map(move |n| (site, n))) {
            let _ = tries.take(client(&format!("2001:db8:{site:x}:{n:x}::1")), after(60));
        }
        assert_eq!(tries.check(&client("2001:db8:99:1::1"), after(60)), Err(Wait(QUARTER)));
        assert!(tries.check(&client("2001:db9:1:1::1"), after(60)).is_ok() && tries.check(&client("203.0.113.9"), after(60)).is_ok());

        // Who is in goes on, up to the limit.
        let guesser = client("2001:db8:10:1::1");
        assert_eq!((0..40).filter(|_| tries.take(guesser, after(60)).is_ok()).count(), 29);
    }

    #[test]
    fn a_networks_share_is_free_again_with_its_keys() {
        let failures = Failures::new(5, QUARTER).room_for(128);
        let from = client("2001:db8:7:1::1");
        for login in ["a", "b"] {
            failures.fail(login, Some(from), NOW);
        }
        assert!(failures.check(&"c", Some(from), NOW).is_err());
        failures.clear(&"a");
        assert_eq!(failures.check(&"c", Some(from), NOW), Ok(()));
        failures.fail("c", Some(from), after(14));
        assert!(failures.check(&"d", Some(from), after(14)).is_err());
        assert_eq!(failures.check(&"d", Some(from), after(15)), Ok(()));
    }

    #[test]
    fn so_many_are_open_for_a_key_until_they_are_dropped() {
        let streams = Opened::default();
        let first = streams.open("a", 2).unwrap();
        let second = streams.open("a", 2).unwrap();
        assert!(streams.open("a", 2).is_none() && streams.open("b", 2).is_some());
        drop(first);
        let third = streams.open("a", 2);
        assert!(third.is_some() && streams.open("a", 2).is_none());
        drop((second, third));
        assert!(streams.0.lock().unwrap().is_empty());
    }
}

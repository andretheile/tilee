//! When whose rules are looked at. It is in memory alone: after a start everybody's are looked at.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use tilee_boards::TileId;
use tilee_kit::{Time, Tuning};

use crate::readers::Readers;

/// So long after the last change of a tile it is looked, so that several changes are one.
const GATHER: Duration = Duration::from_secs(5);
/// And so long after the first at the latest: a script that writes every few seconds never puts it off for good.
const MOST: Duration = Duration::from_secs(60);
/// When a look failed, the next one comes by itself after so long.
const AGAIN: Duration = Duration::from_secs(10 * 60);
/// Whoever asks for the rules within this time after a look, with nothing changed, gets what that found.
const FRESH: Duration = Duration::from_secs(5);
/// How often it is looked who has rules at all: another process may have brought some, or taken them away.
const PEOPLE: Duration = Duration::from_secs(10 * 60);

pub(super) struct Times {
    gather: Duration,
    most: Duration,
    people: HashMap<Arc<str>, Person>,
    readers: Readers,
    /// When it was looked last who has any.
    found: Option<Time>,
}

struct Person {
    /// When all their rules are looked at again though nothing changed: at their next midnight, when "today" is another day.
    next: Time,
    changed: Option<Changed>,
    /// When all of them were looked at last.
    looked: Option<Time>,
}

/// What changed since the last look.
struct Changed {
    first: Time,
    /// When it is looked.
    look: Time,
    what: What,
}

/// Which rules are to be looked at.
#[derive(Clone, Debug, PartialEq)]
pub(super) enum What {
    All,
    /// Those that read one of these.
    Reading(HashSet<TileId>),
}

impl Times {
    pub fn new(tuning: &Tuning) -> Self {
        Self { gather: tuning.wait("fits-gather", GATHER), most: tuning.wait("fits-most", MOST), people: HashMap::new(), readers: Readers::default(), found: None }
    }

    /// Somebody has rules that read these tiles. `midnight` is their next one.
    pub fn reads(&mut self, person: &Arc<str>, tiles: HashSet<TileId>, midnight: Time) {
        self.people.entry(Arc::clone(person)).or_insert(Person { next: midnight, changed: None, looked: None });
        self.readers.set(person, tiles);
    }

    /// Somebody has no rules any more.
    pub fn forget(&mut self, person: &Arc<str>) {
        self.people.remove(person);
        self.readers.set(person, HashSet::new());
    }

    /// Whether it is to be looked now who has rules at all.
    pub(crate) fn finds_people(&mut self, now: Time) -> bool {
        // The clock may have been set back.
        let is_time = self.found.is_none_or(|found| now < found || now >= found + PEOPLE);
        if is_time {
            self.found = Some(now);
        }
        is_time
    }

    /// Everybody who has rules, as far as it is known.
    pub fn people(&self) -> impl Iterator<Item = &Arc<str>> {
        self.people.keys()
    }

    /// A tile holds something else.
    pub fn tile_changed(&mut self, tile: &TileId, now: Time) {
        for person in self.readers.of(tile) {
            changes(&mut self.people, person, &What::Reading(HashSet::from([tile.clone()])), now, (self.gather, self.most));
        }
    }

    /// Something else changed for an account: its board, what is shared with it or by it, or its time zone.
    pub(crate) fn account_changed(&mut self, account: &Arc<str>, now: Time) {
        for person in self.readers.of_any(account).chain([account]) {
            changes(&mut self.people, person, &What::All, now, (self.gather, self.most));
        }
    }

    /// Somebody's rules were never looked at, or another process brought them: they are, when changes of this moment are.
    pub fn is_new(&mut self, person: &str, at: Time) {
        changes(&mut self.people, person, &What::All, at, (self.gather, self.most));
    }

    /// Whose rules are to be looked at now, the one who waits longest first.
    pub fn due(&self, now: Time) -> Vec<Arc<str>> {
        let at = |person: &Person| person.changed.as_ref().map_or(person.next, |changed| changed.look.min(person.next));
        let mut due: Vec<_> = self.people.iter().map(|(name, person)| (at(person), name)).filter(|(at, _)| *at <= now).collect();
        due.sort();
        due.into_iter().map(|(_, name)| Arc::clone(name)).collect()
    }

    /// Somebody's rules are looked at now: which of them, `None` when there is nothing to look for. What changes from here on
    /// is for the next time.
    pub fn begins(&mut self, person: &str, all: bool, now: Time) -> Option<What> {
        let Some(person) = self.people.get_mut(person) else { return all.then_some(What::All) };
        let changed = person.changed.take().map(|changed| changed.what);
        let what = if all || person.next <= now { Some(What::All) } else { changed };
        if what.is_some() {
            // In case that it fails.
            person.next = if person.next > now { person.next.min(now + AGAIN) } else { now + AGAIN };
        }
        what
    }

    /// That look is over, and went well.
    pub fn went_well(&mut self, person: &str, what: &What, began: Time, midnight: Time) {
        if let Some(person) = self.people.get_mut(person) {
            person.next = midnight;
            if *what == What::All {
                person.looked = Some(began);
            }
        }
    }

    /// Whether what the last look found is what there is.
    pub fn is_fresh(&self, person: &str, now: Time) -> bool {
        self.people.get(person).is_some_and(|person| person.changed.is_none() && person.looked.is_some_and(|looked| looked <= now && now < looked + FRESH))
    }
}

fn changes(people: &mut HashMap<Arc<str>, Person>, person: &str, what: &What, now: Time, (gather, most): (Duration, Duration)) {
    let Some(person) = people.get_mut(person) else { return };
    let changed = person.changed.get_or_insert_with(|| Changed { first: now, look: now, what: What::Reading(HashSet::new()) });
    changed.look = (now + gather).min(changed.first + most);
    match (&mut changed.what, what) {
        (What::Reading(tiles), What::Reading(more)) => tiles.extend(more.iter().cloned()),
        (all, What::All) => *all = What::All,
        (What::All, _) => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const START: Time = Time(1_800_000_000_000);
    const SECOND: Duration = Duration::from_secs(1);
    const MIDNIGHT: Duration = Duration::from_secs(3600);

    fn tile(name: &str) -> TileId {
        TileId { owner: "anna".into(), name: name.try_into().unwrap() }
    }

    fn times() -> (Times, Arc<str>) {
        let (mut times, anna) = (Times::new(&Tuning::default()), Arc::from("anna"));
        times.reads(&anna, HashSet::from([tile("football")]), START + MIDNIGHT);
        (times, anna)
    }

    #[test]
    fn waits_until_changes_are_over_but_not_for_ever() {
        let (mut times, anna) = times();
        times.tile_changed(&tile("away"), START);
        assert_eq!(times.due(START + MOST), Vec::<Arc<str>>::new());
        // It is written every four seconds.
        for at in (0..=60).step_by(4) {
            times.tile_changed(&tile("football"), START + SECOND * at);
            assert_eq!(times.due(START + SECOND * at).len(), usize::from(at == 60), "{at}");
        }
        let what = What::Reading(HashSet::from([tile("football")]));
        assert_eq!(times.begins(&anna, false, START + MOST), Some(what.clone()));
        times.went_well(&anna, &what, START + MOST, START + MIDNIGHT);
        assert_eq!(times.begins(&anna, false, START + MOST), None);
        // One alone is waited for as long as it says.
        times.tile_changed(&tile("football"), START + MOST);
        assert_eq!((times.due(START + MOST + GATHER - Duration::from_millis(1)).len(), times.due(START + MOST + GATHER).len()), (0, 1));
    }

    #[test]
    fn looks_at_all_when_a_day_begins_and_again_when_that_failed() {
        let (mut times, anna) = times();
        let midnight = START + MIDNIGHT;
        assert_eq!((times.due(midnight - SECOND).len(), times.due(midnight).len()), (0, 1));
        assert_eq!(times.begins(&anna, false, midnight), Some(What::All));
        assert_eq!((times.due(midnight + AGAIN - SECOND).len(), times.due(midnight + AGAIN).len()), (0, 1));
        assert_eq!(times.begins(&anna, false, midnight + AGAIN), Some(What::All));
        times.went_well(&anna, &What::All, midnight + AGAIN, midnight + MIDNIGHT * 24);
        assert!(times.due(midnight + MIDNIGHT * 23).is_empty());
    }

    #[test]
    fn is_fresh_for_a_moment_and_only_while_nothing_changes() {
        let (mut times, anna) = times();
        assert!(!times.is_fresh(&anna, START));
        let what = times.begins(&anna, true, START).unwrap();
        times.went_well(&anna, &what, START, START + MIDNIGHT);
        assert_eq!((times.is_fresh(&anna, START + FRESH - SECOND), times.is_fresh(&anna, START + FRESH)), (true, false));
        times.account_changed(&anna, START);
        assert!(!times.is_fresh(&anna, START));
        times.forget(&anna);
        times.account_changed(&anna, START);
        assert!(times.due(START + MIDNIGHT).is_empty());
    }
}

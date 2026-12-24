//! What a hub counts of itself, for whoever runs it: how many there are of something, how often something happened, and how
//! long something took.
//!
//! A part names its numbers where it has them, once, when it is made:
//!
//! ```
//! # use std::sync::{Arc, Mutex};
//! # use tilee_kit::numbers::Numbers;
//! # let numbers = Numbers::default();
//! let waiting = Arc::new(Mutex::new(vec!["a mail"]));
//! numbers.level("tilee_mails_waiting", "Mails that wait to be sent.", &waiting, |waiting| waiting.lock().unwrap().len() as f64);
//! let sent = ["taken", "refused"].map(|how| numbers.of("how", how).count("tilee_mails_total", "Mails the relay answered for."));
//! sent[0].up();
//! ```
//!
//! Names and labels are words of the code (`&'static str`). So no number can name a person, a tile or an address, and there
//! are never more of them because of what somebody sends.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

/// Up to how many milliseconds each step of [`Times`] goes. What took longer than the last one is counted too.
pub const STEPS: [u64; 13] = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 15_000, 60_000];

/// The numbers of one hub. Clones are the same ones.
#[derive(Clone, Default)]
pub struct Numbers {
    all: Arc<Mutex<Vec<Number>>>,
    labels: Labels,
}

type Labels = Vec<(&'static str, &'static str)>;

struct Number {
    name: &'static str,
    about: &'static str,
    values: Vec<(Labels, Kept)>,
}

enum Kept {
    Level(Box<dyn Fn() -> Option<f64> + Send + Sync>),
    Count(Count),
    Times(Times),
}

impl Numbers {
    /// The same numbers, for one of several: `of("state", "asleep")`.
    #[must_use]
    pub fn of(&self, label: &'static str, which: &'static str) -> Self {
        let mut numbers = self.clone();
        numbers.labels.push((label, which));
        numbers
    }

    /// How many there are now. It is read from `of` whenever somebody asks, so that has to be quick; it ends with `of`.
    pub fn level<T: Send + Sync + 'static>(&self, name: &'static str, about: &'static str, of: &Arc<T>, read: impl Fn(&T) -> f64 + Send + Sync + 'static) {
        let of = Arc::downgrade(of);
        self.keep(name, about, Kept::Level(Box::new(move || of.upgrade().map(|of| read(&of)))));
    }

    /// How often something happened since the hub started. By custom its name ends with `_total`.
    #[must_use]
    pub fn count(&self, name: &'static str, about: &'static str) -> Count {
        let count = Count::default();
        self.keep(name, about, Kept::Count(count.clone()));
        count
    }

    /// How long something took each time since the hub started. By custom its name ends with `_ms`.
    #[must_use]
    pub fn times(&self, name: &'static str, about: &'static str) -> Times {
        let times = Times::default();
        self.keep(name, about, Kept::Times(times.clone()));
        times
    }

    fn keep(&self, name: &'static str, about: &'static str, kept: Kept) {
        let mut all = self.all.lock().unwrap_or_else(PoisonError::into_inner);
        let value = (self.labels.clone(), kept);
        match all.iter_mut().find(|number| number.name == name) {
            Some(number) => number.values.push(value),
            None => all.push(Number { name, about, values: vec![value] }),
        }
    }

    /// All of them as they are now, in the order in which they were named.
    #[must_use]
    pub fn read(&self) -> Vec<Reading> {
        let all = self.all.lock().unwrap_or_else(PoisonError::into_inner);
        let read = |number: &Number| {
            let values = number.values.iter().filter_map(|(labels, kept)| {
                let value = match kept {
                    Kept::Level(read) => Value::Level(read()?),
                    Kept::Count(count) => Value::Count(count.0.load(Ordering::Relaxed)),
                    Kept::Times(times) => Value::Times(times.read()),
                };
                Some((labels.clone(), value))
            });
            Reading { name: number.name, about: number.about, values: values.collect() }
        };
        all.iter().map(read).filter(|reading| !reading.values.is_empty()).collect()
    }
}

/// Counts up. Clones count together.
#[derive(Clone, Default)]
pub struct Count(Arc<AtomicU64>);

impl Count {
    pub fn up(&self) {
        self.0.fetch_add(1, Ordering::Relaxed);
    }
}

/// Keeps how long something took. Clones keep it together.
#[derive(Clone, Default)]
pub struct Times(Arc<Kinds>);

#[derive(Default)]
struct Kinds {
    /// For each of the [`STEPS`] and what is beyond them.
    counts: [AtomicU64; STEPS.len() + 1],
    micros: AtomicU64,
}

impl Times {
    pub fn took(&self, time: Duration) {
        let step = STEPS.iter().position(|most| time <= Duration::from_millis(*most)).unwrap_or(STEPS.len());
        self.0.counts[step].fetch_add(1, Ordering::Relaxed);
        self.0.micros.fetch_add(time.as_micros().try_into().unwrap_or(u64::MAX), Ordering::Relaxed);
    }

    fn read(&self) -> Spread {
        Spread { counts: self.0.counts.each_ref().map(|count| count.load(Ordering::Relaxed)), all: Duration::from_micros(self.0.micros.load(Ordering::Relaxed)) }
    }
}

/// A number as it is at one moment.
#[derive(Clone, Debug, PartialEq)]
pub struct Reading {
    pub name: &'static str,
    /// What it says, as a sentence.
    pub about: &'static str,
    /// Its values, each with what tells it from the others.
    pub values: Vec<(Labels, Value)>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Value {
    Level(f64),
    Count(u64),
    Times(Spread),
}

/// How long something took: how often up to each of the [`STEPS`], how often longer than all of them, and all together.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Spread {
    pub counts: [u64; STEPS.len() + 1],
    pub all: Duration,
}

impl Spread {
    #[must_use]
    pub fn count(&self) -> u64 {
        self.counts.iter().sum()
    }

    /// How often it was within each step, those within the steps before it counted in; the last one is for all of them.
    pub fn up_to(&self) -> impl Iterator<Item = (Option<Duration>, u64)> {
        let steps = STEPS.iter().map(|most| Some(Duration::from_millis(*most))).chain([None]);
        steps.zip(self.counts).scan(0, |so_far, (step, count)| {
            *so_far += count;
            Some((step, *so_far))
        })
    }

    /// What came since `before`.
    #[must_use]
    pub fn since(&self, before: &Self) -> Self {
        let counts = std::array::from_fn(|step| self.counts[step].saturating_sub(before.counts[step]));
        Self { counts, all: self.all.saturating_sub(before.all) }
    }

    /// The step within which this share of them was, from 0 to 1. `None` stands for longer than all steps.
    #[must_use]
    pub fn within(&self, share: f64) -> Option<Duration> {
        let wanted = (self.count() as f64 * share).ceil() as u64;
        self.up_to().find(|(_, so_far)| *so_far >= wanted)?.0
    }

    /// How often it took longer than the step that ends at `limit`.
    #[must_use]
    pub fn over(&self, limit: Duration) -> u64 {
        let within = self.up_to().take_while(|(step, _)| step.is_some_and(|step| step <= limit)).last();
        self.count() - within.map_or(0, |(_, count)| count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_number_is_read_as_it_is_now() {
        let numbers = Numbers::default();
        let open = Arc::new(AtomicU64::new(3));
        numbers.level("open", "How many are open.", &open, |open| open.load(Ordering::Relaxed) as f64);
        let [served, missing] = ["served", "missing"].map(|answer| numbers.of("answer", answer).count("answers_total", "What was answered."));
        served.up();
        served.clone().up();
        missing.up();
        open.store(4, Ordering::Relaxed);
        let read = numbers.read();
        assert_eq!(read[0], Reading { name: "open", about: "How many are open.", values: vec![(vec![], Value::Level(4.0))] });
        assert_eq!(read[1].values, [(vec![("answer", "served")], Value::Count(2)), (vec![("answer", "missing")], Value::Count(1))]);
        // What it was read from is gone.
        drop(open);
        assert_eq!(numbers.read().len(), 1);
    }

    #[test]
    fn times_are_counted_by_steps() {
        let times = Times::default();
        assert_eq!((times.read().count(), times.read().within(0.5)), (0, Some(Duration::from_millis(1))));
        for millis in [0, 1, 2, 5, 6, 9, 10, 30, 400, 70_000] {
            times.took(Duration::from_millis(millis));
        }
        let first = times.read();
        assert_eq!((first.count(), first.all), (10, Duration::from_millis(70_463)));
        assert_eq!([0.5, 0.8, 0.9, 1.0].map(|share| first.within(share).map(|within| within.as_millis())), [Some(10), Some(50), Some(500), None]);
        assert_eq!((first.over(Duration::from_millis(250)), first.over(Duration::from_millis(500))), (2, 1));
        times.took(Duration::from_millis(3));
        let later = times.read().since(&first);
        assert_eq!((later.count(), later.all, later.within(1.0)), (1, Duration::from_millis(3), Some(Duration::from_millis(5))));
    }
}

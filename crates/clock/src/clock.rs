use std::sync::{Arc, Mutex, PoisonError};
use std::time::SystemTime;

use crate::time::Time;

/// What time it is, for everything that is decided by the time. It is the machine's, unless a test set another.
/// A timer goes by the machine's own clock; whether something is over is judged by this one.
#[derive(Clone, Debug, Default)]
pub struct Clock(Arc<Mutex<Shows>>);

#[derive(Clone, Copy, Debug)]
enum Shows {
    /// The machine's time, and this many milliseconds.
    Machine(i64),
    Always(Time),
}

impl Default for Shows {
    fn default() -> Self {
        Self::Machine(0)
    }
}

impl Clock {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    #[must_use]
    pub fn now(&self) -> Time {
        match *self.0.lock().unwrap_or_else(PoisonError::into_inner) {
            Shows::Machine(moved) => Time(Time::from(SystemTime::now()).0.saturating_add(moved)),
            Shows::Always(time) => time,
        }
    }

    /// Moves it on, or back, by milliseconds: one that stands stands there then.
    pub fn move_by(&self, ms: i64) {
        match &mut *self.0.lock().unwrap_or_else(PoisonError::into_inner) {
            Shows::Machine(time) | Shows::Always(Time(time)) => *time = time.saturating_add(ms),
        }
    }

    /// Lets it stand at a moment until it is set again; without one it shows the machine's time.
    pub fn set(&self, at: Option<Time>) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = at.map_or_else(Shows::default, Shows::Always);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_shows_the_machines_time_unless_it_is_moved_or_set() {
        let (clock, machine) = (Clock::new(), || Time::from(SystemTime::now()));
        let shows = |late: i64| {
            let (before, now, after) = (machine().0 + late, clock.now().0, machine().0 + late);
            assert!((before..=after).contains(&now), "{now} is not between {before} and {after}");
        };
        shows(0);
        clock.move_by(3_600_000);
        clock.clone().move_by(-600_000);
        shows(3_000_000);

        let evening: Time = "2026-12-24T18:00:00.000Z".parse().unwrap();
        clock.set(Some(evening));
        assert_eq!(clock.now(), evening);
        clock.move_by(60_000);
        assert_eq!(clock.now().to_string(), "2026-12-24T18:01:00.000Z");
        clock.set(None);
        shows(0);
    }
}

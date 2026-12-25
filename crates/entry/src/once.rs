//! What is good for one time only and ends by itself.

use std::collections::BTreeSet;
use std::sync::{Mutex, MutexGuard, PoisonError};

use tilee_storage::Time;

/// What was used, each until it ends, as nobody could use it after that anyway. Full, it forgets what ends first.
pub(crate) struct Once {
    used: Mutex<BTreeSet<(Time, String)>>,
    most: usize,
}

impl Once {
    pub fn new(most: usize) -> Self {
        Self { used: Mutex::default(), most }
    }

    pub fn is_used(&self, text: &str, ends: Time) -> bool {
        self.used().contains(&(ends, text.to_owned()))
    }

    /// Uses it. False if somebody did already.
    pub(crate) fn use_up(&self, text: &str, ends: Time, now: Time) -> bool {
        let mut used = self.used();
        while used.first().is_some_and(|(ends, _)| *ends <= now) || used.len() >= self.most {
            used.pop_first();
        }
        used.insert((ends, text.to_owned()))
    }

    fn used(&self) -> MutexGuard<'_, BTreeSet<(Time, String)>> {
        self.used.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    const NOW: Time = Time(1_798_099_200_000);
    const MINUTE: Duration = Duration::from_secs(60);

    #[test]
    fn a_thing_is_used_once() {
        let once = Once::new(3);
        assert!(!once.is_used("a", NOW + MINUTE));
        assert!(once.use_up("a", NOW + MINUTE, NOW));
        assert!(once.is_used("a", NOW + MINUTE) && !once.use_up("a", NOW + MINUTE, NOW));
        assert!(once.use_up("b", NOW + MINUTE, NOW));
    }

    #[test]
    fn what_ended_or_takes_too_much_room_is_forgotten() {
        let once = Once::new(3);
        let ends = |minute| NOW + minute * MINUTE;
        assert!((1..=3).all(|minute| once.use_up("a", ends(minute), NOW)));
        assert!(once.use_up("a", ends(4), NOW));
        assert_eq!([1, 2, 3, 4].map(|minute| once.is_used("a", ends(minute))), [false, true, true, true]);
        assert!(once.use_up("a", ends(9), ends(4)));
        assert_eq!(once.used().len(), 1);
    }
}

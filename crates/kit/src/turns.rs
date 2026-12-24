//! One after the other: what is done with one thing, while others wait for nobody.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError, Weak};

use tokio::sync::{Mutex as Place, OwnedMutexGuard};

/// Turns at things that have a name, such as an account. For work that waits in between: what is done in one step of a
/// change needs none.
#[derive(Debug, Default)]
pub struct Turns(Mutex<HashMap<Arc<str>, Weak<Place<()>>>>);

/// Nobody else has a turn at the same thing while this is there.
#[derive(Debug)]
pub struct Turn(#[expect(dead_code, reason = "it is held, not read")] OwnedMutexGuard<()>);

impl Turns {
    /// Waits for those who asked before.
    pub async fn at(&self, name: &Arc<str>) -> Turn {
        let place = {
            let mut places = self.0.lock().unwrap_or_else(PoisonError::into_inner);
            places.retain(|_, place| place.strong_count() > 0);
            let place = places.get(name).and_then(Weak::upgrade).unwrap_or_default();
            places.insert(Arc::clone(name), Arc::downgrade(&place));
            place
        };
        Turn(place.lock_owned().await)
    }
}

#[cfg(test)]
mod tests {
    use futures_util::FutureExt as _;

    use super::*;

    #[tokio::test]
    async fn one_at_a_time_has_a_turn_at_the_same_thing() {
        let turns = Turns::default();
        let [anna, ben] = ["anna", "ben"].map(Arc::from);
        let first = turns.at(&anna).await;
        assert!(turns.at(&ben).now_or_never().is_some());
        let mut second = Box::pin(turns.at(&anna));
        assert!((&mut second).now_or_never().is_none());
        drop(first);
        assert!(second.now_or_never().is_some());
        // Nothing is kept of what nobody waits for.
        drop(turns.at(&ben).await);
        assert_eq!(turns.0.lock().unwrap().len(), 1);
    }
}

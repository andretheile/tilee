use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tokio::sync::watch;
use tokio::time::timeout;

use crate::time::Time;

/// What time it is, for everything the hub decides by the time. It is the machine's, unless a test moved it on.
#[derive(Clone, Debug)]
pub struct Clock(Arc<watch::Sender<i64>>);

/// Whoever waits looks at the time at least this often, as the machine's own may be set, or have slept.
const LOOK: Duration = Duration::from_secs(60);

impl Clock {
    #[must_use]
    pub fn new() -> Self {
        Self(Arc::new(watch::Sender::new(0)))
    }

    #[must_use]
    pub fn now(&self) -> Time {
        let since = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
        Time(i64::try_from(since.as_millis()).unwrap_or(i64::MAX).saturating_add(*self.0.borrow()))
    }

    /// Moves it on, or back, for a test: who waits for a moment that is over then waits no longer.
    pub fn move_by(&self, ms: i64) {
        self.0.send_modify(|moved| *moved = moved.saturating_add(ms));
    }

    /// Waits until this moment; not at all when it is over.
    pub async fn until(&self, at: Time) {
        let mut moved = self.0.subscribe();
        while let Some(left) = u64::try_from(at.0 - self.now().0).ok().filter(|left| *left > 0) {
            // Whether it was moved or the time is up: it looks again.
            let _ = timeout(Duration::from_millis(left).min(LOOK), moved.changed()).await;
        }
    }

    /// Waits this long.
    pub async fn wait(&self, how_long: Duration) {
        self.until(self.now() + how_long).await;
    }
}

impl Default for Clock {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn who_waits_goes_on_when_the_moment_is_there_or_the_clock_is_moved_past_it() {
        let clock = Clock::new();
        let start = clock.now();
        clock.until(start).await;
        clock.wait(Duration::from_millis(20)).await;
        assert!(clock.now() >= start + Duration::from_millis(20));

        let waits = tokio::spawn({
            let clock = clock.clone();
            async move { clock.until(start + Duration::from_secs(3600)).await }
        });
        clock.move_by(3_599_000);
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!waits.is_finished());
        clock.move_by(1_000);
        timeout(Duration::from_secs(10), waits).await.unwrap().unwrap();
        assert!(clock.now() >= start + Duration::from_secs(3600));
    }
}

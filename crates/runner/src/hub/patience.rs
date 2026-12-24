//! How often something is tried again that the hub did not do, and when.

use std::time::Duration;

use super::HubFailure;

/// The longest that the hub's own word for how long to wait is followed. It says a minute at most; something in front of
/// it may say an hour, and would keep a workspace away long after the hub is back.
const LONGEST_ASKED: Duration = Duration::from_secs(60);

/// The time between two tries doubles from `least` to `most`.
#[derive(Clone, Copy, Debug)]
pub struct Patience {
    pub least: Duration,
    pub most: Duration,
    /// After so many tries it is given up.
    pub tries: u32,
}

impl Patience {
    /// For what has to happen, however long it takes.
    pub const ENDLESS: Self = Self { least: Duration::from_secs(1), most: Duration::from_secs(60), tries: u32::MAX };

    /// Does something until the hub has done it, says no for good, or it was tried often enough. `again` hears of every
    /// failure that is followed by another try, and how long until then.
    pub async fn with<T, F: Future<Output = Result<T, HubFailure>>>(self, mut once: impl FnMut() -> F, mut again: impl FnMut(&HubFailure, Duration)) -> Result<T, HubFailure> {
        let mut failed = 0;
        loop {
            match once().await {
                Err(failure) if failure.may_pass() && failed + 1 < self.tries => self.wait(&mut failed, &failure, &mut again).await,
                last => return last,
            }
        }
    }

    /// Does something until the hub has done it, whatever it says.
    pub async fn until_done<T, F: Future<Output = Result<T, HubFailure>>>(self, mut once: impl FnMut() -> F, mut again: impl FnMut(&HubFailure, Duration)) -> T {
        let mut failed = 0;
        loop {
            match once().await {
                Ok(done) => return done,
                Err(failure) => self.wait(&mut failed, &failure, &mut again).await,
            }
        }
    }

    async fn wait(self, failed: &mut u32, failure: &HubFailure, again: &mut impl FnMut(&HubFailure, Duration)) {
        let pause = self.pause(*failed, Some(failure));
        *failed = failed.saturating_add(1);
        again(failure, pause);
        tokio::time::sleep(pause).await;
    }

    /// How long until the next try, after `failed` failures before this one.
    ///
    /// It is drawn from the second half of the time: when the hub starts again, every workspace has lost it in the same
    /// moment, and they would all be back in the same moment too. When the hub said how long to wait, nobody comes
    /// sooner, and those that were told the same are spread over half as long again.
    pub fn pause(self, failed: u32, failure: Option<&HubFailure>) -> Duration {
        let backoff = self.least.saturating_mul(1 << failed.min(30)).min(self.most);
        let asked = failure.and_then(HubFailure::wait).unwrap_or_default().min(LONGEST_ASKED);
        (backoff / 2).max(asked) + (backoff.max(asked) / 2).mul_f64(drawn())
    }
}

/// A number from 0 to 1.
fn drawn() -> f64 {
    let mut bytes = [0; 4];
    // Without one, everybody waits the shorter time.
    let _ = aws_lc_rs::rand::fill(&mut bytes);
    f64::from(u32::from_be_bytes(bytes)) / f64::from(u32::MAX)
}

#[cfg(test)]
mod tests {
    use std::future::ready;

    use tilee_net::StatusCode;

    use super::*;

    const SHORT: Patience = Patience { least: Duration::from_secs(1), most: Duration::from_secs(8), tries: 4 };

    fn busy(wait: Option<u64>) -> HubFailure {
        HubFailure::Refused { asked: String::new(), status: StatusCode::TOO_MANY_REQUESTS, code: String::new(), said: String::new(), wait: wait.map(Duration::from_secs) }
    }

    fn no(status: StatusCode) -> HubFailure {
        HubFailure::Refused { asked: String::new(), status, code: String::new(), said: String::new(), wait: None }
    }

    fn is_within(pause: Duration, from: u64, to: u64) -> bool {
        (Duration::from_millis(from)..=Duration::from_millis(to)).contains(&pause)
    }

    #[test]
    fn the_pauses_grow_and_are_spread() {
        for _ in 0..100 {
            assert!(is_within(SHORT.pause(0, None), 500, 1000));
            assert!(is_within(SHORT.pause(2, None), 2000, 4000));
            assert!(is_within(SHORT.pause(u32::MAX, None), 4000, 8000));
            assert!(is_within(SHORT.pause(0, Some(&busy(Some(30)))), 30_000, 45_000));
            assert!(is_within(SHORT.pause(0, Some(&busy(Some(3600)))), 60_000, 90_000));
            assert!(is_within(SHORT.pause(9, Some(&busy(Some(1)))), 4000, 8000));
        }
        assert_ne!(SHORT.pause(9, None), SHORT.pause(9, None));
    }

    #[tokio::test(start_paused = true)]
    async fn it_ends_with_the_last_try_or_a_no() {
        let tries = async |patience: Patience, status: StatusCode| {
            let (mut tried, mut told) = (0, 0);
            let once = || {
                tried += 1;
                ready(Err::<(), _>(no(status)))
            };
            patience.with(once, |_, _| told += 1).await.unwrap_err();
            (tried, told)
        };
        assert_eq!(tries(SHORT, StatusCode::BAD_GATEWAY).await, (4, 3));
        assert_eq!(tries(SHORT, StatusCode::BAD_REQUEST).await, (1, 0));
        let mut left = 100;
        let done = Patience::ENDLESS.until_done(
            || {
                left -= 1;
                ready(if left == 0 { Ok("done") } else { Err(no(if left % 2 == 0 { StatusCode::NOT_FOUND } else { StatusCode::BAD_GATEWAY })) })
            },
            |_, _| {},
        );
        assert_eq!(done.await, "done");
    }
}

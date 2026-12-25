//! What a trial has otherwise than a real hub: how long things take, how much there may be of them, and what is drawn by
//! chance.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use aws_lc_rs::digest::{SHA256, digest};

use crate::secrets;

/// The hub's own numbers, some of which a trial has changed. A part says its number where it uses it, with a name for the
/// trial; the names are those of `e2e/api/support/trial.ts`. In a real hub every number is what the part says.
#[derive(Clone, Debug, Default)]
pub struct Tuning(Option<Arc<Trial>>);

#[derive(Debug)]
struct Trial {
    every: HashMap<String, Duration>,
    waits: HashMap<String, Duration>,
    most: HashMap<String, u64>,
}

impl Tuning {
    /// A trial's, in which no round comes by itself but those in `every`, and of these none with nothing between.
    #[must_use]
    pub fn trial(every: HashMap<String, Duration>, waits: HashMap<String, Duration>, most: HashMap<String, u64>) -> Self {
        Self(Some(Arc::new(Trial { every, waits, most })))
    }

    /// How long something may take, or waits.
    #[must_use]
    pub fn wait(&self, name: &str, real: Duration) -> Duration {
        self.0.as_ref().and_then(|trial| trial.waits.get(name).copied()).unwrap_or(real)
    }

    /// The most of something.
    #[must_use]
    pub fn most(&self, name: &str, real: u64) -> u64 {
        self.0.as_ref().and_then(|trial| trial.most.get(name).copied()).unwrap_or(real)
    }

    /// A number for the new account that is to have this handle, by chance. `drawn` of them were drawn for it before and
    /// belong to others. A trial draws from the handle, so that a test can name an account before it is made, and after it is
    /// gone.
    #[must_use]
    pub fn account_number(&self, handle: &str, drawn: u32) -> String {
        const LEAST: u64 = 100_000_000_000_000;
        let drawn = match &self.0 {
            Some(_) => digest(&SHA256, format!("{drawn} {handle}").as_bytes()).as_ref().first_chunk().copied().unwrap_or_default(),
            None => secrets::random_bytes(),
        };
        (LEAST + u64::from_be_bytes(drawn) % (9 * LEAST)).to_string()
    }

    /// How often a round comes by itself.
    pub(crate) fn every(&self, name: &str, real: Duration) -> Option<Duration> {
        match &self.0 {
            Some(trial) => trial.every.get(name).copied().filter(|often| !often.is_zero()),
            None => Some(real),
        }
    }
}

#[cfg(test)]
mod tests {
    use tilee_rules::addresses::AccountNumber;

    use super::*;

    #[test]
    fn a_trial_draws_the_number_of_an_account_from_its_handle() {
        let trial = Tuning::trial(HashMap::new(), HashMap::new(), HashMap::new());
        // As e2e/api/support/numbers.ts reckons them.
        assert_eq!([trial.account_number("alice", 0), trial.account_number("alice", 1)], ["812383687037029", "103850539646240"]);
        let real = Tuning::default();
        let (one, other) = (real.account_number("alice", 0), real.account_number("alice", 0));
        assert_ne!(one, other);
        assert!([one, other].iter().all(|number| AccountNumber::try_from(number.as_str()).is_ok()));
    }
}

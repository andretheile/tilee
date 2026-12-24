//! What a trial has otherwise than a real hub: how long things take, and how much there may be of them.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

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
    /// A trial's, in which no round comes by itself but those in `every`.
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

    /// How often a round comes by itself.
    pub(crate) fn every(&self, name: &str, real: Duration) -> Option<Duration> {
        match &self.0 {
            Some(trial) => trial.every.get(name).copied(),
            None => Some(real),
        }
    }
}

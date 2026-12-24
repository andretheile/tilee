//! What the accounts need their workspaces for. Each area says that of what it has, and none is asked by its name.

use std::collections::HashMap;
use std::pin::Pin;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tilee_kit::{Answer, Log, Time};

use crate::Why;

/// Something for which an account needs its workspace.
#[derive(Clone, Debug, PartialEq)]
pub struct Need {
    pub account: Arc<str>,
    pub when: When,
    /// What it is, for whoever runs the server: "a job runs (sync, until 12:30)". It has names and ids that the hub gave,
    /// and nothing that a person wrote.
    pub what: String,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum When {
    /// It goes on there. The workspace is not stopped meanwhile.
    Now,
    /// It waits for the workspace, which is woken for it.
    Waits(Why),
    /// It is to be done there at this time, or as soon as it can after that. The workspace is woken a minute before.
    Due(Time, Why),
    /// A tile is refreshed next at this time, also when the workspace sleeps, though not more often than the server allows.
    Refresh(Time),
    /// The time from which on, until it is over, a tile is refreshed so often that the workspace stays awake for it.
    Window(Time),
}

/// How long before its time the workspace is woken for what is due.
const EARLY: Duration = Duration::from_secs(60);
/// A workspace does not fall asleep for less than this.
pub(crate) const SOON: Duration = Duration::from_secs(5 * 60);

impl Need {
    /// Whether the account uses its workspace for this, or will until then. A refresh is no use of it: it sleeps as soon as
    /// that is over.
    pub(crate) fn is_use(&self, until: Time) -> bool {
        match self.when {
            When::Now | When::Waits(_) => true,
            When::Due(at, _) => at <= until,
            When::Refresh(_) | When::Window(_) => false,
        }
    }

    pub(crate) fn is_open_window(&self, now: Time) -> bool {
        matches!(self.when, When::Window(from) if from <= now)
    }

    /// When a workspace that sleeps since `since` is woken for this, and what for. `every`: it is woken at most this often
    /// for a refresh.
    pub(crate) fn wakes(&self, since: Time, every: Duration) -> Option<(Time, Why)> {
        match self.when {
            When::Now => None,
            When::Waits(why) => Some((since, why)),
            When::Due(at, why) => Some((at - EARLY, why)),
            When::Refresh(at) => Some((at.max(since + every), Why::ScheduledRefresh)),
            When::Window(from) => Some((from, Why::ScheduledRefresh)),
        }
    }
}

type Said = Pin<Box<dyn Future<Output = Answer<Vec<Need>>> + Send>>;
type Says = Arc<dyn Fn(Option<Arc<str>>, Time) -> Said + Send + Sync>;

/// All who say what is needed. Clones are the same ones.
#[derive(Clone)]
pub(crate) struct Needs {
    log: Log,
    says: Arc<Mutex<Vec<Says>>>,
}

/// What was said, of all accounts or of one.
#[derive(Default)]
pub(crate) struct Needed {
    of: HashMap<Arc<str>, Vec<Need>>,
    /// Somebody could not say it.
    is_unsure: bool,
}

impl Needs {
    pub fn new(log: &Log) -> Self {
        Self { log: log.clone(), says: Arc::default() }
    }

    pub fn add<F>(&self, says: impl Fn(Option<Arc<str>>, Time) -> F + Send + Sync + 'static)
    where
        F: Future<Output = Answer<Vec<Need>>> + Send + 'static,
    {
        self.says.lock().unwrap_or_else(PoisonError::into_inner).push(Arc::new(move |only, until| Box::pin(says(only, until))));
    }

    /// What is needed now or until then, by all accounts or by one.
    pub async fn ask(&self, only: Option<&Arc<str>>, until: Time) -> Needed {
        let says = self.says.lock().unwrap_or_else(PoisonError::into_inner).clone();
        let mut needed = Needed::default();
        for says in says {
            match says(only.cloned(), until).await {
                Ok(needs) => needs.into_iter().for_each(|need| needed.of.entry(Arc::clone(&need.account)).or_default().push(need)),
                Err(error) => {
                    self.log.warn("sleep.needs-unknown", &[("error", &error)]);
                    needed.is_unsure = true;
                }
            }
        }
        needed
    }
}

impl Needed {
    pub fn of(&self, account: &str) -> &[Need] {
        self.of.get(account).map_or(&[], Vec::as_slice)
    }

    /// What the account uses its workspace for now or until then, in words. What could not be found out counts as a use.
    pub fn uses(&self, account: &str, until: Time) -> impl Iterator<Item = &str> {
        let unsure = self.is_unsure.then_some("what it is used for cannot be found out now");
        self.of(account).iter().filter(move |need| need.is_use(until)).map(|need| need.what.as_str()).chain(unsure)
    }

    pub fn accounts(&self) -> impl Iterator<Item = &Arc<str>> {
        self.of.keys()
    }
}

#[cfg(test)]
mod tests {
    use tilee_kit::Refusal;

    use super::*;

    #[tokio::test]
    async fn what_cannot_be_found_out_counts_as_a_use() {
        let needs = Needs::new(&Log::new(Box::new(|_| {})));
        let until = "2026-06-01T12:00:00.000Z".parse().unwrap();
        needs.add(move |_, _| async move { Ok(vec![Need { account: "anna".into(), when: When::Now, what: "a run".into() }]) });
        assert_eq!(needs.ask(None, until).await.uses("ben", until).count(), 0);
        needs.add(|_, _| async { Err(Refusal::impossible("the disk is slow")) });
        let needed = needs.ask(None, until).await;
        assert_eq!(needed.uses("anna", until).collect::<Vec<_>>(), ["a run", "what it is used for cannot be found out now"]);
        assert_eq!(needed.uses("ben", until).count(), 1);
    }

    #[test]
    fn a_workspace_is_woken_for_what_waits_and_in_time_for_what_is_due() {
        let time = |text: &str| format!("2026-06-01T{text}:00.000Z").parse::<Time>().unwrap();
        let (slept, every) = (time("12:00"), Duration::from_secs(60 * 60));
        let wakes = |when| Need { account: "anna".into(), when, what: String::new() }.wakes(slept, every);
        assert_eq!(wakes(When::Now), None);
        assert_eq!(wakes(When::Waits(Why::Chat)), Some((slept, Why::Chat)));
        assert_eq!(wakes(When::Due(time("14:00"), Why::Routine)), Some((time("13:59"), Why::Routine)));
        assert_eq!(wakes(When::Refresh(time("12:10"))), Some((time("13:00"), Why::ScheduledRefresh)), "at most every hour");
        assert_eq!(wakes(When::Refresh(time("15:00"))), Some((time("15:00"), Why::ScheduledRefresh)));
        assert_eq!(wakes(When::Window(time("12:10"))), Some((time("12:10"), Why::ScheduledRefresh)));
    }
}

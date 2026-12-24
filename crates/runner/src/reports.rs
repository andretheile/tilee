//! What the hub keeps a copy of: each part of it goes up when it has changed.
//!
//! The parts go one after another, in the order in which the hub needs them. When the hub is away, or busy, all wait and are
//! sent again; one that the hub takes no more of for now waits alone, because the hub counts each by itself.

use std::collections::BTreeMap;
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use futures_util::FutureExt as _;
use futures_util::future::BoxFuture;
use serde::de::IgnoredAny;
use serde_json::Value;
use tilee_log::Log;
use tilee_net::StatusCode;
use tokio::sync::watch;
use tokio::time::Instant;

use crate::hub::{Hub, HubFailure, Patience};
use crate::triggers::{Answer, Kinds};

const AGAIN: Patience = Patience { least: Duration::from_secs(1), most: Duration::from_secs(60), tries: u32::MAX };

/// What there is to report, in the order in which it is sent.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Kind {
    Secrets,
}

impl Kind {
    const fn name(self) -> &'static str {
        match self {
            Self::Secrets => "secrets",
        }
    }
}

/// How one of them is sent.
pub trait Report: Send {
    /// Sends it when the hub does not have it as it is now, and says whether it did. `anew`: the hub may have lost what it
    /// had.
    fn send<'a>(&'a mut self, hub: &'a Hub, anew: bool) -> BoxFuture<'a, Result<bool, HubFailure>>;
}

/// One that is a single piece at a path of its own.
pub struct Whole<F> {
    path: &'static str,
    is_now: F,
    sent: Option<Value>,
}

impl<F: Fn() -> Value + Send> Whole<F> {
    pub fn new(path: &'static str, is_now: F) -> Self {
        Self { path, is_now, sent: None }
    }
}

impl<F: Fn() -> Value + Send> Report for Whole<F> {
    fn send<'a>(&'a mut self, hub: &'a Hub, anew: bool) -> BoxFuture<'a, Result<bool, HubFailure>> {
        let now = (self.is_now)();
        async move {
            if !anew && self.sent.as_ref() == Some(&now) {
                return Ok(false);
            }
            hub.put(self.path, &now).await?;
            self.sent = Some(now);
            Ok(true)
        }
        .boxed()
    }
}

/// What is to be reported. Every part of the runner that has something says here that it changed. A copy of it is the same one.
#[derive(Clone)]
pub struct Reports {
    state: Arc<watch::Sender<State>>,
    log: Log,
}

#[derive(Default)]
struct State {
    /// How many times everything was due again.
    round: u64,
    /// What is to be sent, and whether the hub may have lost what it had of it.
    due: BTreeMap<Kind, bool>,
    sending: Option<Kind>,
    /// What did not go up the last time it was sent, and why.
    failed: BTreeMap<Kind, String>,
}

impl Reports {
    pub fn new(log: Log) -> Self {
        Self { state: Arc::new(watch::Sender::new(State::default())), log }
    }

    pub fn changed(&self, kind: Kind) {
        self.state.send_modify(|state| {
            state.due.entry(kind).or_insert(false);
        });
    }

    /// Everything is sent again at once: the hub may have started anew, from an older copy of what it keeps.
    pub fn anew(&self, kinds: impl IntoIterator<Item = Kind>) {
        self.state.send_modify(|state| {
            state.round += 1;
            state.failed.clear();
            state.due.extend(kinds.into_iter().map(|kind| (kind, true)));
        });
    }

    /// Waits until everything that is due has gone up or failed to, and says what failed.
    async fn settled(&self) -> Result<(), String> {
        let mut state = self.state.subscribe();
        let is_settled = |state: &State| state.sending.is_none() && state.due.keys().all(|kind| state.failed.contains_key(kind));
        let Ok(state) = state.wait_for(is_settled).await else { return Ok(()) };
        let failed: Vec<_> = state.failed.iter().map(|(kind, why)| format!("{}: {why}", kind.name())).collect();
        if failed.is_empty() { Ok(()) } else { Err(failed.join("; ")) }
    }
}

/// All reports, and the one who sends them.
pub struct Reporter {
    reports: Reports,
    hub: Hub,
    how: BTreeMap<Kind, Box<dyn Report>>,
}

impl Reporter {
    pub fn new(reports: Reports, hub: Hub) -> Self {
        Self { reports, hub, how: BTreeMap::new() }
    }

    pub fn add(&mut self, kind: Kind, report: impl Report + 'static) {
        self.how.insert(kind, Box::new(report));
    }

    /// What the hub asks of them: `sync`, all of them again, answered once they are there.
    pub fn answer(&self, kinds: &mut Kinds) {
        let (reports, all) = (self.reports.clone(), self.kinds());
        kinds.add("sync", move |_: IgnoredAny| {
            let reports = reports.clone();
            reports.anew(all.clone());
            async move { reports.settled().await.map_or_else(Answer::failed, |()| Answer::yes()) }
        });
    }

    pub fn kinds(&self) -> Vec<Kind> {
        self.how.keys().copied().collect()
    }

    /// Sends what is due, for as long as this is held.
    pub async fn send(mut self) -> Infallible {
        let Reports { state: shared, log } = self.reports.clone();
        let mut state = shared.subscribe();
        let mut failures = 0;
        // What the hub takes no more of until then.
        let mut held = BTreeMap::<Kind, Instant>::new();
        let mut round = 0;
        loop {
            let next = {
                let state = state.borrow_and_update();
                if state.round != round {
                    (round, failures) = (state.round, 0);
                    held.clear();
                }
                held.retain(|_, until| *until > Instant::now());
                state.due.iter().find(|(kind, _)| !held.contains_key(kind)).map(|(&kind, &anew)| (kind, anew))
            };
            let Some((kind, anew)) = next else {
                let first = held.values().min().copied();
                let _ = tokio::time::timeout_at(first.unwrap_or_else(|| Instant::now() + Duration::from_secs(24 * 60 * 60)), state.changed()).await;
                continue;
            };
            shared.send_modify(|state| {
                state.due.remove(&kind);
                state.sending = Some(kind);
            });
            let sent = match self.how.get_mut(&kind) {
                Some(report) => report.send(&self.hub, anew).await,
                None => Ok(false),
            };
            let failure = sent.as_ref().err();
            let name = kind.name();
            shared.send_modify(|state| {
                state.sending = None;
                state.failed.remove(&kind);
                let Some(failure) = failure else { return };
                state.failed.insert(kind, failure.to_string());
                if failure.may_pass() {
                    *state.due.entry(kind).or_default() |= anew;
                }
                // When the hub is away, nothing else goes up either.
                if failure.may_pass() && !is_for_it_alone(failure) {
                    let due: Vec<_> = state.due.keys().copied().collect();
                    state.failed.extend(due.into_iter().map(|kind| (kind, failure.to_string())));
                }
            });
            let Some(failure) = failure else {
                failures = 0;
                if sent.is_ok_and(|sent| sent) {
                    log.info(&format!("upload.{name}"), &[]);
                }
                continue;
            };
            if !failure.may_pass() {
                // The same again would be refused again. The next change is sent.
                log.warn("upload.rejected", &[("kind", &name), ("error", failure)]);
            } else if is_for_it_alone(failure) {
                let pause = AGAIN.pause(0, Some(failure));
                log.warn("upload.held", &[("kind", &name), ("error", failure), ("retryInMs", &pause.as_millis())]);
                held.insert(kind, Instant::now() + pause);
            } else {
                let pause = AGAIN.pause(failures, Some(failure));
                failures = failures.saturating_add(1);
                log.warn("upload.failed", &[("kind", &name), ("error", failure), ("retryInMs", &pause.as_millis())]);
                let _ = tokio::time::timeout(pause, state.wait_for(|state| state.round != round)).await;
            }
        }
    }
}

/// Whether the hub takes no more of this kind for now, and said when it does.
fn is_for_it_alone(failure: &HubFailure) -> bool {
    matches!(failure, HubFailure::Refused { status: StatusCode::TOO_MANY_REQUESTS, wait: Some(_), .. })
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use serde_json::json;
    use tilee_stand_ins::{Reply, Web};
    use tokio::task::AbortHandle;

    use super::*;

    /// Reports of one thing, which the hub answers as `answers` say, and then with yes.
    async fn reported(answers: Vec<Reply>) -> (Web, Reports, Arc<Mutex<Value>>, AbortHandle) {
        let answers = Arc::new(Mutex::new(answers.into_iter()));
        let (web, hub) = crate::hub::tests::hub(move |_| std::future::ready(answers.lock().unwrap().next().unwrap_or_else(|| Reply::ok("{}")))).await;
        let reports = Reports::new(Log::new(Box::new(drop)));
        let is_now = Arc::new(Mutex::new(json!(1)));
        let mut reporter = Reporter::new(reports.clone(), hub);
        let shown = Arc::clone(&is_now);
        reporter.add(Kind::Secrets, Whole::new("/x", move || shown.lock().unwrap().clone()));
        (web, reports, is_now, tokio::spawn(reporter.send()).abort_handle())
    }

    fn sent(web: &Web) -> Vec<String> {
        web.asked().iter().map(|asked| String::from_utf8(asked.body.clone()).unwrap()).collect()
    }

    #[tokio::test]
    async fn what_changed_goes_up_and_after_a_connect_all_of_it() {
        let (web, reports, is_now, _sending) = reported(Vec::new()).await;
        reports.anew([Kind::Secrets]);
        reports.settled().await.unwrap();
        reports.changed(Kind::Secrets);
        reports.settled().await.unwrap();
        assert_eq!(sent(&web), ["1"], "the same is not sent again");
        *is_now.lock().unwrap() = json!(2);
        reports.changed(Kind::Secrets);
        reports.settled().await.unwrap();
        reports.anew([Kind::Secrets]);
        reports.settled().await.unwrap();
        assert_eq!(sent(&web), ["1", "2", "2"]);
    }

    #[tokio::test]
    async fn a_failure_is_said_and_tried_again() {
        let (web, reports, _is_now, _sending) = reported(vec![Reply::status(500), Reply::status(400), Reply::status(429).with("retry-after", "3600")]).await;
        reports.changed(Kind::Secrets);
        assert_eq!(reports.settled().await.unwrap_err(), "secrets: PUT /x answered 500");
        assert!(reports.state.borrow().due.contains_key(&Kind::Secrets));
        // The hub is there again, and refuses this for good.
        reports.anew([Kind::Secrets]);
        assert_eq!(reports.settled().await.unwrap_err(), "secrets: PUT /x answered 400");
        assert!(reports.state.borrow().due.is_empty());
        reports.changed(Kind::Secrets);
        reports.state.subscribe().wait_for(|state| state.failed.get(&Kind::Secrets).is_some_and(|why| why.contains("429"))).await.unwrap();
        assert_eq!(sent(&web).len(), 3);
        reports.anew([Kind::Secrets]);
        reports.settled().await.unwrap();
        assert_eq!(sent(&web).len(), 4);
    }

    #[tokio::test]
    async fn it_is_sent_again_by_itself() {
        let (web, reports, _is_now, _sending) = reported(vec![Reply::status(503)]).await;
        reports.changed(Kind::Secrets);
        reports.state.subscribe().wait_for(|state| state.sending.is_none() && state.due.is_empty()).await.unwrap();
        assert_eq!((sent(&web).len(), reports.settled().await), (2, Ok(())));
    }
}

//! What the hub does without being asked, or after it answered: tasks, and rounds that come again and again.

use std::collections::HashMap;
use std::pin::Pin;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tilee_log::Log;
use tokio::runtime::Handle;
use tokio::sync::{Notify, Semaphore, watch};
use tokio::time::{MissedTickBehavior, interval};

use crate::Tuning;
use crate::refusal::{Answer, Refusal};

type Rounds = Arc<dyn Fn() -> Pin<Box<dyn Future<Output = Answer<()>> + Send>> + Send + Sync>;

/// All of the hub's own work. Clones are the same one.
#[derive(Clone)]
pub struct Work(Arc<Inner>);

struct Inner {
    /// Where all of it is done, also what is begun on another thread, such as that of a change.
    runtime: Handle,
    tuning: Tuning,
    log: Log,
    /// How many tasks go on that wait for nobody and no time.
    going: watch::Sender<usize>,
    /// Whether all are there whom it may need.
    begins: watch::Sender<bool>,
    /// Told once, at the end.
    ends: watch::Sender<bool>,
    rounds: Mutex<HashMap<&'static str, Round>>,
}

impl Work {
    /// Of the async runtime in which this is called. There has to be one.
    #[must_use]
    pub fn new(tuning: Tuning, log: Log) -> Self {
        let (begins, ends) = (watch::Sender::new(true), watch::Sender::new(false));
        Self(Arc::new(Inner { runtime: Handle::current(), tuning, log, going: watch::Sender::new(0), begins, ends, rounds: Mutex::default() }))
    }

    /// Whether what is there to do goes on, or waits until it may.
    pub(crate) fn may_go(&self, may: bool) {
        self.0.begins.send_replace(may);
    }

    /// Does something beside the request that wants it, whose answer does not wait for it. It counts as going on until it
    /// is over ([`Self::settled`]). When the hub ends, so does it. It can be begun from a step too, once that is kept.
    pub fn begin(&self, what: impl Future<Output = ()> + Send + 'static) {
        let going = self.going();
        self.stay(async move {
            what.await;
            drop(going);
        });
    }

    /// Something that goes on for as long as the hub does, and mostly waits. What it does in between counts as going on
    /// only while it holds a [`Going`].
    pub fn stay(&self, what: impl Future<Output = ()> + Send + 'static) {
        let (mut begins, mut ends) = (self.0.begins.subscribe(), self.0.ends.subscribe());
        self.0.runtime.spawn(async move {
            let goes = async {
                _ = begins.wait_for(|may| *may).await;
                what.await;
            };
            tokio::select! {
                // What the end of one thing causes in another is not done any more.
                biased;
                _ = ends.wait_for(|ended| *ended) => {}
                () = goes => {}
            }
        });
    }

    /// Something goes on until this is dropped.
    #[must_use]
    pub fn going(&self) -> Going {
        self.0.going.send_modify(|going| *going += 1);
        Going(Arc::clone(&self.0))
    }

    /// Does `work` every so often, the first time after that long. When a round fails, the log says so and the next one
    /// comes at its time. There are never two at once.
    pub fn every<F>(&self, name: &'static str, often: Duration, work: impl Fn() -> F + Send + Sync + 'static) -> Round
    where
        F: Future<Output = Answer<()>> + Send + 'static,
    {
        let round = Round { name, work: Arc::new(move || Box::pin(work())), asked: Arc::default(), wake: Arc::default(), of: self.clone() };
        self.0.rounds.lock().unwrap_or_else(PoisonError::into_inner).insert(name, round.clone());
        self.stay(round.clone().go(self.0.tuning.every(name, often)));
        round
    }

    /// Does things that wait in a table, `places` of them at once. A round has `next` take as many as there is room for,
    /// those that are due and nobody does yet, and `each` does one. When one is over there is a round again, and so
    /// whoever adds something only asks for a round [`Round::soon`].
    pub fn queue<T, N, F>(
        &self,
        name: &'static str,
        often: Duration,
        places: usize,
        next: impl Fn(usize) -> N + Send + Sync + 'static,
        each: impl Fn(T) -> F + Send + Sync + 'static,
    ) -> Round
    where
        T: Send + 'static,
        N: Future<Output = Answer<Vec<T>>> + Send + 'static,
        F: Future<Output = ()> + Send + 'static,
    {
        let (of, each, free) = (self.clone(), Arc::new(each), Arc::new(Semaphore::new(places)));
        self.every(name, often, move || {
            let (of, each, free) = (of.clone(), Arc::clone(&each), Arc::clone(&free));
            // Only a round fills places, and there is one at a time.
            let places = free.available_permits();
            let next = (places > 0).then(|| next(places));
            async move {
                let Some(next) = next else { return Ok(()) };
                for one in next.await? {
                    let place = Arc::clone(&free).try_acquire_owned();
                    let (work, again) = (each(one), of.clone());
                    of.begin(async move {
                        work.await;
                        drop(place);
                        again.soon(name);
                    });
                }
                Ok(())
            }
        })
    }

    /// One round of the work with this name, which is over when this returns; `false` when there is none.
    pub async fn round(&self, name: &str) -> bool {
        match self.named(name) {
            Some(round) => {
                round.now().await;
                true
            }
            None => false,
        }
    }

    /// The names of all there are.
    #[must_use]
    pub fn rounds(&self) -> Vec<&'static str> {
        self.0.rounds.lock().unwrap_or_else(PoisonError::into_inner).keys().copied().collect()
    }

    /// One of the work with this name, without waiting for it ([`Round::soon`]). So whoever does the work can ask for more of it.
    pub fn soon(&self, name: &str) {
        if let Some(round) = self.named(name) {
            round.soon();
        }
    }

    fn named(&self, name: &str) -> Option<Round> {
        self.0.rounds.lock().unwrap_or_else(PoisonError::into_inner).get(name).cloned()
    }

    /// Waits until nothing goes on, which is so too when all of it ended.
    pub async fn settled(&self) {
        let (mut going, mut ends) = (self.0.going.subscribe(), self.0.ends.subscribe());
        tokio::select! {
            _ = going.wait_for(|going| *going == 0) => {}
            _ = ends.wait_for(|ended| *ended) => {}
        }
    }

    /// Ends all of it, at whatever it waits for, and waits until it is over. Nothing of what it was done with is kept.
    pub async fn end(&self) {
        self.0.ends.send_replace(true);
        let rounds = std::mem::take(&mut *self.0.rounds.lock().unwrap_or_else(PoisonError::into_inner));
        drop(rounds);
        // Each task has a receiver, which goes after all else that it has.
        self.0.ends.closed().await;
    }
}

pub struct Going(Arc<Inner>);

impl Drop for Going {
    fn drop(&mut self) {
        self.0.going.send_modify(|going| *going -= 1);
    }
}

/// Does what takes the processor or the disk for a while beside the threads that answer.
pub async fn aside<T: Send + 'static>(work: impl FnOnce() -> Answer<T> + Send + 'static) -> Answer<T> {
    tokio::task::spawn_blocking(work).await.unwrap_or_else(|error| Err(Refusal::broken(error)))
}

/// Work that is done again and again.
#[derive(Clone)]
pub struct Round {
    name: &'static str,
    work: Rounds,
    asked: Arc<watch::Sender<Asked>>,
    wake: Arc<Notify>,
    of: Work,
}

/// The rounds that were asked for.
#[derive(Default)]
struct Asked {
    count: u64,
    /// Up to which of them all are over.
    over: u64,
    /// While there are some for which none has begun.
    going: Option<Going>,
}

impl Round {
    /// Makes one besides those that come by themselves, when there is something to do. It begins after this was called,
    /// so it finds what is there now; those who ask while one goes on share the next. It is over when this returns.
    pub async fn now(&self) {
        let mut asked = self.asked.subscribe();
        let mine = self.soon();
        let _ = asked.wait_for(|asked| asked.over >= mine).await;
    }

    /// The same, without waiting for it. It counts as going on from now ([`Work::settled`]).
    pub fn soon(&self) -> u64 {
        let mut mine = 0;
        self.asked.send_modify(|asked| {
            asked.count += 1;
            mine = asked.count;
            asked.going.get_or_insert_with(|| self.of.going());
        });
        self.wake.notify_one();
        mine
    }

    async fn go(self, often: Option<Duration>) {
        let mut times = often.map(|often| {
            let mut times = interval(often);
            times.set_missed_tick_behavior(MissedTickBehavior::Delay);
            times.reset();
            times
        });
        loop {
            let tick = async {
                match &mut times {
                    Some(times) => _ = times.tick().await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                () = tick => {}
                () = self.wake.notified() => {}
            }
            let (mut mine, mut going) = (0, None);
            self.asked.send_modify(|asked| (mine, going) = (asked.count, asked.going.take()));
            let going = going.unwrap_or_else(|| self.of.going());
            // A round that panics is one that failed: it has a task of its own.
            let done = tokio::spawn((self.work)()).await;
            let fault = match done {
                Ok(Ok(())) => None,
                Ok(Err(refusal)) => Some(refusal.to_string()),
                Err(error) => Some(error.to_string()),
            };
            if let Some(fault) = fault {
                self.of.0.log.warn(&format!("{}-failed", self.name), &[("error", &fault)]);
            }
            self.asked.send_modify(|asked| asked.over = mine);
            drop(going);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use tokio::time::{Instant, sleep};

    use super::*;
    use crate::Refusal;

    fn work(tuning: Tuning) -> (Work, Arc<Mutex<Vec<String>>>) {
        let lines = Arc::new(Mutex::new(Vec::new()));
        let log = Log::new(Box::new({
            let lines = Arc::clone(&lines);
            move |line| lines.lock().unwrap().push(line)
        }));
        (Work::new(tuning, log), lines)
    }

    #[tokio::test(start_paused = true)]
    async fn a_round_comes_at_its_time_and_a_fault_ends_only_the_round() {
        let (work, lines) = work(Tuning::default());
        let count = Arc::new(AtomicUsize::new(0));
        let counted = Arc::clone(&count);
        work.every("looks", Duration::from_secs(60), move || {
            let n = counted.fetch_add(1, Ordering::SeqCst);
            async move {
                assert!(n != 1, "made up by this test");
                if n == 0 { Err(Refusal::conflict("busy", "not now")) } else { Ok(()) }
            }
        });
        sleep(Duration::from_secs(59)).await;
        assert_eq!(count.load(Ordering::SeqCst), 0);
        sleep(Duration::from_secs(122)).await;
        assert_eq!(count.load(Ordering::SeqCst), 3);
        let lines = lines.lock().unwrap();
        assert!(lines[0].contains("looks-failed") && lines[0].contains("busy: not now"), "{lines:?}");
        assert_eq!(lines.len(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn who_asks_gets_a_round_that_begins_after_that_and_shares_it() {
        let (work, _) = work(Tuning::trial(HashMap::new(), HashMap::new(), HashMap::new()));
        let count = Arc::new(AtomicUsize::new(0));
        let counted = Arc::clone(&count);
        let round = work.every("sweeps", Duration::from_secs(1), move || {
            counted.fetch_add(1, Ordering::SeqCst);
            sleep(Duration::from_secs(10)).then_ok()
        });
        sleep(Duration::from_secs(5)).await;
        assert_eq!(count.load(Ordering::SeqCst), 0, "in a trial none comes by itself");
        let began = Instant::now();
        let first = tokio::spawn({
            let round = round.clone();
            async move { round.now().await }
        });
        sleep(Duration::from_secs(1)).await;
        // The one that goes on began before these asked.
        tokio::join!(round.now(), round.now(), async { assert!(work.round("sweeps").await) });
        assert_eq!((began.elapsed().as_secs(), count.load(Ordering::SeqCst)), (20, 2));
        first.await.unwrap();
        assert!(!work.round("nothing").await);
        // Also from where there is no task, such as a step that was kept.
        std::thread::spawn(move || round.soon()).join().unwrap();
        work.settled().await;
        assert_eq!(count.load(Ordering::SeqCst), 3);
    }

    #[tokio::test(start_paused = true)]
    async fn a_queue_does_so_many_at_once() {
        let (work, _) = work(Tuning::default());
        let waiting = Arc::new(Mutex::new((1..=5).collect::<Vec<u64>>()));
        let (takes, began, over) = (Arc::clone(&waiting), Instant::now(), Arc::new(Mutex::new(Vec::new())));
        let done = Arc::clone(&over);
        let next = move |places: usize| {
            let mut waiting = takes.lock().unwrap();
            let some = places.min(waiting.len());
            std::future::ready(Ok(waiting.drain(..some).collect()))
        };
        let queue = work.queue("sends", Duration::from_secs(60), 2, next, move |seconds| {
            let done = Arc::clone(&done);
            async move {
                sleep(Duration::from_secs(seconds)).await;
                done.lock().unwrap().push((seconds, began.elapsed().as_secs()));
            }
        });
        queue.soon();
        work.settled().await;
        assert_eq!(*over.lock().unwrap(), [(1, 1), (2, 2), (3, 4), (4, 6), (5, 9)]);
        waiting.lock().unwrap().push(1);
        sleep(Duration::from_secs(60)).await;
        assert_eq!(over.lock().unwrap().len(), 6);
    }

    #[tokio::test]
    async fn once_it_ends_nothing_is_left_of_it() {
        let (work, _) = work(Tuning::default());
        let (inner, kept) = (Arc::downgrade(&work.0), Arc::new(()));
        let held = Arc::clone(&kept);
        let next = |_| std::future::ready(Ok(vec![()]));
        let queue = work.queue("sends", Duration::from_secs(60), 2, next, move |()| {
            let held = Arc::clone(&held);
            async move {
                sleep(Duration::from_secs(60)).await;
                drop(held);
            }
        });
        queue.now().await;
        assert!(Arc::strong_count(&kept) > 2);
        drop(queue);
        work.end().await;
        assert_eq!(Arc::strong_count(&kept), 1, "a hub that starts now finds nothing of this one going on");
        drop(work);
        assert_eq!(inner.strong_count(), 0);
    }

    #[tokio::test]
    async fn it_begins_from_any_thread() {
        let (work, _) = work(Tuning::default());
        let (tells, told) = tokio::sync::oneshot::channel();
        let begins = work.clone();
        std::thread::spawn(move || begins.begin(async move { tells.send(()).unwrap() }));
        told.await.unwrap();
        work.settled().await;
    }

    trait ThenOk: Future<Output = ()> + Sized {
        async fn then_ok(self) -> Answer<()> {
            self.await;
            Ok(())
        }
    }
    impl<F: Future<Output = ()>> ThenOk for F {}

    #[tokio::test(start_paused = true)]
    async fn settled_waits_for_what_goes_on_and_the_end_for_nothing() {
        let (work, _) = work(Tuning::default());
        let began = Instant::now();
        work.stay(std::future::pending());
        work.settled().await;
        work.begin(sleep(Duration::from_secs(3)));
        work.settled().await;
        assert_eq!(began.elapsed().as_secs(), 3);
        // As from the thread of a change.
        let elsewhere = work.clone();
        std::thread::spawn(move || elsewhere.begin(async { sleep(Duration::from_secs(2)).await })).join().unwrap();
        work.settled().await;
        assert_eq!(began.elapsed().as_secs(), 5);
        work.begin(std::future::pending());
        work.end().await;
        work.settled().await;
        assert_eq!(began.elapsed().as_secs(), 5);
    }
}

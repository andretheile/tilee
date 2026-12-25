use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crate::error::Error;

type Work<S> = Box<dyn FnOnce(&mut S) + Send>;
/// Hears of each thing that was done how long it waited for its turn, and how long it then took.
pub type Watch = Arc<dyn Fn(Duration, Duration) + Send + Sync>;

enum Job<S> {
    /// Asked for at this moment.
    Do(Work<S>, Instant),
    End,
}

/// A thread that has something of its own, and does one thing after the other with it.
pub struct Worker<S> {
    jobs: Sender<Job<S>>,
    thread: Mutex<Option<JoinHandle<()>>>,
    watch: Arc<OnceLock<Watch>>,
}

impl<S: Send + 'static> Worker<S> {
    /// `broken` sees to what it has when it broke off in the middle of something, whose changes to a file are
    /// rolled back.
    pub fn start(mut own: S, broken: impl Fn(&mut S) + Send + 'static) -> Self {
        let (jobs, next) = mpsc::channel::<Job<S>>();
        let watch = Arc::new(OnceLock::<Watch>::new());
        let watched = Arc::clone(&watch);
        let thread = thread::spawn(move || {
            while let Ok(Job::Do(work, asked)) = next.recv() {
                let begins = Instant::now();
                if catch_unwind(AssertUnwindSafe(|| work(&mut own))).is_err() {
                    broken(&mut own);
                }
                if let Some(watch) = watched.get() {
                    watch(begins.duration_since(asked), begins.elapsed());
                }
            }
        });
        Self { jobs, thread: Mutex::new(Some(thread)), watch }
    }

    /// Has `watch` hear of all that is done from now on. There is one watch, the first.
    pub fn watched(&self, watch: Watch) {
        _ = self.watch.set(watch);
    }

    /// Has it do `work` once it did all it was given before. After the end it is dropped.
    pub fn give(&self, work: impl FnOnce(&mut S) + Send + 'static) {
        let _ = self.jobs.send(Job::Do(Box::new(work), Instant::now()));
    }

    /// Lets it end once it did all it was given.
    pub fn end(&self) {
        let _ = self.jobs.send(Job::End);
    }

    /// Waits until it has ended, and what it has is closed.
    pub fn ended(&self) {
        if let Some(thread) = self.thread.lock().unwrap_or_else(PoisonError::into_inner).take() {
            let _ = thread.join();
        }
    }
}

/// What takes an answer.
pub type Done<T, E> = Box<dyn FnOnce(Result<T, E>) + Send>;

/// Where an answer goes, exactly once: what is dropped unanswered has an error for an answer.
pub struct Reply<T, E: From<Error> = Error>(Option<Done<T, E>>);

impl<T, E: From<Error>> Reply<T, E> {
    pub fn new(done: impl FnOnce(Result<T, E>) + Send + 'static) -> Self {
        Self(Some(Box::new(done)))
    }

    pub fn with(mut self, answer: Result<T, E>) {
        if let Some(done) = self.0.take() {
            done(answer);
        }
    }
}

impl<T, E: From<Error>> Drop for Reply<T, E> {
    fn drop(&mut self) {
        if let Some(done) = self.0.take() {
            done(Err(if thread::panicking() { Error::Panicked } else { Error::Closed }.into()));
        }
    }
}

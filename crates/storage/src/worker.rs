use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::mpsc::{self, Sender};
use std::sync::{Mutex, PoisonError};
use std::thread::{self, JoinHandle};

use crate::error::Error;

type Work<S> = Box<dyn FnOnce(&mut S) + Send>;

enum Job<S> {
    Do(Work<S>),
    End,
}

/// A thread that has something of its own, and does one thing after the other with it.
pub struct Worker<S> {
    jobs: Sender<Job<S>>,
    thread: Mutex<Option<JoinHandle<()>>>,
}

impl<S: Send + 'static> Worker<S> {
    /// `broken` sees to what it has when it broke off in the middle of something, whose changes to a file are
    /// rolled back.
    pub fn start(mut own: S, broken: impl Fn(&mut S) + Send + 'static) -> Self {
        let (jobs, next) = mpsc::channel::<Job<S>>();
        let thread = thread::spawn(move || {
            while let Ok(Job::Do(work)) = next.recv() {
                if catch_unwind(AssertUnwindSafe(|| work(&mut own))).is_err() {
                    broken(&mut own);
                }
            }
        });
        Self { jobs, thread: Mutex::new(Some(thread)) }
    }

    /// Has it do `work` once it did all it was given before. After the end it is dropped.
    pub fn give(&self, work: impl FnOnce(&mut S) + Send + 'static) {
        let _ = self.jobs.send(Job::Do(Box::new(work)));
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

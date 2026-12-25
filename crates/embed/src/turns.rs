//! One request at a time. The others wait in their order, searches before texts that may be found.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tokio::sync::oneshot;

use crate::Task;

/// The most that wait.
pub const MOST: usize = 32;

#[derive(Clone, Default)]
pub struct Turns(Arc<Mutex<Line>>);

#[derive(Default)]
struct Line {
    is_taken: bool,
    searches: VecDeque<oneshot::Sender<Turn>>,
    texts: VecDeque<oneshot::Sender<Turn>>,
}

/// It is somebody's turn for as long as they have this.
pub struct Turn(Turns);

/// So many wait already that nobody else may.
#[derive(Debug, PartialEq, Eq)]
pub struct Full;

impl Turns {
    /// Waits for a turn. Whoever stops waiting leaves the line.
    pub async fn turn(&self, task: Task) -> Result<Turn, Full> {
        let called = {
            let mut line = self.line();
            line.searches.retain(|waits| !waits.is_closed());
            line.texts.retain(|waits| !waits.is_closed());
            if !line.is_taken {
                line.is_taken = true;
                return Ok(Turn(self.clone()));
            }
            if line.searches.len() + line.texts.len() >= MOST {
                return Err(Full);
            }
            let (call, called) = oneshot::channel();
            match task {
                Task::Query => line.searches.push_back(call),
                Task::Document => line.texts.push_back(call),
            }
            called
        };
        // The line calls everybody in it, as whoever has the turn gives it on.
        called.await.map_err(|_| Full)
    }

    fn line(&self) -> MutexGuard<'_, Line> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        let next = {
            let mut line = self.0.line();
            let next = line.searches.pop_front().or_else(|| line.texts.pop_front());
            line.is_taken = next.is_some();
            next
        };
        if let Some(next) = next {
            // To somebody who has gone it does not get, and is given on from here.
            drop(next.send(Self(self.0.clone())));
        }
    }
}

#[cfg(test)]
mod tests {
    use std::pin::pin;
    use std::task::{Context, Poll, Waker};

    use super::*;

    fn now<F: Future>(waits: std::pin::Pin<&mut F>) -> Option<F::Output> {
        match waits.poll(&mut Context::from_waker(Waker::noop())) {
            Poll::Ready(turn) => Some(turn),
            Poll::Pending => None,
        }
    }

    #[test]
    fn searches_go_before_texts() {
        let turns = Turns::default();
        let first = now(pin!(turns.turn(Task::Document))).unwrap().unwrap();
        let (mut text, mut search) = (Box::pin(turns.turn(Task::Document)), Box::pin(turns.turn(Task::Query)));
        assert!(now(text.as_mut()).is_none() && now(search.as_mut()).is_none());
        drop(first);
        assert!(now(text.as_mut()).is_none());
        let second = now(search.as_mut()).unwrap().unwrap();
        assert!(now(text.as_mut()).is_none());
        drop(second);
        assert!(now(text.as_mut()).unwrap().is_ok());
    }

    #[test]
    fn who_has_gone_holds_up_nobody_and_takes_no_place() {
        let turns = Turns::default();
        let first = now(pin!(turns.turn(Task::Query))).unwrap().unwrap();
        let mut waiting: Vec<_> = (0..MOST).map(|_| Box::pin(turns.turn(Task::Document))).collect();
        assert!(waiting.iter_mut().all(|waits| now(waits.as_mut()).is_none()));
        assert_eq!(now(pin!(turns.turn(Task::Query))).unwrap().err(), Some(Full));
        waiting.truncate(1);
        let mut last = Box::pin(turns.turn(Task::Document));
        assert!(now(last.as_mut()).is_none());
        waiting.clear();
        drop(first);
        assert!(now(last.as_mut()).unwrap().is_ok());
        drop(last);
        assert!(now(pin!(turns.turn(Task::Document))).unwrap().is_ok());
    }
}

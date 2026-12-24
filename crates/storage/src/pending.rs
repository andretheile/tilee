use std::cell::RefCell;
use std::pin::Pin;
use std::result::Result;
use std::task::{Context, Poll};

use tokio::sync::oneshot;

use crate::error::Error;
use crate::worker::Done;

/// An answer of the store that is on its way. What was asked happens also when nobody waits for the answer.
#[derive(Debug)]
pub struct Pending<T, E = Error>(oneshot::Receiver<Result<T, E>>);

impl<T: Send + 'static, E: From<Error> + Send + 'static> Pending<T, E> {
    /// The answer of something that gives it to a function.
    pub fn of(ask: impl FnOnce(Done<T, E>)) -> Self {
        let (done, answer) = oneshot::channel();
        ask(Box::new(move |given| _ = done.send(given)));
        Self(answer)
    }

    /// Waits for it on a thread that may be held up, as none of the async runtime's may.
    pub fn wait(self) -> Result<T, E> {
        self.0.blocking_recv().unwrap_or_else(|_| Err(Error::Closed.into()))
    }
}

impl<T, E: From<Error>> Future for Pending<T, E> {
    type Output = Result<T, E>;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        Pin::new(&mut self.0).poll(cx).map(|answer| answer.unwrap_or_else(|_| Err(Error::Closed.into())))
    }
}

/// What is to happen once a change is kept, in this order, and not at all when it is not. It happens before the
/// thread that made the change does anything else, and so takes no time.
#[derive(Default)]
pub struct After(RefCell<Vec<Box<dyn FnOnce() + Send>>>);

impl After {
    pub fn add(&self, what: impl FnOnce() + Send + 'static) {
        self.0.borrow_mut().push(Box::new(what));
    }

    pub fn happen(self) {
        for what in self.0.into_inner() {
            what();
        }
    }
}

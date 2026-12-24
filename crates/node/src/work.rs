//! Work off the hub's main loop: the call answers at once with a promise.

use std::fmt::Display;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::thread;

use napi::bindgen_prelude::{AsyncTask, Object, ToNapiValue, TypeName};
use napi::{Env, Error, Result, Task};

pub struct Work<T>(Option<Box<dyn FnOnce() -> anyhow::Result<T> + Send>>);

impl<T: ToNapiValue + TypeName + Send + 'static> Task for Work<T> {
    type Output = T;
    type JsValue = T;

    fn compute(&mut self) -> Result<T> {
        let work = self.0.take().ok_or_else(|| Error::from_reason("done already"))?;
        work().map_err(|error| failed(&error))
    }

    fn resolve(&mut self, _env: Env, output: T) -> Result<T> {
        Ok(output)
    }
}

/// For work of a few milliseconds: on one of the four threads that Node has for its files too.
pub fn off_the_loop<T: ToNapiValue + TypeName + Send + 'static>(work: impl FnOnce() -> anyhow::Result<T> + Send + 'static) -> AsyncTask<Work<T>> {
    AsyncTask::new(Work(Some(Box::new(work))))
}

/// For work that computes for longer: on a thread that begins and ends with it, so that nothing else has to
/// wait for one of Node's. How many run at once is for the caller to bound.
pub fn on_a_thread<T: ToNapiValue + Send + 'static>(env: &Env, work: impl FnOnce() -> anyhow::Result<T> + Send + 'static) -> Result<Object<'_>> {
    let mut begun = Ok(());
    let promise = promise(env, |done| {
        let work = move || done(catch_unwind(AssertUnwindSafe(work)).unwrap_or_else(|_| Err(anyhow::anyhow!("the work panicked"))));
        begun = thread::Builder::new().name("tilee-work".to_owned()).spawn(work).map(|_| ());
    })?;
    begun?;
    Ok(promise)
}

type Done<T, E> = Box<dyn FnOnce(std::result::Result<T, E>) + Send>;

/// For work that has its own threads: the promise of what `start` gives to its argument, from whatever thread.
pub fn promise<T: ToNapiValue + Send + 'static, E: Display + 'static>(env: &Env, start: impl FnOnce(Done<T, E>)) -> Result<Object<'_>> {
    let (deferred, promise) = env.create_deferred()?;
    start(Box::new(move |answer| match answer {
        Ok(answer) => deferred.resolve(move |_| Ok(answer)),
        Err(error) => deferred.reject(failed(&error)),
    }));
    Ok(promise)
}

/// An error as JavaScript gets it: what was being done, and what went wrong.
pub fn failed(error: &impl Display) -> Error {
    Error::from_reason(format!("{error:#}"))
}

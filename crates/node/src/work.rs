//! Work off the hub's main loop: the call answers at once with a promise.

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
    let (deferred, promise) = env.create_deferred()?;
    thread::Builder::new().name("tilee-work".to_owned()).spawn(move || {
        let output = catch_unwind(AssertUnwindSafe(work)).unwrap_or_else(|_| Err(anyhow::anyhow!("the work panicked")));
        match output {
            Ok(output) => deferred.resolve(move |_| Ok(output)),
            Err(error) => deferred.reject(failed(&error)),
        }
    })?;
    Ok(promise)
}

/// An error as JavaScript gets it: what was being done, and what went wrong.
pub fn failed(error: &anyhow::Error) -> Error {
    Error::from_reason(format!("{error:#}"))
}

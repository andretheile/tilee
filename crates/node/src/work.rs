//! Work off the hub's main loop: the call answers at once with a promise, and the work runs on a thread
//! of Node's pool.

use napi::bindgen_prelude::{AsyncTask, ToNapiValue, TypeName};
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

pub fn off_the_loop<T: ToNapiValue + TypeName + Send + 'static>(work: impl FnOnce() -> anyhow::Result<T> + Send + 'static) -> AsyncTask<Work<T>> {
    AsyncTask::new(Work(Some(Box::new(work))))
}

/// An error as JavaScript gets it: what was being done, and what went wrong.
pub fn failed(error: &anyhow::Error) -> Error {
    Error::from_reason(format!("{error:#}"))
}

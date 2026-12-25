//! What the parts have in common: work off the hub's main loop, which the call answers with a promise at
//! once, and values and errors on their way between the two languages.

use std::fmt::Display;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::thread;

use napi::bindgen_prelude::{AsyncTask, Object, ToNapiValue, TypeName, Unknown};
use napi::{Env, Error, Result, ScopedTask, Task};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

pub struct Work<T>(Option<Box<dyn FnOnce() -> anyhow::Result<T> + Send>>);

impl<T> Work<T> {
    fn done(&mut self) -> Result<T> {
        let work = self.0.take().ok_or_else(|| Error::from_reason("done already"))?;
        work().map_err(failed)
    }
}

impl<T: ToNapiValue + TypeName + Send + 'static> Task for Work<T> {
    type Output = T;
    type JsValue = T;

    fn compute(&mut self) -> Result<T> {
        self.done()
    }

    fn resolve(&mut self, _env: Env, output: T) -> Result<T> {
        Ok(output)
    }
}

/// Work whose answer JavaScript gets as a plain value, as if it had parsed it from JSON.
pub struct Told(Work<Value>);

impl<'task> ScopedTask<'task> for Told {
    type Output = Value;
    type JsValue = Unknown<'task>;

    fn compute(&mut self) -> Result<Value> {
        self.0.done()
    }

    fn resolve(&mut self, env: &'task Env, answer: Value) -> Result<Unknown<'task>> {
        env.to_js_value(&answer)
    }
}

/// For work of a few milliseconds: on one of the four threads that Node has for its files too.
pub fn off_the_loop<T: ToNapiValue + TypeName + Send + 'static>(work: impl FnOnce() -> anyhow::Result<T> + Send + 'static) -> AsyncTask<Work<T>> {
    AsyncTask::new(Work(Some(Box::new(work))))
}

/// The same, for an answer of any shape that serde knows.
pub fn told<T: Serialize, E: Display>(work: impl FnOnce() -> std::result::Result<T, E> + Send + 'static) -> AsyncTask<Told> {
    AsyncTask::new(Told(Work(Some(Box::new(move || {
        let answer = work().map_err(|error| anyhow::anyhow!("{error}"))?;
        Ok(serde_json::to_value(answer)?)
    })))))
}

/// For work that computes for longer: on a thread that begins and ends with it, so that nothing else has to
/// wait for one of Node's. How many run at once is for the caller to bound.
pub fn on_a_thread<T: ToNapiValue + Send + 'static>(env: &Env, work: impl FnOnce() -> anyhow::Result<T> + Send + 'static) -> Result<Object<'_>> {
    let (deferred, promise) = env.create_deferred()?;
    thread::Builder::new().name("tilee-work".to_owned()).spawn(move || {
        match catch_unwind(AssertUnwindSafe(work)).unwrap_or_else(|_| Err(anyhow::anyhow!("the work panicked"))) {
            Ok(answer) => deferred.resolve(move |_| Ok(answer)),
            Err(error) => deferred.reject(failed(error)),
        }
    })?;
    Ok(promise)
}

/// An error as JavaScript gets it: what was being done, and what went wrong.
pub fn failed(error: impl Display) -> Error {
    Error::from_reason(format!("{error:#}"))
}

pub fn from_js<T: DeserializeOwned>(value: Value) -> Result<T> {
    serde_json::from_value(value).map_err(failed)
}

/// Milliseconds since 1970.
pub fn now() -> i64 {
    std::time::UNIX_EPOCH.elapsed().map_or(0, |since| i64::try_from(since.as_millis()).unwrap_or(i64::MAX))
}

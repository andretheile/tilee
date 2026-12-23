//! What every part's binding is made of: a call away from the hub's main loop, and JSON in both directions.

use napi::bindgen_prelude::{AsyncTask, Error, Result, Unknown};
use napi::{Env, ScopedTask};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

type Work = Box<dyn FnOnce() -> Result<Value> + Send>;

/// One call, on a thread that is not the hub's.
pub struct Call(Option<Work>);

impl<'task> ScopedTask<'task> for Call {
    type Output = Value;
    type JsValue = Unknown<'task>;

    fn compute(&mut self) -> Result<Value> {
        self.0.take().map_or(Ok(Value::Null), |work| work())
    }

    fn resolve(&mut self, env: &'task Env, answer: Value) -> Result<Unknown<'task>> {
        env.to_js_value(&answer)
    }
}

pub fn call<T: Serialize, E: std::fmt::Display>(work: impl FnOnce() -> std::result::Result<T, E> + Send + 'static) -> AsyncTask<Call> {
    AsyncTask::new(Call(Some(Box::new(move || serde_json::to_value(work().map_err(failed)?).map_err(failed)))))
}

pub fn failed(error: impl std::fmt::Display) -> Error {
    Error::from_reason(error.to_string())
}

pub fn from_js<T: DeserializeOwned>(value: Value) -> Result<T> {
    serde_json::from_value(value).map_err(failed)
}

/// Milliseconds since 1970.
pub fn now() -> i64 {
    std::time::UNIX_EPOCH.elapsed().map_or(0, |since| i64::try_from(since.as_millis()).unwrap_or(i64::MAX))
}

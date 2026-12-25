//! What the hub answers when it does not do what it was asked.

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::error::Error as StdError;
use std::fmt;
use std::sync::Arc;

use axum::http::{HeaderName, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Json, Response};
use serde::Serialize;
use serde_json::value::{RawValue, to_raw_value};
use serde_json::{Map, Value, json};

use crate::limits::Wait;

/// What a part of the hub answers.
pub type Answer<T> = Result<T, Refusal>;

/// Why something is not done: `{"error":{"code":"not_found","message":"…"}}`. The code is for programs, and the page
/// says it in its reader's language; the message is English and for whoever builds on the API.
#[derive(Clone, Debug)]
pub struct Refusal(Box<Why>);

#[derive(Clone, Debug)]
enum Why {
    Said(Said),
    /// Something broke that the one who asked can do nothing about. The log has it, they do not.
    Broke(Broke),
}

#[derive(Clone, Debug)]
struct Said {
    status: StatusCode,
    error: Map<String, Value>,
    /// What stands beside `error` in the answer, each as it is written there: contents of a tile can be nested too deep
    /// for a value.
    beside: BTreeMap<String, Box<RawValue>>,
    headers: Vec<(HeaderName, HeaderValue)>,
}

/// What broke, on the answer for the log ([`axum::http::Extensions`]).
#[derive(Clone, Debug)]
pub struct Broke(pub Arc<dyn StdError + Send + Sync>);

impl Refusal {
    #[must_use]
    pub fn new(status: StatusCode, code: &str, message: impl Into<Cow<'static, str>>) -> Self {
        let message: Cow<'static, str> = message.into();
        let error = Map::from_iter([("code".to_owned(), code.into()), ("message".to_owned(), message.into())]);
        Self(Box::new(Why::Said(Said { status, error, beside: BTreeMap::new(), headers: Vec::new() })))
    }

    /// 400: the request itself is wrong.
    #[must_use]
    pub fn invalid(code: &str, message: impl Into<Cow<'static, str>>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, code, message)
    }

    /// 401: nobody is signed in, or what they sent for it does not hold.
    #[must_use]
    pub fn unknown(code: &str, message: impl Into<Cow<'static, str>>) -> Self {
        Self::new(StatusCode::UNAUTHORIZED, code, message)
    }

    /// 403: whoever asks may not.
    #[must_use]
    pub fn forbidden(code: &str, message: impl Into<Cow<'static, str>>) -> Self {
        Self::new(StatusCode::FORBIDDEN, code, message)
    }

    /// 404: it is not there, for the one who asks.
    #[must_use]
    pub fn missing(code: &str, message: impl Into<Cow<'static, str>>) -> Self {
        Self::new(StatusCode::NOT_FOUND, code, message)
    }

    /// 409: not as things stand.
    #[must_use]
    pub fn conflict(code: &str, message: impl Into<Cow<'static, str>>) -> Self {
        Self::new(StatusCode::CONFLICT, code, message)
    }

    /// 429 `too_many_requests`, with when to try again.
    #[must_use]
    pub fn too_many(wait: Wait, message: impl Into<Cow<'static, str>>) -> Self {
        Self::new(StatusCode::TOO_MANY_REQUESTS, "too_many_requests", message).retry_after(wait)
    }

    /// 409 `workspace_offline`: it needs the workspace, which is not connected.
    #[must_use]
    pub fn workspace_offline() -> Self {
        Self::conflict("workspace_offline", "the workspace is not connected; start it and try again")
    }

    /// Something broke in the hub: 500 `internal_error`, and the reason in the log.
    #[must_use]
    pub fn broken(why: impl StdError + Send + Sync + 'static) -> Self {
        Self(Box::new(Why::Broke(Broke(Arc::new(why)))))
    }

    /// Something that must not happen did. `what` is for the log.
    #[must_use]
    pub fn impossible(what: &'static str) -> Self {
        #[derive(Debug)]
        struct Impossible(&'static str);
        impl fmt::Display for Impossible {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(self.0)
            }
        }
        impl StdError for Impossible {}
        Self::broken(Impossible(what))
    }

    /// Adds the message as a sentence with its code, from which the page makes its own.
    #[must_use]
    pub fn saying(self, said: impl Serialize) -> Self {
        self.with("messageSaid", said)
    }

    /// Adds something to the error itself, beside its code.
    #[must_use]
    pub fn with(mut self, name: &str, what: impl Serialize) -> Self {
        if let Why::Said(said) = &mut *self.0 {
            said.error.insert(name.to_owned(), json!(what));
        }
        self
    }

    /// Adds something to the answer, beside `error`.
    #[must_use]
    pub fn beside(mut self, name: &str, what: impl Serialize) -> Self {
        if let Why::Said(said) = &mut *self.0 {
            said.beside.insert(name.to_owned(), written(what));
        }
        self
    }

    /// `Retry-After`, in whole seconds and at least one.
    #[must_use]
    pub fn retry_after(self, Wait(wait): Wait) -> Self {
        let seconds = wait.as_millis().div_ceil(1000).clamp(1, u128::from(u32::MAX)) as u32;
        self.header(header::RETRY_AFTER, seconds.into())
    }

    #[must_use]
    pub fn header(mut self, name: HeaderName, value: HeaderValue) -> Self {
        if let Why::Said(said) = &mut *self.0 {
            said.headers.push((name, value));
        }
        self
    }

    /// Its code, for a part that does something else on a certain one.
    #[must_use]
    pub fn code(&self) -> &str {
        match &*self.0 {
            Why::Said(said) => said.error.get("code").and_then(Value::as_str).unwrap_or_default(),
            Why::Broke(_) => "internal_error",
        }
    }

    #[must_use]
    pub fn status(&self) -> StatusCode {
        match &*self.0 {
            Why::Said(said) => said.status,
            Why::Broke(_) => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }
}

fn written(what: impl Serialize) -> Box<RawValue> {
    to_raw_value(&what).expect("what an answer says has texts for keys")
}

/// As the log has it; `{:#}` without the code.
impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &*self.0 {
            Why::Said(said) => {
                if !f.alternate() {
                    write!(f, "{}: ", self.code())?;
                }
                f.write_str(said.error.get("message").and_then(Value::as_str).unwrap_or_default())
            }
            Why::Broke(Broke(why)) => why.fmt(f),
        }
    }
}

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        let status = self.status();
        match *self.0 {
            Why::Said(Said { error, mut beside, headers, .. }) => {
                beside.insert("error".to_owned(), written(error));
                let mut response = (status, Json(beside)).into_response();
                response.headers_mut().extend(headers);
                response
            }
            Why::Broke(broke) => {
                let mut response = (status, Json(json!({ "error": { "code": "internal_error", "message": "internal error" } }))).into_response();
                response.extensions_mut().insert(broke);
                response
            }
        }
    }
}

macro_rules! breaks {
    ($($error:ty),+) => {
        $(impl From<$error> for Refusal {
            fn from(error: $error) -> Self {
                Self::broken(error)
            }
        })+
    };
}

breaks!(tilee_storage::Error, rusqlite::Error, std::io::Error, serde_json::Error);

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use axum::body::to_bytes;

    use super::*;

    async fn answer(refusal: Refusal) -> (u16, Option<String>, String, bool) {
        let response = refusal.into_response();
        let retry = response.headers().get(header::RETRY_AFTER).map(|value| value.to_str().unwrap().to_owned());
        let (status, broke) = (response.status().as_u16(), response.extensions().get::<Broke>().is_some());
        let body = to_bytes(response.into_body(), 10_000).await.unwrap();
        (status, retry, String::from_utf8(body.to_vec()).unwrap(), broke)
    }

    #[tokio::test]
    async fn says_a_code_and_a_message_and_what_else_there_is() {
        let changed = Refusal::conflict("changed", "somebody else was first").beside("data", [1, 2]).saying(json!({ "code": "x" }));
        assert_eq!((changed.code(), changed.to_string()), ("changed", "changed: somebody else was first".to_owned()));
        let body = r#"{"data":[1,2],"error":{"code":"changed","message":"somebody else was first","messageSaid":{"code":"x"}}}"#;
        assert_eq!(answer(changed).await, (409, None, body.to_owned(), false));
    }

    #[tokio::test]
    async fn says_when_to_try_again_in_whole_seconds() {
        let wait = async |ms| answer(Refusal::too_many(Wait(Duration::from_millis(ms)), "slowly")).await.1.unwrap();
        assert_eq!((wait(0).await, wait(1000).await, wait(1001).await), ("1".to_owned(), "1".to_owned(), "2".to_owned()));
    }

    #[tokio::test]
    async fn what_broke_is_for_the_log_alone() {
        let broken = Refusal::from(std::io::Error::other("/srv/data is full"));
        assert_eq!(broken.to_string(), "/srv/data is full");
        assert_eq!(answer(broken).await, (500, None, r#"{"error":{"code":"internal_error","message":"internal error"}}"#.to_owned(), true));
    }
}

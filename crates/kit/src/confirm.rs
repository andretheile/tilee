//! A person shows again that it is them, before something that adds a way in or cannot be undone.

use std::convert::Infallible;
use std::fmt;
use std::sync::OnceLock;

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponseParts, ResponseParts};
use futures_util::future::{BoxFuture, FutureExt};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::caller::Caller;
use crate::clients::Client;
use crate::refusal::{Answer, Refusal};

/// Who asks for something that they have to confirm. A handler takes it beside what was sent.
#[derive(Clone, Debug)]
pub struct Asks {
    pub caller: Caller,
    pub client: Client,
    /// With the cookies of the browser.
    pub headers: HeaderMap,
}

impl<S: Sync> FromRequestParts<S> for Asks {
    type Rejection = Refusal;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Answer<Self> {
        let caller = <Caller as FromRequestParts<S>>::from_request_parts(parts, state).await?;
        let Ok(client) = Client::from_request_parts(parts, state).await;
        Ok(Self { caller, client, headers: parts.headers.clone() })
    }
}

/// A password as a body has it: `#[serde(default)] password: Password`. Nobody can print it.
#[derive(Default, Deserialize, JsonSchema)]
#[schemars(inline)]
pub struct Password(#[schemars(with = "String")] Value);

impl Password {
    /// None where none was sent, or something that is no password.
    #[must_use]
    pub fn as_str(&self) -> Option<&str> {
        self.0.as_str().filter(|password| !password.is_empty())
    }
}

/// The body of a route that takes nothing but their password, if the server wants it.
#[derive(Default, Deserialize, JsonSchema)]
#[serde(default)]
pub struct WithPassword {
    pub password: Password,
}

impl fmt::Debug for Password {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Password")
    }
}

/// Where the page asks for it. What was confirmed for one place does not count for another.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "kebab-case")]
#[schemars(rename = "ConfirmPlace")]
pub enum Place {
    Workspace,
    Connectors,
    Address,
    Password,
    Passkeys,
    SignIns,
    PageAccounts,
    Accounts,
    Account,
    Apps,
}

/// That a person confirmed it. It belongs into the answer, `Ok((confirmed, …))`: a cookie that was used for it ends there.
#[derive(Debug, Default)]
#[must_use = "it belongs into the answer"]
pub struct Confirmed(Option<HeaderValue>);

impl Confirmed {
    /// With a cookie that the answer sets.
    pub fn with(cookie: HeaderValue) -> Self {
        Self(Some(cookie))
    }
}

impl IntoResponseParts for Confirmed {
    type Error = Infallible;

    fn into_response_parts(self, mut parts: ResponseParts) -> Result<ResponseParts, Infallible> {
        if let Some(cookie) = self.0 {
            parts.headers_mut().append(header::SET_COOKIE, cookie);
        }
        Ok(parts)
    }
}

type How = Box<dyn Fn(Asks, Password, Place) -> BoxFuture<'static, Answer<Confirmed>> + Send + Sync>;

/// How it is confirmed, which the area knows that signs people in.
#[derive(Default)]
pub(crate) struct Confirming(OnceLock<How>);

impl Confirming {
    /// The first one counts.
    pub fn with<F: Future<Output = Answer<Confirmed>> + Send + 'static>(&self, how: impl Fn(Asks, Password, Place) -> F + Send + Sync + 'static) {
        _ = self.0.set(Box::new(move |asks, password, place| how(asks, password, place).boxed()));
    }

    pub async fn ask(&self, asks: Asks, password: Password, place: Place) -> Answer<Confirmed> {
        match self.0.get() {
            Some(how) => how(asks, password, place).await,
            None => Err(Refusal::impossible("nobody can confirm who they are here")),
        }
    }
}

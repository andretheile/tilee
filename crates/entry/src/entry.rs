//! What every way in needs, and where each of them ends.

use std::sync::Arc;

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Json, Response};
use tilee_kit::limits::Wait;
use tilee_kit::secrets::{hash, random_secret};
use tilee_kit::settings::Wrong;
use tilee_kit::{Answer, By, Caller, Everyone, Kit, Refusal};
use tilee_rules::addresses::Server;

use crate::mail::{Mail, Notice};
use crate::me::Me;

pub(crate) struct Entry {
    pub kit: Arc<Kit>,
    /// `None` on a server that sends no mail.
    pub mail: Option<Arc<dyn Mail>>,
    /// This server, as an address names it.
    pub here: Server,
    /// The hash of the terms of use that it has now, if it has any.
    pub terms: Option<String>,
}

/// How somebody came in, as the server's monitoring names it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Way {
    Password,
    Passkey,
}

impl Way {
    const fn name(self) -> &'static str {
        match self {
            Self::Password => "password",
            Self::Passkey => "passkey",
        }
    }
}

/// The answer for a browser whose session began: the cookie with the session's secret, of which the server keeps the
/// hash alone, and who is signed in.
#[derive(Debug)]
pub(crate) struct SignedIn {
    cookie: HeaderValue,
    me: Me,
}

impl IntoResponse for SignedIn {
    fn into_response(self) -> Response {
        ([(header::SET_COOKIE, self.cookie)], Json(self.me)).into_response()
    }
}

impl Entry {
    pub fn new(kit: Arc<Kit>, mail: Option<Arc<dyn Mail>>, terms: Option<String>) -> Result<Self, Wrong> {
        let here = Server::at(kit.settings.origin.as_str()).map_err(|_| Wrong(format!("PUBLIC_ORIGIN has no name that a server can have: {}", kit.settings.origin)))?;
        Ok(Self { kit, mail, here, terms })
    }

    /// Begins the session of a person who proved who they are. `None` for an account that nobody may sign in to now, such
    /// as a suspended one.
    pub fn begin_session(&self, everyone: &Everyone<'_>, person: &str, way: Way) -> Answer<Option<SignedIn>> {
        let secret = random_secret();
        if !everyone.start_session(person, &hash(&secret))? {
            return Ok(None);
        }
        let (kit, account) = (Arc::clone(&self.kit), person.to_owned());
        everyone.after(move || kit.happened("signin.done", [("account", account.into()), ("how", way.name().into())]));
        Ok(Some(SignedIn { cookie: self.kit.session.keep(&secret), me: self.me(everyone, person, person)? }))
    }

    /// Tells the monitoring that somebody was not who they said. `person` is the account they meant, where that is known.
    pub fn refused(&self, person: Option<&str>, way: Way) {
        self.kit.happened("signin.refused", [("account", person.into()), ("how", way.name().into())]);
    }

    /// Tells a person by mail that something about how they get in is new.
    pub fn notify(&self, everyone: &Everyone<'_>, person: &str, notice: Notice) -> Answer<()> {
        self.mail.as_ref().map_or(Ok(()), |mail| mail.notify(everyone, person, notice))
    }
}

/// The person who asks in a browser. While they act for a page account it is they and not that account, as they alone sign
/// in.
pub(crate) struct Person {
    pub id: Arc<str>,
    /// The hash of the session's secret.
    pub session: Arc<str>,
    caller: Caller,
}

impl Person {
    /// Whether the session still holds, asked where something is decided.
    pub fn still(&self, everyone: &Everyone<'_>) -> Answer<()> {
        self.caller.still(everyone)
    }
}

impl<S: Sync> FromRequestParts<S> for Person {
    type Rejection = Refusal;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Answer<Self> {
        match parts.extensions.get::<Caller>() {
            Some(caller @ Caller { by: By::Session { person, session }, .. }) => Ok(Self { id: Arc::clone(person), session: Arc::clone(session), caller: caller.clone() }),
            _ => Err(Refusal::unknown("not_signed_in", "sign in first")),
        }
    }
}

/// The request comes from a page of this server, which browsers say of it. Nobody has to be signed in for what asks for
/// this, and so no other site may have a visitor's browser do it. That another site's name is refused is the kit's.
pub(crate) struct FromPage;

impl<S: Sync> FromRequestParts<S> for FromPage {
    type Rejection = Refusal;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Answer<Self> {
        let is_said = parts.headers.contains_key(header::ORIGIN);
        is_said.then_some(Self).ok_or_else(|| Refusal::forbidden("forbidden_origin", "a request that changes something must carry the board’s own Origin"))
    }
}

/// Somebody tried too often.
pub(crate) fn too_many(wait: Wait, message: &'static str) -> Refusal {
    Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_attempts", message).retry_after(wait)
}

/// The server does as much of this as it can already.
pub(crate) fn busy(message: &'static str) -> Refusal {
    Refusal::new(StatusCode::TOO_MANY_REQUESTS, "busy", message).retry_after(Wait(std::time::Duration::from_secs(1)))
}

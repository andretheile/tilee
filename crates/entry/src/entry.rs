//! What every way in needs, and where each of them ends.

use std::sync::Arc;

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::{HeaderName, HeaderValue, StatusCode, header};
use axum::response::{AppendHeaders, IntoResponse, Json, Response};
use serde_json::Value;
use tilee_kit::clients::PastProxies;
use tilee_kit::limits::Wait;
use tilee_kit::secrets::{hash, random_secret};
use tilee_kit::settings::Wrong;
use tilee_kit::typed::{Form, Gives, Takes};
use tilee_kit::{Answer, By, Caller, Everyone, Kit, Refusal};
use tilee_mail::Post;
use tilee_model::Models;
use tilee_rules::Language;
use tilee_rules::addresses::Server;
use tilee_rules::email::EmailAddress;
use tilee_rules::mails::Mail;
use tilee_rules::own_words;
use tilee_rules::text::trim;

use crate::me::Me;
use crate::texts::Texts;

pub(crate) struct Entry {
    pub kit: Arc<Kit>,
    pub post: Post,
    /// This server, as an address names it.
    pub here: Server,
    /// What its operator has to say to everybody.
    pub texts: Texts,
    /// The AI that the server may have itself.
    pub models: Models,
}

/// How somebody came in, as the server's monitoring names it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Way {
    Password,
    Passkey,
    /// Through an identity provider.
    Provider,
    /// With a new password, after a code by mail or by an administrator's link.
    Code,
    /// With the account that they just made with an invitation.
    Invitation,
    /// With the one that they just made without any.
    Open,
}

impl Way {
    const fn name(self) -> &'static str {
        match self {
            Self::Password => "password",
            Self::Passkey => "passkey",
            Self::Provider => "provider",
            Self::Code => "code",
            Self::Invitation => "invitation",
            Self::Open => "open",
        }
    }

    /// What happened when somebody came in this way.
    const fn event(self) -> &'static str {
        match self {
            Self::Password | Self::Passkey | Self::Provider | Self::Code => "signin.done",
            Self::Invitation | Self::Open => "account.made",
        }
    }
}

/// The answer for a browser whose session began: the cookie with the session's secret, of which the server keeps the
/// hash alone, and who is signed in.
#[derive(Debug)]
pub(crate) struct SignedIn {
    pub person: Arc<str>,
    pub cookie: HeaderValue,
    me: Me,
}

impl IntoResponse for SignedIn {
    fn into_response(self) -> Response {
        ([(header::SET_COOKIE, self.cookie)], Json(self.me)).into_response()
    }
}

impl Gives for SignedIn {
    fn says(form: &mut Form) {
        Json::<Me>::says(form);
    }
}

/// An answer with which the browser keeps cookies, or forgets them.
pub(crate) type WithCookies<G> = (AppendHeaders<Vec<(HeaderName, HeaderValue)>>, G);

impl Entry {
    pub fn new(kit: Arc<Kit>, post: Post, texts: Texts, models: Models) -> Result<Self, Wrong> {
        let here = Server::at(kit.settings.origin.as_str()).map_err(|_| Wrong(format!("PUBLIC_ORIGIN has no name that a server can have: {}", kit.settings.origin)))?;
        Ok(Self { kit, post, here, texts, models })
    }

    /// Begins the session of a person who proved who they are. `None` for an account that nobody may sign in to now, such
    /// as a suspended one.
    pub fn begin_session(&self, everyone: &Everyone<'_>, person: &str, way: Way) -> Answer<Option<SignedIn>> {
        let secret = random_secret();
        if !everyone.start_session(person, &hash(&secret))? {
            return Ok(None);
        }
        let (kit, account) = (Arc::clone(&self.kit), person.to_owned());
        everyone.after(move || kit.happened(way.event(), [("account", account.into()), ("how", way.name().into())]));
        Ok(Some(SignedIn { person: person.into(), cookie: self.kit.session.keep(&secret), me: self.me(everyone, person, person)? }))
    }

    /// Tells the monitoring that somebody was not who they said. `person` is the account they meant, where that is known.
    pub fn refused(&self, person: Option<&str>, way: Way) {
        self.kit.happened("signin.refused", [("account", person.into()), ("how", way.name().into())]);
    }

    /// The language that a person chose for their board.
    pub fn language(&self, everyone: &Everyone<'_>, person: &str) -> Answer<Option<Language>> {
        Ok(everyone.choices(person)?.and_then(|choices| choices.language?.parse().ok()))
    }

    /// Tells a person by mail that something about how they get in is new. `mail` is made for their handle.
    pub fn tell(&self, everyone: &Everyone<'_>, person: &str, mail: impl FnOnce(&str) -> Mail<'_>) -> Answer<()> {
        if let Some(account) = everyone.account(person)? {
            self.post.tell(everyone, person, &mail(&account.handle))?;
        }
        Ok(())
    }
}

/// The person who asks in a browser. While they act for a page account it is they and not that account, as they alone sign
/// in.
pub(crate) struct Person {
    pub id: Arc<str>,
    /// The account that they act for now.
    pub account: Arc<str>,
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
            Some(caller @ Caller { by: By::Session { person, session }, account, .. }) => {
                Ok(Self { id: Arc::clone(person), account: Arc::clone(account), session: Arc::clone(session), caller: caller.clone() })
            }
            _ => Err(not_signed_in()),
        }
    }
}

impl Takes for Person {}

/// One of those who run the server, on a board of their own: while they act for a page account they are that for everybody
/// who looks at the screen, and see nothing of all accounts.
pub(crate) struct Administrator(pub Person);

impl<S: Sync> FromRequestParts<S> for Administrator {
    type Rejection = Refusal;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Answer<Self> {
        let person = Person::from_request_parts(parts, state).await?;
        let is_theirs = person.caller.runs_server() && person.account == person.id;
        is_theirs.then_some(Self(person)).ok_or_else(|| Refusal::forbidden("not_admin", "only the administrators of this server may do this, from their own board"))
    }
}

impl Takes for Administrator {}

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

impl Takes for FromPage {}

/// The request comes from a browser out there, and what changes something from a page of this server. A workspace reaches
/// the hub directly, and nothing in it is to have the server write to people, or to open an account of theirs.
pub(crate) struct FromOutside;

impl<S: Sync> FromRequestParts<S> for FromOutside {
    type Rejection = Refusal;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Answer<Self> {
        if !parts.method.is_safe() {
            FromPage::from_request_parts(parts, state).await?;
        }
        let is_past = parts.extensions.get::<PastProxies>().is_some();
        let inside = || Refusal::forbidden("not_from_workspace", "this path takes requests through the board’s proxy only, never from a workspace");
        (!is_past).then_some(Self).ok_or_else(inside)
    }
}

impl Takes for FromOutside {}

/// The address that a body has.
pub(crate) fn address_of(typed: &Value) -> Answer<EmailAddress> {
    typed.as_str().and_then(EmailAddress::read).ok_or_else(|| Refusal::invalid("invalid_address", "that is not an e-mail address"))
}

/// What an account is to be called.
pub(crate) fn name_in(typed: &str) -> Answer<String> {
    own_words::account(typed).map_err(|unfit| Refusal::invalid("invalid_name", unfit.to_string()))
}

/// The handle that somebody means who typed this.
pub(crate) fn handle_in(typed: &str) -> String {
    trim(typed).to_lowercase()
}

/// The language that a body has, if it has one.
pub(crate) fn language_of(typed: &Value) -> Answer<Option<Language>> {
    (!typed.is_null()).then(|| typed.as_str().and_then(|typed| typed.parse().ok()).ok_or_else(no_language)).transpose()
}

pub(crate) fn no_language() -> Refusal {
    Refusal::invalid("invalid_language", "language must be \"en\" or \"de\"")
}

pub(crate) fn not_signed_in() -> Refusal {
    Refusal::unknown("not_signed_in", "sign in first")
}

/// For whoever proved that it is their account, and may not sign in to it now.
pub(crate) fn suspended() -> Refusal {
    Refusal::forbidden("account_suspended", "this account is suspended by the administrator of this server")
}

/// Somebody tried too often.
pub(crate) fn too_many(wait: Wait, message: &'static str) -> Refusal {
    Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_attempts", message).retry_after(wait)
}

/// So many codes went out already: to the address, for the account or the invitation, or of this one.
pub(crate) fn too_many_codes(limit: &'static str) -> Refusal {
    Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_codes", "as many codes went out as may for now; use the newest mail, or wait").beside("limit", limit)
}

/// The server does as much of this as it can already.
pub(crate) fn busy(message: &'static str) -> Refusal {
    Refusal::new(StatusCode::TOO_MANY_REQUESTS, "busy", message).retry_after(Wait(std::time::Duration::from_secs(1)))
}

//! What an app itself asks, from the servers of whoever makes it: where it finds everything, to be known here, for its tokens,
//! and to have them ended.
//!
//! Nobody is signed in here. Each request is judged by what it sends, after three things that hold for all of them: it comes
//! from no other page, it comes to the server's public address, and not too often. That much is refused as everywhere in the
//! hub, and all that follows in the words of the protocol, `{"error": "…", "error_description": "…"}`.

use std::collections::HashMap;
use std::sync::Arc;

use axum::Json;
use axum::extract::{FromRequestParts, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use tilee_kit::clients::Client;
use tilee_kit::limits::Rate;
use tilee_kit::{Answer, Refusal, Routes, Sent, Who};
use url::form_urlencoded::parse;

use crate::Apps;
use crate::app::{App, NotRegistered, OFFLINE, Proof, RIGHTS, Registration};
use crate::store::{HOLDS, NoTokens, Redeems, Store};

/// The page on which a person lets an app in.
const ASKS_AT: &str = "/oauth/authorize";
const SERVER: &str = "/.well-known/oauth-authorization-server";
/// Where an app reads what it can be let into, also with the path of the tools behind it.
pub(crate) const RESOURCE: &str = "/.well-known/oauth-protected-resource";
const MOST_SENT: usize = 16 * 1024;

pub(crate) fn routes(apps: &Arc<Apps>) -> Routes {
    let of = || Arc::clone(apps);
    Routes::new()
        .at("/.well-known/", Who::SERVICE, any(document).with_state(of()))
        .at("/.well-known/{*document}", Who::SERVICE, any(document).with_state(of()))
        .at("/api/oauth/register", Who::SERVICE, any(register).with_state(of()))
        .at("/api/oauth/token", Who::SERVICE, any(token).with_state(of()))
        .at("/api/oauth/revoke", Who::SERVICE, any(revoke).with_state(of()))
}

/// Who asks, and for what.
pub(crate) struct Outside {
    pub method: Method,
    pub path: String,
    pub headers: HeaderMap,
    client: Client,
}

impl<S: Sync> FromRequestParts<S> for Outside {
    type Rejection = Refusal;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Answer<Self> {
        let Ok(client) = Client::from_request_parts(parts, state).await;
        Ok(Self { method: parts.method.clone(), path: parts.uri.path().to_owned(), headers: parts.headers.clone(), client })
    }
}

impl Outside {
    pub fn header(&self, name: impl header::AsHeaderName) -> Option<&str> {
        self.headers.get(name).map(|value| value.to_str().unwrap_or_default())
    }

    /// What kind of body it says to send.
    pub fn kind(&self) -> String {
        self.header(header::CONTENT_TYPE).unwrap_or_default().split(';').next().unwrap_or_default().trim().to_ascii_lowercase()
    }

    /// The method that such a path takes alone.
    pub fn takes(&self, method: Method) -> Answer<()> {
        if self.method == method {
            return Ok(());
        }
        let allow = HeaderValue::from_str(method.as_str()).map_err(|_| Refusal::impossible("a method is no header"))?;
        Err(Refusal::new(StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed", format!("{} takes {method}", self.path)).header(header::ALLOW, allow))
    }
}

impl Apps {
    /// What every request of an app goes through first.
    fn let_ask(&self, outside: &Outside) -> Answer<()> {
        self.comes_here(outside)?;
        self.may_ask(outside, &self.requests, "too many requests from your address; try again in a minute")
    }

    /// Whether it is no other page that asks, and at the server's public address: a workspace knows it by another one too.
    pub(crate) fn comes_here(&self, outside: &Outside) -> Answer<()> {
        if let Some(origin) = outside.header(header::ORIGIN).filter(|&origin| origin != self.settings.issuer) {
            return Err(Refusal::forbidden("forbidden_origin", format!("requests from {origin:.200} are not allowed")));
        }
        if !outside.header(header::HOST).is_some_and(|host| host.eq_ignore_ascii_case(self.kit.settings.origin.host())) {
            return Err(Refusal::missing("not_found", format!("no endpoint {} {}", outside.method, outside.path)));
        }
        Ok(())
    }

    pub(crate) fn may_ask(&self, outside: &Outside, limit: &Rate<Client>, too_many: &'static str) -> Answer<()> {
        limit.take(outside.client, self.kit.clock.now()).map_err(|wait| Refusal::too_many(wait, too_many))
    }
}

/// Why an app does not get what it asked for.
enum Refused {
    ByHub(Refusal),
    ByProtocol {
        status: StatusCode,
        error: &'static str,
        what: String,
    },
    /// The app is not who it says. Whether it said so in a header, and has to hear how that is done.
    NotTheApp {
        what: &'static str,
        in_header: bool,
    },
}

type Answered = Result<Response, Refused>;

impl From<Refusal> for Refused {
    fn from(refusal: Refusal) -> Self {
        Self::ByHub(refusal)
    }
}

impl From<NotRegistered> for Refused {
    fn from(NotRegistered(error, what): NotRegistered) -> Self {
        wrong(error, what)
    }
}

impl IntoResponse for Refused {
    fn into_response(self) -> Response {
        let says = |status: StatusCode, error: &str, what: &str| (status, Json(json!({ "error": error, "error_description": what }))).into_response();
        match self {
            Self::ByHub(refusal) => refusal.into_response(),
            Self::ByProtocol { status, error, what } => says(status, error, &what),
            Self::NotTheApp { what, in_header } => {
                let mut response = says(StatusCode::UNAUTHORIZED, "invalid_client", what);
                if in_header {
                    response.headers_mut().insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Basic realm=\"apps\""));
                }
                response
            }
        }
    }
}

fn wrong(error: &'static str, what: impl Into<String>) -> Refused {
    Refused::ByProtocol { status: StatusCode::BAD_REQUEST, error, what: what.into() }
}

fn unsupported(what: &'static str) -> Refused {
    Refusal::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, "unsupported_media_type", what).into()
}

async fn document(State(apps): State<Arc<Apps>>, outside: Outside) -> Response {
    let mut response = apps.document(&outside).into_response();
    response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

impl Apps {
    fn document(&self, outside: &Outside) -> Answer<Json<Value>> {
        self.let_ask(outside)?;
        let (issuer, resource) = (&self.settings.issuer, &self.settings.resource);
        let proofs = Proof::ALL.map(Proof::as_str);
        let document = match outside.path.as_str() {
            SERVER => json!({
                "issuer": issuer,
                "authorization_endpoint": format!("{issuer}{ASKS_AT}"),
                "token_endpoint": format!("{issuer}/api/oauth/token"),
                "registration_endpoint": format!("{issuer}/api/oauth/register"),
                "revocation_endpoint": format!("{issuer}/api/oauth/revoke"),
                "scopes_supported": RIGHTS.into_iter().chain([OFFLINE]).collect::<Vec<_>>(),
                "response_types_supported": ["code"],
                "response_modes_supported": ["query"],
                "grant_types_supported": ["authorization_code", "refresh_token"],
                "token_endpoint_auth_methods_supported": proofs,
                "revocation_endpoint_auth_methods_supported": proofs,
                "code_challenge_methods_supported": ["S256"],
                "client_id_metadata_document_supported": true,
                "authorization_response_iss_parameter_supported": true,
            }),
            path if path.strip_prefix(RESOURCE).is_some_and(|of| of.is_empty() || of == crate::settings::TOOLS) => json!({
                "resource": resource,
                "authorization_servers": [issuer],
                "scopes_supported": RIGHTS,
                "bearer_methods_supported": ["header"],
                "resource_name": self.kit.settings.name,
            }),
            path => return Err(Refusal::missing("not_found", format!("no document {path:.200}"))),
        };
        if outside.method != Method::HEAD {
            outside.takes(Method::GET)?;
        }
        Ok(Json(document))
    }
}

async fn register(State(apps): State<Arc<Apps>>, outside: Outside, sent: Sent) -> Answered {
    apps.comes_here(&outside)?;
    apps.may_ask(&outside, &apps.registrations, "at most 30 registrations an hour from one address; try again later")?;
    outside.takes(Method::POST)?;
    if outside.kind() != "application/json" {
        return Err(unsupported("send the client metadata as application/json"));
    }
    let sent = sent.bytes(MOST_SENT).await?;
    let sent = serde_json::from_slice(&sent).map_err(|_| wrong("invalid_client_metadata", "the body must be JSON"))?;
    let registration = Registration::read(&sent, |address| apps.may_return_to(address))?;
    let grant_types = registration.grant_types.clone();
    let kept = apps.kit.change_all(move |everyone| Store::of(everyone).register(&registration)).await?;
    let full = || Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_apps", "this server keeps as many apps as it may; try again later");
    let (app, secret) = kept.ok_or_else(full)?;
    let mut answer = json!({
        "client_id": app.id,
        "client_id_issued_at": apps.kit.clock.now().0 / 1000,
        "client_name": app.name,
        "redirect_uris": app.returns,
        "grant_types": grant_types,
        "response_types": ["code"],
        "token_endpoint_auth_method": app.proof.as_str(),
    });
    if let Some(secret) = secret {
        answer["client_secret"] = secret.into();
        answer["client_secret_expires_at"] = 0.into();
    }
    Ok((StatusCode::CREATED, Json(answer)).into_response())
}

async fn token(State(apps): State<Arc<Apps>>, outside: Outside, sent: Sent) -> Answered {
    apps.let_ask(&outside)?;
    let mut form = Form::read(&outside, sent).await?;
    let app = apps.who_asks(&outside, &form).await?.ok_or(Refused::NotTheApp { what: "name the app: client_id", in_header: false })?;
    let grants = "grant_type is authorization_code or refresh_token";
    let has_code = match form.get("grant_type") {
        Some("authorization_code") => true,
        Some("refresh_token") => false,
        Some(_) => return Err(wrong("unsupported_grant_type", grants)),
        None => return Err(wrong("invalid_request", grants)),
    };
    if form.get("resource").is_some_and(|named| !apps.settings.is_resource(named)) {
        return Err(wrong("invalid_target", format!("this server's tokens are for {} only", apps.settings.resource)));
    }
    let tokens = if has_code {
        let (Some(code), Some(verifier)) = (form.take("code"), form.take("code_verifier")) else {
            return Err(wrong("invalid_request", "an authorization_code grant needs code and code_verifier"));
        };
        let redeems = Redeems { code, app: app.id, returned_to: form.0.remove("redirect_uri"), verifier };
        apps.kit.change_all(move |everyone| Store::of(everyone).redeem(&redeems)).await?
    } else {
        let token = form.take("refresh_token").ok_or_else(|| wrong("invalid_request", "a refresh_token grant needs refresh_token"))?;
        apps.kit.change_all(move |everyone| Store::of(everyone).refresh(&token, &app.id)).await?
    };
    let tokens = tokens.map_err(|why| {
        let what = match why {
            NoTokens::UsedAgain { grant } => {
                apps.kit.log.warn("oauth.reuse", &[("grant", &grant), ("via", &if has_code { "code" } else { "refresh_token" })]);
                "this was used before: the access it gave has ended; sign in again"
            }
            NoTokens::Invalid if has_code => "the code is not valid (unknown, expired, for another app or return address, or the code_verifier does not fit)",
            NoTokens::Invalid => "the refresh token is not valid (unknown, expired, ended, or for another app); sign in again",
        };
        wrong("invalid_grant", what)
    })?;
    let answer = json!({ "access_token": tokens.access, "token_type": "Bearer", "expires_in": HOLDS.as_secs(), "refresh_token": tokens.refresh, "scope": tokens.scope });
    Ok(([(header::PRAGMA, "no-cache")], Json(answer)).into_response())
}

async fn revoke(State(apps): State<Arc<Apps>>, outside: Outside, sent: Sent) -> Answered {
    apps.let_ask(&outside)?;
    let mut form = Form::read(&outside, sent).await?;
    let app = apps.who_asks(&outside, &form).await?;
    let token = form.take("token").ok_or_else(|| wrong("invalid_request", "name the token to revoke: token"))?;
    apps.kit.change_all(move |everyone| Store::of(everyone).revoke(&token, app.as_ref().map(|app| app.id.as_str()))).await?;
    // Of a token that was none there is nothing to tell.
    Ok(StatusCode::OK.into_response())
}

/// The fields of a form, of which each may be there once.
struct Form(HashMap<String, String>);

impl Form {
    async fn read(outside: &Outside, sent: Sent) -> Result<Self, Refused> {
        outside.takes(Method::POST)?;
        if outside.kind() != "application/x-www-form-urlencoded" {
            return Err(unsupported("send the parameters as application/x-www-form-urlencoded"));
        }
        let mut fields = HashMap::new();
        for (name, value) in parse(&sent.bytes(MOST_SENT).await?) {
            if fields.contains_key(&*name) {
                return Err(wrong("invalid_request", format!("{name:.40} is given more than once")));
            }
            fields.insert(name.into_owned(), value.into_owned());
        }
        Ok(Self(fields))
    }

    fn get(&self, name: &str) -> Option<&str> {
        self.0.get(name).map(String::as_str)
    }

    /// A field that has something in it.
    fn take(&mut self, name: &str) -> Option<String> {
        self.0.remove(name).filter(|value| !value.is_empty())
    }
}

/// Name and secret from `Authorization: Basic …`, in which each is written as in a form.
fn from_header(sent: &str) -> Option<(String, String)> {
    let (scheme, sent) = sent.split_once(' ')?;
    let sent = scheme.eq_ignore_ascii_case("basic").then(|| STANDARD.decode(sent.trim()).ok()).flatten()?;
    let (name, secret) = std::str::from_utf8(&sent).ok()?.split_once(':')?;
    let read = |text: &str| parse(text.as_bytes()).next().map(|(text, _)| text.into_owned()).unwrap_or_default();
    Some((read(name), read(secret))).filter(|(name, _)| !name.is_empty())
}

impl Apps {
    /// The app that sends a form, which shows its secret if it has one: in a header or in the form. `None` when the form names
    /// no app.
    async fn who_asks(&self, outside: &Outside, form: &Form) -> Result<Option<App>, Refused> {
        let header = outside.header(header::AUTHORIZATION);
        let not_the_app = |what| Refused::NotTheApp { what, in_header: header.is_some() };
        let (named, secret) = (form.get("client_id"), form.get("client_secret"));
        let (id, secret) = match header.map(from_header) {
            None => (named.unwrap_or_default().to_owned(), secret.unwrap_or_default().to_owned()),
            Some(None) => return Err(not_the_app("the Authorization header is HTTP Basic with the client id and its secret")),
            Some(Some(_)) if secret.is_some() => return Err(wrong("invalid_request", "authenticate in one way: HTTP Basic or client_secret, not both")),
            Some(Some((id, _))) if named.is_some_and(|named| named != id) => return Err(not_the_app("client_id is not the client of the Authorization header")),
            Some(Some(sent)) => sent,
        };
        if id.is_empty() {
            return Ok(None);
        }
        let has_secret = !secret.is_empty();
        let found = self.kit.look_at_all(move |everyone| {
            let store = Store::of(everyone);
            let Some(app) = store.app(&id)? else { return Ok(None) };
            let is_its = store.is_secret_of(&id, &secret)?;
            Ok(Some((app, is_its)))
        });
        match found.await? {
            None => Err(not_the_app("no app is known by this client_id")),
            Some((app, _)) if app.proof == Proof::None && has_secret => Err(not_the_app("this app has no secret")),
            Some((app, false)) if app.proof != Proof::None => Err(not_the_app("the app's secret is missing or wrong")),
            Some((app, _)) => Ok(Some(app)),
        }
    }
}

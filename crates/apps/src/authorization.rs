//! What a person sees and does: an app asks for access to their board, they let it in or not, and later they take it away.
//!
//! The app brings the person here with what it asks for in the address, and gets them back with the answer in the address that
//! it named. That one is trusted only once the app is known and has named it before; until then what is wrong is shown to
//! the person, and nothing is sent anywhere. The page passes the whole request on as it got it, and it is read anew each
//! time, so nothing that the page says of it counts.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, RawQuery, State};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_kit::typed::{Body, Done, delete, get};
use tilee_kit::{Answer, Asks, Caller, Confirmed, Password, Place, Refusal, Routes, Time, Who};
use url::Url;
use url::form_urlencoded::{Serializer, parse};

use crate::Apps;
use crate::app::{App, OFFLINE, RIGHTS, ReturnAddress, problem_of_address};
use crate::store::{Grant, MOST_LET_IN, Store, Yes};

/// How long a document is gone by before it is read again.
const DOCUMENT_HOLDS: Duration = Duration::from_secs(60 * 60);

pub(crate) fn routes(apps: &Arc<Apps>) -> Routes {
    Routes::new()
        .at("/api/oauth/authorization", Who::PERSON, get(look).post(decide).with_state(Arc::clone(apps)))
        .at("/api/oauth/grants", Who::PERSON, get(list).with_state(Arc::clone(apps)))
        .at("/api/oauth/grants/{id}", Who::PERSON, delete(take_away).with_state(Arc::clone(apps)))
}

/// What an app asks a person for.
struct Request {
    app: App,
    way: WayBack,
    address: ReturnAddress,
    challenge: String,
    rights: Vec<&'static str>,
    offline: bool,
}

/// Why a person cannot let an app in.
struct Problem {
    kind: Kind,
    message: Cow<'static, str>,
    /// Where they go back to and what the app is told there, once that can be trusted.
    back: Option<(WayBack, &'static str)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "AuthorizationProblem")]
enum Kind {
    UnknownApp,
    AppUnreadable,
    ReturnAddress,
    Request,
    PageAccount,
    TooMany,
}

/// The address that the app named for sending the person back, and what it wants to hear again there.
#[derive(Clone)]
struct WayBack {
    to: String,
    state: Option<String>,
    issuer: String,
}

impl WayBack {
    fn with(&self, says: &[(&str, &str)]) -> String {
        let mut query = Serializer::new(String::new());
        query.extend_pairs(says);
        query.extend_pairs(self.state.iter().map(|state| ("state", state)));
        query.append_pair("iss", &self.issuer);
        let (to, query) = (&self.to, query.finish());
        let joint = if !to.contains('?') {
            "?"
        } else if to.ends_with(['?', '&']) {
            ""
        } else {
            "&"
        };
        format!("{to}{joint}{query}")
    }

    fn refused(&self, error: &str, what: &str) -> String {
        self.with(&[("error", error), ("error_description", what)])
    }

    fn not_allowed(&self) -> String {
        self.refused("access_denied", "the person did not allow this app")
    }
}

impl Problem {
    fn shown(kind: Kind, message: impl Into<Cow<'static, str>>) -> Self {
        Self { kind, message: message.into(), back: None }
    }

    /// As the page is told that it cannot be allowed.
    fn refusal(self) -> Refusal {
        match self.kind {
            Kind::UnknownApp => Refusal::invalid("unknown_app", self.message),
            Kind::AppUnreadable => Refusal::invalid("app_unreadable", self.message),
            Kind::ReturnAddress => Refusal::invalid("return_address", self.message),
            Kind::Request => Refusal::invalid("invalid_request", self.message),
            Kind::PageAccount => Refusal::forbidden("page_account", self.message),
            Kind::TooMany => Refusal::conflict("too_many_apps", self.message),
        }
    }
}

fn too_many() -> String {
    format!("an account may let in at most {MOST_LET_IN} apps: take one away in Settings first")
}

/// The fields of a request, each of which may be there once.
struct Fields(HashMap<String, Vec<String>>);

impl Fields {
    fn read(query: &str) -> Self {
        let mut fields = HashMap::<_, Vec<_>>::new();
        for (name, value) in parse(query.as_bytes()) {
            fields.entry(name.into_owned()).or_default().push(value.into_owned());
        }
        Self(fields)
    }

    fn all(&self, name: &str) -> &[String] {
        self.0.get(name).map_or(&[], Vec::as_slice)
    }

    fn first(&self, name: &str) -> Option<&str> {
        self.all(name).first().map(String::as_str)
    }
}

impl Apps {
    /// Reads what an app asks of this person, who asks for `query`.
    async fn read_request(&self, query: &str, caller: &Caller) -> Answer<Result<Request, Problem>> {
        let fields = Fields::read(query);
        let person = caller.person().unwrap_or(&caller.account);
        let [id] = fields.all("client_id") else {
            return Ok(Err(Problem::shown(Kind::UnknownApp, "the request names no app (client_id), or more than one")));
        };
        let app = match self.find(id, person).await? {
            Ok(app) => app,
            Err(problem) => return Ok(Err(problem)),
        };
        let (to, address) = match self.way_back(&app, fields.all("redirect_uri")) {
            Ok(way) => way,
            Err(why) => return Ok(Err(Problem::shown(Kind::ReturnAddress, why))),
        };

        const LONGEST_STATE: usize = 2000;
        let states = fields.all("state");
        let state = states.first().filter(|state| states.len() == 1 && state.encode_utf16().count() <= LONGEST_STATE);
        let way = WayBack { to, state: state.cloned(), issuer: self.settings.issuer.clone() };
        let wrong = |error, what: Cow<'static, str>| Ok(Err(Problem { kind: Kind::Request, message: what, back: Some((way.clone(), error)) }));
        if states.len() == 1 && state.is_none() {
            return wrong("invalid_request", format!("state has at most {LONGEST_STATE} characters").into());
        }
        if let Some(twice) = ["state", "response_type", "code_challenge", "code_challenge_method", "scope", "resource"].iter().find(|name| fields.all(name).len() > 1) {
            return wrong("invalid_request", format!("{twice} is given more than once").into());
        }
        match fields.first("response_type") {
            Some("code") => {}
            Some(_) => return wrong("unsupported_response_type", "this server knows response_type code only".into()),
            None => return wrong("invalid_request", "response_type is code".into()),
        }
        let is_challenge = |text: &&str| (43..=128).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte));
        let Some(challenge) = fields.first("code_challenge").filter(is_challenge) else {
            return wrong("invalid_request", "code_challenge (PKCE) is required: 43 to 128 base64url characters".into());
        };
        if fields.first("code_challenge_method") != Some("S256") {
            return wrong("invalid_request", "code_challenge_method is S256".into());
        }
        if fields.first("resource").is_some_and(|named| !self.settings.is_resource(named)) {
            return wrong("invalid_target", format!("this server's tokens are for {} only", self.settings.resource).into());
        }

        let (kind, message) = if *person != caller.account {
            (Kind::PageAccount, "an app is let in for a person's own account: stop acting for the page account first".into())
        } else if !self.has_room(&caller.account, &app.id).await? {
            (Kind::TooMany, too_many().into())
        } else {
            let (rights, offline) = asked_for(fields.first("scope").unwrap_or_default());
            return Ok(Ok(Request { app, address, challenge: challenge.to_owned(), rights, offline, way }));
        };
        Ok(Err(Problem { kind, message, back: Some((way, "access_denied")) }))
    }

    async fn has_room(&self, account: &str, app: &str) -> Answer<bool> {
        let (account, app) = (account.to_owned(), app.to_owned());
        self.kit.look_at_all(move |everyone| Store::of(everyone).has_room(&account, &app)).await
    }

    /// The app of this id, whose document is read for `person` when that was not done just before.
    async fn find(&self, id: &str, person: &Arc<str>) -> Answer<Result<App, Problem>> {
        let unknown = |why: &'static str| Ok(Err(Problem::shown(Kind::UnknownApp, why)));
        let has_document = id.starts_with("https:");
        if has_document {
            if let Some(problem) = problem_of_address(id) {
                return unknown(problem);
            }
            let host = Url::parse(id).ok().and_then(|url| url.host_str().map(|host| host.trim_end_matches('.').to_owned())).unwrap_or_default();
            let of_hub = &self.kit.settings;
            if [&of_hub.origin, &of_hub.tiles].iter().any(|ours| ours.name() == Some(&host)) || (self.is_site)(&host) {
                // It would be shown under the server's own name.
                return unknown("its address is on this server's own host, where people publish files of their own");
            }
        }
        let asked = id.to_owned();
        let known = self.kit.look_at_all(move |everyone| Store::of(everyone).app(&asked)).await?;
        let now = self.kit.clock.now();
        match known {
            Some(app) if has_document == app.read_at.is_some() && app.read_at.is_none_or(|read| now < read + DOCUMENT_HOLDS) => return Ok(Ok(app)),
            _ if !has_document => return unknown("no app is registered with this id"),
            _ => {}
        }
        let document = match self.documents.read(id, person).await {
            Ok(document) => document,
            Err(why) => return Ok(Err(Problem::shown(Kind::AppUnreadable, why.to_string()))),
        };
        let id = id.to_owned();
        Ok(Ok(self.kit.change_all(move |everyone| Store::of(everyone).keep_document(&id, document)).await?))
    }

    /// Where a person goes back to, as the app asks for it, which has to be a place that it named before.
    fn way_back(&self, app: &App, asked: &[String]) -> Result<(String, ReturnAddress), String> {
        let to = match (asked, app.returns.as_slice()) {
            ([], [only]) | ([only], _) => only,
            ([], _) => return Err("the app names several return addresses, and the request says none".into()),
            _ => return Err("the request names more than one return address".into()),
        };
        let address = ReturnAddress::read(to).ok_or("the return address is not https (or http on this machine), or has a fragment")?;
        if !app.named(to, &address) {
            return Err("the request names a return address the app did not name".into());
        }
        self.may_return_to(&address)?;
        Ok((to.clone(), address))
    }

    /// One look at a time, and not too many, as each may have a document read.
    fn count_look(&self, caller: &Caller) -> Answer<()> {
        let count = self.looks.take(Arc::clone(&caller.account), self.kit.clock.now());
        count.map_err(|wait| Refusal::too_many(wait, "at most 20 looks at an app's request a minute; try again in a minute"))
    }
}

/// The rights that an app asks for, all of them when it names none, and whether it wants to come while the person is away.
/// Every app reads.
fn asked_for(scope: &str) -> (Vec<&'static str>, bool) {
    let names = |right: &str| scope.split(' ').any(|word| word == right);
    let names_none = !RIGHTS.into_iter().any(names);
    (RIGHTS.into_iter().filter(|&right| names_none || right == RIGHTS[0] || names(right)).collect(), names(OFFLINE))
}

/// One of [`RIGHTS`].
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "AppScope", extend("enum" = RIGHTS))]
struct Right(&'static str);

fn named(rights: Vec<&'static str>) -> Vec<Right> {
    rights.into_iter().map(Right).collect()
}

/// What the page shows of an app's request, or why the person cannot let that one in.
#[derive(Serialize, JsonSchema)]
#[serde(untagged, rename_all_fields = "camelCase")]
#[schemars(rename = "AuthorizationView")]
enum View {
    Asks {
        #[schemars(extend("const" = true))]
        ok: bool,
        app: ShownApp,
        returns_to: ReturnsTo,
        asked: Vec<Right>,
    },
    Cannot {
        #[schemars(extend("const" = false))]
        ok: bool,
        problem: Kind,
        message: Cow<'static, str>,
        /// Where they go back to, once that can be trusted.
        back: Option<String>,
    },
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(inline)]
struct ShownApp {
    name: String,
    /// The app is of whoever has this host, as its document is there.
    confirmed_host: Option<String>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct ReturnsTo {
    host: String,
    /// It is this very computer.
    loopback: bool,
}

async fn look(State(apps): State<Arc<Apps>>, caller: Caller, RawQuery(query): RawQuery) -> Answer<Json<View>> {
    apps.count_look(&caller)?;
    Ok(Json(match apps.read_request(query.as_deref().unwrap_or_default(), &caller).await? {
        Ok(Request { app, address, rights, .. }) => {
            let confirmed_host = app.read_at.and_then(|_| Url::parse(&app.id).ok()).map(|url| url.authority().to_owned());
            let returns_to = ReturnsTo { host: address.host().to_owned(), loopback: address.is_here() };
            View::Asks { ok: true, app: ShownApp { name: app.name, confirmed_host }, returns_to, asked: named(rights) }
        }
        Err(Problem { kind, message, back }) => {
            let back = back.map(|(way, error)| way.refused(error, &message));
            View::Cannot { ok: false, problem: kind, message, back }
        }
    }))
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "AuthorizationDecision")]
struct Decision {
    /// What the app asked for, as the page has it in its address.
    query: String,
    allow: bool,
    /// Otherwise all that it asked for.
    #[schemars(with = "Option<Vec<Right>>")]
    scopes: Option<Vec<String>>,
    #[serde(default)]
    password: Password,
}

/// Where the browser goes next, back to the app.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "AuthorizationAnswer")]
struct Onward {
    back: String,
}

async fn decide(State(apps): State<Arc<Apps>>, asks: Asks, sent: Body<Decision>) -> Answer<(Confirmed, Json<Onward>)> {
    apps.count_look(&asks.caller)?;
    let invalid = |what: String| Refusal::invalid("invalid_body", what);
    let Decision { query, allow, scopes, password } = sent.json(16 * 1024).await?;
    if query.len() > 8000 {
        return Err(invalid("query has at most 8000 characters".into()));
    }
    if scopes.iter().flatten().any(|scope| !RIGHTS.contains(&scope.as_str())) {
        return Err(invalid(format!("scopes lists some of {}", RIGHTS.join(", "))));
    }
    let request = match apps.read_request(query.strip_prefix('?').unwrap_or(&query), &asks.caller).await? {
        Ok(request) => request,
        Err(Problem { back: Some((way, _)), .. }) if !allow => return Ok(not_confirmed(way.not_allowed())),
        Err(problem) => return Err(problem.refusal()),
    };
    if !allow {
        return Ok(not_confirmed(request.way.not_allowed()));
    }
    let allows = |right: &&str| scopes.as_ref().is_none_or(|scopes| scopes.iter().any(|scope| scope == right));
    if !allows(&RIGHTS[0]) {
        return Err(invalid(format!("scopes: reading the board ({}) is part of every app's access", RIGHTS[0])));
    }
    if scopes.iter().flatten().any(|scope| !request.rights.contains(&scope.as_str())) {
        return Err(invalid(format!("scopes: the app asked for {} only", request.rights.join(" "))));
    }

    let caller = asks.caller.clone();
    let confirmed = apps.kit.confirm(asks, password, Place::Apps).await?;
    let words: Vec<_> = RIGHTS.into_iter().filter(allows).filter(|right| request.rights.contains(right)).chain(request.offline.then_some(OFFLINE)).collect();
    let yes = Yes {
        account: caller.account.to_string(),
        app: request.app,
        returns_to: request.way.to.clone(),
        host: request.address.host().to_owned(),
        challenge: request.challenge,
        scope: words.join(" "),
    };
    let code = apps.kit.change_all(move |everyone| {
        caller.still(everyone)?;
        let store = Store::of(everyone);
        if store.has_room(&yes.account, &yes.app.id)? { store.code_for(&yes) } else { Err(Refusal::conflict("too_many_apps", too_many())) }
    });
    Ok((confirmed, Json(Onward { back: request.way.with(&[("code", &code.await?)]) })))
}

/// Nobody has to confirm that they do not let an app in.
fn not_confirmed(back: String) -> (Confirmed, Json<Onward>) {
    (Confirmed::default(), Json(Onward { back }))
}

/// The apps that a person let in.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "AppGrants")]
struct LetIn {
    /// Where an app finds the board.
    address: String,
    grants: Vec<ShownGrant>,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "AppGrant")]
struct ShownGrant {
    id: String,
    app: String,
    returns_to: String,
    scopes: Vec<Right>,
    created_at: Time,
    last_used_at: Option<Time>,
}

impl From<Grant> for ShownGrant {
    fn from(Grant { id, app_name, host, rights, given, used }: Grant) -> Self {
        Self { id, app: app_name, returns_to: host, scopes: named(rights), created_at: given, last_used_at: used }
    }
}

async fn list(State(apps): State<Arc<Apps>>, caller: Caller) -> Answer<Json<LetIn>> {
    let grants = apps.kit.look_at_all(move |everyone| Store::of(everyone).grants(&caller.account)).await?;
    Ok(Json(LetIn { address: apps.settings.resource.clone(), grants: grants.into_iter().map(ShownGrant::from).collect() }))
}

async fn take_away(State(apps): State<Arc<Apps>>, caller: Caller, Path(grant): Path<String>) -> Answer<Json<Done>> {
    let was_there = apps.kit.change_all(move |everyone| {
        caller.still(everyone)?;
        Store::of(everyone).take_away(&caller.account, &grant)
    });
    if was_there.await? { Ok(Json(Done::IT_IS)) } else { Err(Refusal::missing("not_found", "this app has no access to your board (any more)")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_way_back_keeps_what_the_app_wrote() {
        let way = |to: &str, state: Option<&str>| WayBack { to: to.into(), state: state.map(Into::into), issuer: "https://tilee.example".into() }.with(&[("code", "a b&c")]);
        assert_eq!(way("https://claude.ai/cb", Some("x=1 ü")), "https://claude.ai/cb?code=a+b%26c&state=x%3D1+%C3%BC&iss=https%3A%2F%2Ftilee.example");
        assert_eq!(way("https://claude.ai/cb?a=%20b", None), "https://claude.ai/cb?a=%20b&code=a+b%26c&iss=https%3A%2F%2Ftilee.example");
        assert_eq!(way("https://claude.ai/cb?", None), "https://claude.ai/cb?code=a+b%26c&iss=https%3A%2F%2Ftilee.example");
    }

    #[test]
    fn an_app_that_names_no_right_asks_for_all() {
        assert_eq!(asked_for(""), (RIGHTS.to_vec(), false));
        assert_eq!(asked_for("openid offline_access"), (RIGHTS.to_vec(), true));
        assert_eq!(asked_for("board:assistant x"), (vec!["board:read", "board:assistant"], false));
    }
}

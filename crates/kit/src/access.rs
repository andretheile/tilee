//! The hub's routes, and who may use each. That is said where a route is made, and nowhere else: one that does not say
//! it cannot be made.

use std::collections::HashMap;
use std::ops::BitOr;
use std::panic::AssertUnwindSafe;
use std::pin::Pin;
use std::sync::Arc;

use axum::Router;
use axum::extract::{Request, State};
use axum::handler::Handler;
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri, header};
use axum::middleware::{Next, from_fn_with_state};
use axum::response::{IntoResponse, Response};
use axum::routing::{MethodRouter, any};
use futures_util::FutureExt as _;
use tower_service::Service as _;

use crate::caller::{By, Caller, RunKind};
use crate::clients::Client;
use crate::refusal::{Answer, Broke, Refusal};
use crate::typed::{self, Call, Methods};
use crate::{Kit, secrets};

/// Who may use a route: some of these, joined with `|`.
///
/// The runs of the account's agents are not among them, as their paths are in a table that the workspace's own socket
/// asks too: [`RunKind::may`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Who(u16);

impl Who {
    /// A person who is signed in, or acts for a page account; the one user of a hub without accounts.
    pub const PERSON: Self = Self(1);
    /// The account's workspace.
    pub const WORKSPACE: Self = Self(1 << 1);
    /// The same, and also while the account is being deleted, when its workspace may do nothing else.
    pub const LEAVING_WORKSPACE: Self = Self(1 << 2 | Self::WORKSPACE.0);
    /// A connector of the account.
    pub const CONNECTOR: Self = Self(1 << 3);
    /// An app that the person let read the board.
    pub const READING_APP: Self = Self(1 << 4);
    /// An app that the person let change the board.
    pub const WRITING_APP: Self = Self(1 << 5);
    /// Everybody, signed in or not. What they are given may depend on who they are.
    pub const ANYBODY: Self = Self(1 << 6);
    /// The same, for what strangers find: a client asks for all such routes together at most so often.
    pub const STRANGERS: Self = Self(1 << 7 | Self::ANYBODY.0);
    /// Another service, which the route itself judges by what it sends. Nobody is signed in here: neither a cookie nor
    /// where the request comes from is looked at.
    pub const SERVICE: Self = Self(1 << 8);
    /// The same, with the limit of [`Self::STRANGERS`].
    pub const STRANGE_SERVICE: Self = Self(1 << 7 | Self::SERVICE.0);
    /// The same, for a source, whose token is taken on no other route.
    pub const SOURCE: Self = Self(1 << 9 | Self::STRANGE_SERVICE.0);

    /// A person who runs the server ([`Caller::runs_server`]).
    pub const OPERATOR: Self = Self(1 << 10 | Self::PERSON.0);

    const LIMITED: Self = Self(1 << 7);

    /// Whether it has all of `other`.
    #[must_use]
    pub const fn has(self, other: Self) -> bool {
        self.0 & other.0 == other.0
    }

    /// The same without a source, whose token is for one method alone.
    const fn but_sources(self) -> Self {
        Self(self.0 & !(1 << 9))
    }

    /// Nobody has to sign in.
    const fn is_open(self) -> bool {
        self.has(Self::ANYBODY) || self.has(Self::SERVICE)
    }
}

impl BitOr for Who {
    type Output = Self;

    fn bitor(self, other: Self) -> Self {
        Self(self.0 | other.0)
    }
}

/// A token that a request came with, of a kind that an area gives out.
#[derive(Clone, Debug)]
pub struct Token {
    pub secret: String,
    /// Whom the route is for.
    pub route: Who,
}

type Knows = Arc<dyn Fn(Token) -> Pin<Box<dyn Future<Output = Answer<Caller>> + Send>> + Send + Sync>;

/// The routes of an area, and the tokens it gives out.
#[derive(Clone, Default)]
pub struct Routes {
    routes: Vec<Route>,
    tokens: Vec<(&'static str, Knows)>,
    others: Option<Route>,
}

#[derive(Clone)]
struct Route {
    path: String,
    who: Who,
    methods: MethodRouter,
    /// What of them says what it takes and gives.
    calls: Vec<Call>,
}

impl Routes {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds `methods` at `path` (`/api/data/{tile}`), for whoever `who` says. A path may be added several times, each
    /// time with other methods.
    #[must_use]
    pub fn at(mut self, path: &str, who: Who, methods: impl Into<Methods>) -> Self {
        let Methods { router: methods, calls } = methods.into();
        self.routes.push(Route { path: path.to_owned(), who, methods, calls });
        self
    }

    /// Answers every path outside of `/api/` that has no route.
    #[must_use]
    pub fn otherwise<T: 'static>(mut self, who: Who, answers: impl Handler<T, ()>) -> Self {
        self.others = Some(Route { path: "/{*rest}".to_owned(), who, methods: any(answers), calls: Vec::new() });
        self
    }

    /// Has `knows` say who comes with a token that begins with `prefix`, or refuse it. It is asked for every request, so
    /// a token that was replaced holds no longer.
    #[must_use]
    pub fn takes<F>(mut self, prefix: &'static str, knows: impl Fn(Token) -> F + Send + Sync + 'static) -> Self
    where
        F: Future<Output = Answer<Caller>> + Send + 'static,
    {
        self.tokens.push((prefix, Arc::new(move |token| Box::pin(knows(token)))));
        self
    }

    #[must_use]
    pub fn and(mut self, others: Self) -> Self {
        self.routes.extend(others.routes);
        self.tokens.extend(others.tokens);
        self.others = self.others.or(others.others);
        self
    }

    /// Whether what a route answered is what it says that it gives, for the tests of an area. Of one that does not say it
    /// anything is right.
    ///
    /// # Errors
    /// What is wrong with it.
    pub fn gives(&self, method: &str, path: &str, answer: &serde_json::Value) -> Result<(), String> {
        let path = path.split('?').next().unwrap_or_default();
        let is_at = |route: &&Route| {
            let (mut asked, mut parts) = (path.split('/'), route.path.split('/'));
            parts.by_ref().all(|part| part.starts_with("{*") || asked.next().is_some_and(|asked| part == asked || part.starts_with('{')))
                && (route.path.contains("{*") || asked.next().is_none())
        };
        // One that names a part comes before one that takes any.
        let mut at: Vec<_> = self.routes.iter().filter(is_at).collect();
        at.sort_by_key(|route| route.path.matches('{').count());
        let call = at.iter().flat_map(|route| &route.calls).find(|call| call.method.eq_ignore_ascii_case(method));
        call.map_or(Ok(()), |call| typed::answer(call, answer))
    }

    /// Those of them that say what they take and give ([`crate::typed`]), as the page's `shell/src/server/api.ts`.
    #[must_use]
    pub fn as_typescript(&self) -> String {
        typed::written(self.routes.iter().flat_map(|Route { path, calls, .. }| calls.iter().map(|call| (path.as_str(), call))))
    }

    /// As the hub serves them at the page's address. Under `/api/` only somebody who is signed in hears that a path is none,
    /// and that a path does not take a method only whoever may use it with another one.
    pub fn serve(self, kit: &Arc<Kit>) -> Router {
        let nothing_at = |path: &str, who| Self::new().at(path, who, any(nothing));
        let nowhere = ["/api", "/api/", "/api/{*rest}"].map(|path| nothing_at(path, Who::PERSON));
        let all = nowhere.into_iter().fold(self.and(nothing_at("/api/workspace/{*rest}", Who::WORKSPACE)), Self::and);
        let mut whose: HashMap<&str, Who> = HashMap::new();
        for Route { path, who, .. } in all.routes.iter().filter(|route| route.path.starts_with("/api/")) {
            whose.entry(path).and_modify(|all| *all = *all | *who).or_insert(*who);
        }
        let no_method = whose.into_iter().fold(Self::new(), |routes, (path, who)| routes.and(nothing_at(path, who.but_sources())));
        all.served(no_method, kit)
    }

    /// The same at another address of the hub, which has no API.
    pub fn serve_elsewhere(self, kit: &Arc<Kit>) -> Router {
        self.served(Self::new(), kit)
    }

    /// `no_method` answers at the paths where not everybody hears that they do not take a method. Everywhere else a token of
    /// the hub is refused for such a method, as it is where nobody has to sign in.
    fn served(self, no_method: Self, kit: &Arc<Kit>) -> Router {
        let mut no_method = Self { tokens: self.tokens.clone(), ..no_method }.otherwise(Who::SERVICE, nothing).guarded(kit);
        self.guarded(kit).method_not_allowed_fallback(move |request: Request| no_method.call(request))
    }

    fn guarded(self, kit: &Arc<Kit>) -> Router {
        let tokens = Arc::new(self.tokens);
        let guard = |Route { path, who, methods, .. }: Route| {
            let gate = Gate { kit: Arc::clone(kit), tokens: Arc::clone(&tokens), who, path: path.clone() };
            (path, methods.layer(from_fn_with_state(Arc::new(gate), enter)))
        };
        let mut router = Router::new();
        for (path, methods) in self.routes.into_iter().map(guard) {
            router = router.route(&path, methods);
        }
        match self.others {
            Some(others) => router.fallback_service(guard(others).1),
            None => router,
        }
    }
}

async fn nothing(method: Method, uri: Uri) -> Refusal {
    Refusal::missing("not_found", format!("no endpoint {method} {}", uri.path()))
}

/// A call from inside of the hub for a caller who is known, such as an app's tool that uses the board. Nothing from
/// outside can set it.
#[derive(Clone)]
pub struct Inside(pub Caller);

struct Gate {
    kit: Arc<Kit>,
    tokens: Arc<Vec<(&'static str, Knows)>>,
    who: Who,
    /// The route's, for the log: a path itself may have a secret in it.
    path: String,
}

const ROBOTS: HeaderName = HeaderName::from_static("x-robots-tag");

async fn enter(State(gate): State<Arc<Gate>>, request: Request, next: Next) -> Response {
    let (mut head, body) = request.into_parts();
    let (method, is_api) = (head.method.clone(), head.uri.path().starts_with("/api/"));
    let mut caller = None;
    let mut renewed = None;
    let mut response = match gate.admit(&head).await {
        Ok(Admitted { by, cookie }) => {
            renewed = cookie;
            head.extensions.insert(gate.kit.tuning.clone());
            if let Some(by) = by {
                caller = Some(Arc::clone(&by.account));
                head.extensions.insert(by);
            }
            let answered = AssertUnwindSafe(next.run(Request::from_parts(head, body))).catch_unwind().await;
            answered.unwrap_or_else(|_| Refusal::impossible("the route panicked").into_response())
        }
        Err(refusal) => refusal.into_response(),
    };
    if let Some(Broke(why)) = response.extensions().get() {
        gate.kit.log.warn("request-failed", &[("method", &method), ("route", &gate.path), ("error", why)]);
    }
    if response.status() == StatusCode::TOO_MANY_REQUESTS && is_api {
        gate.kit.happened("request.limited", [("account", caller.as_deref().into())]);
    }
    let headers = response.headers_mut();
    // The route may have begun another session, or ended this one.
    if let Some(cookie) = renewed.filter(|cookie| !sets(headers, name_of(cookie))) {
        headers.append(header::SET_COOKIE, cookie);
    }
    if is_api {
        headers.entry(header::CACHE_CONTROL).or_insert(HeaderValue::from_static("no-store"));
    }
    if gate.who.has(Who::LIMITED) {
        headers.entry(ROBOTS).or_insert(HeaderValue::from_static("noindex, nofollow"));
    }
    response
}

fn name_of(cookie: &HeaderValue) -> &[u8] {
    cookie.as_bytes().split(|byte| *byte == b'=').next().unwrap_or_default()
}

/// Whether an answer has the browser keep or forget the cookie of this name.
fn sets(headers: &HeaderMap, name: &[u8]) -> bool {
    headers.get_all(header::SET_COOKIE).iter().any(|cookie| name_of(cookie) == name)
}

struct Admitted {
    by: Option<Caller>,
    /// A session was used, and the browser is to keep it as long again.
    cookie: Option<HeaderValue>,
}

impl Gate {
    async fn admit(&self, request: &Parts) -> Answer<Admitted> {
        let (kit, who, headers) = (&self.kit, self.who, &request.headers);
        if let Some(Inside(caller)) = request.extensions.get() {
            self.judge(Some(caller), request)?;
            return Ok(Admitted { by: Some(caller.clone()), cookie: None });
        }
        let is_local = kit.settings.is_local();
        let sent = headers.get(header::AUTHORIZATION).map(|value| value.to_str().unwrap_or_default());
        if !is_local && let Some(sent) = sent {
            // Valid or not: a source's token opens nothing else, and what needs no sign-in is for people and other
            // services, so that a run cannot hand anything to somebody else through it.
            if is_source_token(sent) && !who.has(Who::SOURCE) {
                return Err(Refusal::forbidden("token_not_allowed", FOR_SOURCES));
            }
            if who.is_open() && has_own_token(sent) {
                return Err(Refusal::forbidden("token_not_allowed", NO_TOKEN_HERE));
            }
        }
        if who.has(Who::LIMITED) {
            let client = request.extensions.get().copied().unwrap_or(Client::Unknown);
            kit.count_stranger(client)?;
        }
        if who.has(Who::SERVICE) {
            return Ok(Admitted { by: None, cookie: None });
        }

        let changes = !matches!(request.method, Method::GET | Method::HEAD | Method::OPTIONS);
        let origin = headers.get(header::ORIGIN);
        if changes && let Some(origin) = origin.filter(|origin| *origin != kit.settings.origin.as_str()) {
            return Err(Refusal::forbidden("forbidden_origin", format!("requests from {} are not allowed", String::from_utf8_lossy(origin.as_bytes()))));
        }
        let admitted = match sent {
            _ if is_local => Admitted { by: Some(Caller::local()), cookie: None },
            // A request with a token is judged by it alone, and a cookie beside it is not looked at.
            Some(sent) if !who.is_open() => Admitted { by: Some(self.token(sent).await?), cookie: None },
            _ => self.session(headers).await?,
        };
        if changes && origin.is_none() && matches!(admitted.by, Some(Caller { by: By::Session { .. }, .. })) {
            return Err(Refusal::forbidden("forbidden_origin", "a signed-in request that changes something must carry an Origin header"));
        }
        self.judge(admitted.by.as_ref(), request)?;
        Ok(admitted)
    }

    async fn token(&self, sent: &str) -> Answer<Caller> {
        let secret = bearer(sent).unwrap_or_default();
        match self.tokens.iter().find(|(prefix, _)| secret.starts_with(prefix)) {
            Some((_, knows)) => knows(Token { secret: secret.to_owned(), route: self.who }).await,
            None => Err(Refusal::unknown("invalid_token", "the workspace token is not valid (it may have been replaced or revoked)")),
        }
    }

    async fn session(&self, headers: &HeaderMap) -> Answer<Admitted> {
        let nobody = Admitted { by: None, cookie: None };
        let Some(secret) = self.kit.session.of(headers) else { return Ok(nobody) };
        let session: Arc<str> = secrets::hash(secret).into();
        let of = Arc::clone(&session);
        let Some(found) = self.kit.look_at_all(move |everyone| Ok(everyone.signed_in(&of)?)).await? else { return Ok(nobody) };
        let cookie = found.renewed.then(|| self.kit.session.keep(secret));
        let runs_server = self.kit.settings.is_run_by(&found.person.handle);
        let person: Arc<str> = found.person.id.into();
        let account = found.acting_as.map_or_else(|| Arc::clone(&person), |page| page.id.into());
        Ok(Admitted { by: Some(Caller::signed_in(account, person, session, runs_server)), cookie })
    }

    fn judge(&self, caller: Option<&Caller>, request: &Parts) -> Answer<()> {
        let who = self.who;
        if who.has(Who::ANYBODY) {
            return Ok(());
        }
        // Whose token such a route is for.
        let (its, needed) = if who.has(Who::WORKSPACE) {
            ("this path is for the workspace runner, which uses its token", "send the workspace token: Authorization: Bearer bw_...")
        } else {
            ("this path is for a connector, which uses its token", "send the connector token: Authorization: Bearer bc_...")
        };
        let Some(caller) = caller else {
            return Err(if who.has(Who::PERSON) { Refusal::unknown("not_signed_in", "sign in first") } else { Refusal::unknown("token_required", needed) });
        };
        let (may, scope) = match &caller.by {
            By::Local => return Ok(()),
            By::Session { .. } if who.has(Who::OPERATOR) && !caller.runs_server() => {
                return Err(Refusal::forbidden("not_admin", "only the administrators of this server may do this"));
            }
            By::Session { .. } => (who.has(Who::PERSON), None),
            By::Workspace { .. } => (who.has(Who::WORKSPACE), who.has(Who::PERSON).then_some("a workspace token may only use the data, check and workspace paths")),
            By::Connector { .. } => (who.has(Who::CONNECTOR), Some(FOR_CONNECTORS)),
            By::Run(run) => {
                let scope = match run.kind {
                    RunKind::Builder => FOR_BUILDERS,
                    RunKind::Assistant => FOR_ASSISTANTS,
                    RunKind::Routine(_) => FOR_ROUTINES,
                };
                (run.kind.may(&request.method, request.uri.path()), Some(scope))
            }
            By::App { scopes } => {
                let reads = matches!(request.method, Method::GET | Method::HEAD);
                let (needs, scope) = if reads { (Who::READING_APP, "board:read") } else { (Who::WRITING_APP, "board:write") };
                if who.has(needs) && !scopes.iter().any(|has| has == scope) {
                    let what = if reads { "read" } else { "change" };
                    return Err(Refusal::forbidden("insufficient_scope", format!("the person did not let this app {what} their board ({scope})")));
                }
                (who.has(needs), Some(FOR_APPS))
            }
        };
        match scope {
            _ if may => Ok(()),
            Some(scope) => Err(Refusal::forbidden("token_not_allowed", scope)),
            None => Err(Refusal::forbidden("token_required", its)),
        }
    }
}

/// The token that a header `Authorization` with this in it sends: `Bearer …`, of one word.
#[must_use]
pub fn bearer(sent: &str) -> Option<&str> {
    let (scheme, token) = sent.split_once(|c: char| c.is_ascii_whitespace())?;
    let token = token.trim();
    (scheme.eq_ignore_ascii_case("bearer") && !token.contains(|c: char| c.is_ascii_whitespace())).then_some(token)
}

/// By its exact form, as a service that sends something else that merely begins like it is judged as any other.
fn is_source_token(sent: &str) -> bool {
    let is_secret = |text: &str| text.len() == 43 && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'));
    bearer(sent).and_then(|token| token.strip_prefix("bs_")).is_some_and(is_secret)
}

/// Whether a word in it begins like a token of a workspace, a run or a connector.
fn has_own_token(sent: &str) -> bool {
    let mut words = sent.split(|c: char| c.is_whitespace() || matches!(c, ',' | ';' | ':' | '='));
    words.any(|word| ["bw_", "br_", "bc_"].iter().any(|prefix| word.strip_prefix(prefix).is_some_and(|rest| !rest.is_empty())))
}

const NO_TOKEN_HERE: &str = "a path that needs no sign-in takes no token of this board (a workspace or run token); it is for people and outside services, and a run cannot hand anything to another user through it";
const FOR_SOURCES: &str = "a source's token publishes a widget, a widget's data or a site of its own account, with PUT on /api/publish/widgets/<name>, /api/publish/widgets/<name>/data and /api/publish/sites/<name>, and does nothing else; it reads nothing";
const FOR_CONNECTORS: &str = "a connector's token reads its trigger stream and answers it, reads the tiles it runs and their files, reports its secrets' names and its scripts' runs, reads and writes the data of the tiles it runs and says their lines in Today; nothing else";
const FOR_ASSISTANTS: &str = "an assistant's run token in a chat may read what the workspace may read, write the data of the user's own widgets, shared ones included, read and write the data of a widget another user shares with the user (writing only when it is shared to edit), undo the last change the user's assistant made to such data, propose new data for a widget that waits for the user's yes, read and write the Now zone and routines, read the user's rules of what must fit and propose one, send its run's build suggestion, tell the person something through the channels they chose, propose a value for a project's setting, read the summary of the board, and list and remove the files given to the person; nothing else";
const FOR_ROUTINES: &str = "a routine's run token may do what an assistant's may in a chat, except that it writes the user's shared widgets only where the user let the routine write them, never reads or writes a widget another user shares (/api/shared is not for it) or proposes data for one, and never undoes a change or proposes a rule; the routine the user chose to arrange the board also sends the day's order; nothing else";
const FOR_BUILDERS: &str = "a builder's run token may read what the workspace may read, write the data of the user's own widgets, shared ones included, read and write the Now zone and routines, list and remove the files given to the person, propose a value for a project's setting, ask for a refresh, read the names of secrets, search the user's own widgets and the library, read the library, check a prepared copy and offer entries under its answer; it never offers, takes or withdraws, and never reads or writes a widget another user shares; the runner's own paths and a session's are not for it";
const FOR_APPS: &str = "an app may read and write the data of the user's own tiles and of tiles others share with the user (writing only where shared to edit), read the user's shares, read and set Today and the assistant's note, list routines and propose one; nothing else";

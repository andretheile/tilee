//! A site on its way to a browser, at each of the addresses that it has.
//!
//! It may load its own files and nothing else, and it has no origin at all: its policy keeps it in a sandbox. So it reads no
//! cookie, reaches no API of the hub, and sees no tile and no other site. The policy names the site's own address as the
//! only source, as `'self'` would be everything at the tiles' address. That address is put together from checked parts
//! alone, and only once they were checked. What refuses something names nothing of what was asked for.

use std::future::ready;
use std::sync::Arc;

use axum::Router;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri, header};
use axum::middleware::{Next, from_fn, map_response};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use percent_encoding::percent_decode_str;
use tilee_boards::View;
use tilee_kit::clients::Client;
use tilee_kit::limits::Rate;
use tilee_kit::{Refusal, Routes, Who};
use tilee_rules::addresses::Handle;
use tilee_rules::names::TileName;
use tilee_rules::site::content_type;
use tilee_sites::Index;
use tilee_storage::State as Stands;
use tower_service::Service as _;

use super::Sites;
use super::kept::{Says, Which};
use crate::instead::TOO_OFTEN;

/// What a site may do in a frame. As a page of its own it may save a file besides, that it made for whoever looks at it.
const SANDBOX: &str = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox";

/// Why somebody does not get what they asked for, in words that say nothing of what there is.
#[derive(Debug)]
pub enum Refused {
    Nothing,
    /// The address was not made here, or holds no longer.
    NotValid,
    /// Something else than reading.
    NotAllowed,
    TooOften,
    Broke(Refusal),
}

impl From<Refusal> for Refused {
    fn from(refusal: Refusal) -> Self {
        Self::Broke(refusal)
    }
}

impl IntoResponse for Refused {
    fn into_response(self) -> Response {
        match self {
            Self::Nothing => (StatusCode::NOT_FOUND, "Not found").into_response(),
            Self::NotValid => (StatusCode::FORBIDDEN, "This address of a site is not valid or has expired.").into_response(),
            Self::NotAllowed => (StatusCode::METHOD_NOT_ALLOWED, "Method not allowed").into_response(),
            Self::TooOften => (StatusCode::TOO_MANY_REQUESTS, [(header::RETRY_AFTER, "60")], TOO_OFTEN).into_response(),
            Self::Broke(refusal) => refusal.into_response(),
        }
    }
}

/// Where a site is looked at.
struct At<'a> {
    /// The address of its files, with a slash at the end. It goes into the policy as it is.
    base: &'a str,
    /// What was asked for below that, as it was sent.
    rest: &'a str,
    by: By,
}

enum By {
    /// Whoever has it on their board, in a frame there.
    Owner,
    /// Everybody, also as a page of its own.
    Everybody { indexed: bool },
}

/// What a request says that matters here.
struct Asked<'a> {
    client: Client,
    uri: &'a Uri,
    headers: &'a HeaderMap,
}

impl Sites {
    /// What is at the tiles' address.
    pub fn served(self: &Arc<Self>) -> Routes {
        let nothing = async || Refused::Nothing;
        let own = async |State(sites): State<Arc<Self>>, client: Client, uri: Uri, headers: HeaderMap| sites.own(Asked { client, uri: &uri, headers: &headers }).await;
        let public = async |State(sites): State<Arc<Self>>, client: Client, uri: Uri, headers: HeaderMap| sites.public(Asked { client, uri: &uri, headers: &headers }).await;
        Routes::new().at("/site/{*rest}", Who::SERVICE, get(own).fallback(nothing).with_state(Arc::clone(self))).at(
            "/sites/{*rest}",
            Who::SERVICE,
            get(public).fallback(nothing).with_state(Arc::clone(self)),
        )
    }

    /// Answers with a site under a host that it was given, where nothing else is, and with `tiles` under every other.
    pub(crate) fn at_their_hosts(self: &Arc<Self>, tiles: Router) -> Router {
        let sites = Arc::clone(self);
        let site = move |method: Method, client: Client, uri: Uri, headers: HeaderMap| {
            let sites = Arc::clone(&sites);
            async move { sites.at_a_host(&method, Asked { client, uri: &uri, headers: &headers }).await }
        };
        let refused = tilee_web::refused(&self.kit.settings.origin);
        let site = Routes::new().otherwise(Who::SERVICE, site).serve_elsewhere(&self.kit).layer(map_response(move |answer| ready(barred(answer, &refused))));
        let sites = Arc::clone(self);
        tiles.layer(from_fn(move |request: Request, next: Next| {
            let site = sites.hosts.given(&host(request.headers())).map(|_| site.clone());
            async move {
                let Some(mut site) = site else { return next.run(request).await };
                let Ok(answer) = site.call(request).await;
                answer
            }
        }))
    }

    /// `/site/<account>/<name>/<view>/<signed>/…`, where an account sees a site of its own.
    async fn own(&self, asked: Asked<'_>) -> Result<Response, Refused> {
        // Counted before the address is read, as anybody can make one up.
        self.count(&self.own, asked.client)?;
        let path = asked.uri.path();
        let mut parts = path.splitn(7, '/').skip(2);
        let mut part = || parts.next().unwrap_or_default();
        let (account, name, view, signed) = (part(), part(), part(), part());
        let name = TileName::try_from(name).map_err(|_| Refused::Nothing)?;
        let which = Which { account: account.into(), view: View::named(view).ok_or(Refused::Nothing)?, name };
        let version = self.kept.addresses().version(&which, signed).ok_or(Refused::NotValid)?;
        // It is all as this hub made it from here on.
        let whose = Arc::clone(&which.account);
        if self.kit.look_at_all(move |everyone| Ok(everyone.state(&whose)?)).await? != Stands::Served {
            return Err(Refused::Nothing);
        }
        // Of another version the board has the new address already.
        let index = self.kept.find(&which).await?.filter(|index| index.version == version).ok_or(Refused::Nothing)?;
        let Some(rest) = parts.next() else { return Ok(with_slash(asked.uri)) };
        let base = format!("{}/site/{account}/{}/{view}/{signed}/", self.kit.settings.tiles, which.name);
        self.file(asked.headers, &which, &index, At { base: &base, rest, by: By::Owner }).await
    }

    /// `/sites/<handle>/<name>/…`, where everybody sees it.
    async fn public(&self, asked: Asked<'_>) -> Result<Response, Refused> {
        self.count(&self.strangers, asked.client)?;
        let mut parts = asked.uri.path().splitn(5, '/').skip(2);
        let mut part = || parts.next().unwrap_or_default();
        let (Ok(handle), Ok(name)) = (Handle::try_from(part()), TileName::try_from(part())) else { return Err(Refused::Nothing) };
        let owner = self.kit.look_at_all(move |everyone| Ok(everyone.called(&handle)?)).await?.ok_or(Refused::Nothing)?;
        self.published(asked, &owner.id.into(), &name, None, parts.next()).await
    }

    /// The same under a host of its own.
    async fn at_a_host(&self, method: &Method, asked: Asked<'_>) -> Result<Response, Refused> {
        if !matches!(*method, Method::GET | Method::HEAD) {
            return Err(Refused::NotAllowed);
        }
        self.count(&self.strangers, asked.client)?;
        let given = self.hosts.given(&host(asked.headers)).ok_or(Refused::Nothing)?;
        let scheme = if self.kit.settings.tiles.is_https() { "https" } else { "http" };
        // As the operator's command checked it, and not as the request writes it.
        let base = format!("{scheme}://{}/", given.host);
        let rest = asked.uri.path().trim_start_matches('/').to_owned();
        self.published(asked, &given.account.into(), &given.name, Some(&base), Some(&rest)).await
    }

    /// A site for everybody, at `base` or else at the address that it has at the tiles'.
    async fn published(&self, asked: Asked<'_>, owner: &Arc<str>, name: &TileName, base: Option<&str>, rest: Option<&str>) -> Result<Response, Refused> {
        let board = self.boards.board(owner, View::Published).await?;
        let site = self.kept.public(owner, board, name).await?.ok_or(Refused::Nothing)?;
        let Some(rest) = rest else { return Ok(with_slash(asked.uri)) };
        let which = Which { account: Arc::clone(owner), view: View::Published, name: name.clone() };
        let at = At { base: base.unwrap_or(&site.address), rest, by: By::Everybody { indexed: site.indexed } };
        self.file(asked.headers, &which, &site.index, at).await
    }

    async fn file(&self, asked: &HeaderMap, which: &Which, index: &Index, At { base, rest, by }: At<'_>) -> Result<Response, Refused> {
        let path = path_below(rest, Says::of(index)?.entry).ok_or(Refused::Nothing)?;
        let (file, kind) = index.files.get(&path).zip(content_type(&path)).ok_or(Refused::Nothing)?;
        let policy = self.policy(base, &by);
        let mut headers = tilee_web::apart(&policy, if let By::Owner = by { "private, max-age=604800, immutable" } else { "no-cache" });
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(kind));
        if let Ok(etag) = HeaderValue::try_from(format!("\"{}\"", file.tag)) {
            headers.insert(header::ETAG, etag);
        }
        if !matches!(by, By::Everybody { indexed: true }) {
            headers.insert(HeaderName::from_static("x-robots-tag"), HeaderValue::from_static("noindex, nofollow"));
        }
        let file = self.kept.file(which, &index.version, &path)?;
        // It is gone when the site was replaced this moment.
        tilee_web::send(asked, &file, headers).await.map_err(|refusal| if refusal.status() == StatusCode::NOT_FOUND { Refused::Nothing } else { refusal.into() })
    }

    /// Its own files, what is written in its pages, and pictures, fonts and workers that they made; nothing from anywhere
    /// else, no frame, no form that is sent, no plugin.
    fn policy(&self, base: &str, by: &By) -> String {
        let (page, saves) = (&self.kit.settings.origin, if let By::Owner = by { "" } else { " allow-downloads" });
        format!(
            "default-src 'none'; script-src {base} 'unsafe-inline'; style-src {base} 'unsafe-inline'; img-src {base} data: blob:; font-src {base} data:; connect-src {base}; \
             media-src {base} data: blob:; manifest-src {base}; worker-src blob:; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri {base}; \
             frame-ancestors {page}; sandbox {SANDBOX}{saves}"
        )
    }

    fn count(&self, of: &Rate<Client>, client: Client) -> Result<(), Refused> {
        of.take(client, self.kit.clock.now()).map_err(|_| Refused::TooOften)
    }
}

/// Where a site has a page, the browser has to know the folder it is in.
fn with_slash(uri: &Uri) -> Response {
    let query = uri.query().map(|query| format!("?{query}")).unwrap_or_default();
    (StatusCode::PERMANENT_REDIRECT, [(header::LOCATION, format!("{}/{query}", uri.path()))]).into_response()
}

/// Whoever refused something here, the answer has a browser do nothing.
pub(crate) fn barred(mut answer: Response, refused: &HeaderMap) -> Response {
    if answer.status().is_client_error() || answer.status().is_server_error() {
        for (name, value) in refused {
            answer.headers_mut().insert(name, value.clone());
        }
    }
    answer
}

fn host(headers: &HeaderMap) -> String {
    headers.get(header::HOST).and_then(|host| host.to_str().ok()).unwrap_or_default().to_ascii_lowercase()
}

/// The path of a file, from what is asked for below the address of its site. Only the site's own address opens its first
/// page; no other folder has one.
fn path_below(rest: &str, entry: String) -> Option<String> {
    if rest.is_empty() {
        return Some(entry);
    }
    // One part of the address is one part of the path, so a slash that is written in it separates nothing.
    let parts = rest.split('/').map(|part| percent_decode_str(part).decode_utf8().ok().filter(|part| !part.contains('/')));
    Some(parts.collect::<Option<Vec<_>>>()?.join("/"))
}

//! The scripts that tiles load, under the paths that they have at the code hosts. `tilee-scripts` fetches and keeps them.
//!
//! What is sent from here is a script and never a document: its type is fixed, it may do nothing as a page and be framed
//! nowhere, and it is not sent to a browser that wants it as something else.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, Uri, header};
use axum::response::{IntoResponse as _, Response};
use axum::routing::get;
use tilee_kit::clients::Client;
use tilee_kit::limits::Rate;
use tilee_kit::{Answer, Kit, Refusal, Routes, Who};
use tilee_scripts::{Found, Scripts};
use tilee_web::{ForAnybody, Loads};

use crate::instead::TOO_OFTEN;

/// So many scripts a client asks for in a minute.
const A_MINUTE: usize = 1200;

const TO_WORKSPACES: &str = "/api/workspace/scripts";

struct Mirror {
    kit: Arc<Kit>,
    scripts: Scripts,
    asked: Rate<Client>,
    sends: ForAnybody,
}

pub(crate) fn routes(kit: &Arc<Kit>, scripts: &Scripts) -> Routes {
    let asked = Rate::new(A_MINUTE, Duration::from_secs(60)).forgetting();
    let mirror = Arc::new(Mirror { kit: Arc::clone(kit), scripts: scripts.clone(), asked, sends: ForAnybody::default() });
    let paths = ["/npm/{*path}", "/gh/{*path}", "/ajax/libs/{*path}"];
    paths.into_iter().fold(Routes::new(), |routes, path| routes.at(path, Who::SERVICE, get(script).with_state(Arc::clone(&mirror))))
}

/// The same for the runner of a workspace, which has a tile drawn for whoever builds it and does not get to the tiles'
/// address. No more is fetched for it than for a browser.
pub(crate) fn for_workspaces(scripts: &Scripts) -> Routes {
    Routes::new().at(&format!("{TO_WORKSPACES}/{{*path}}"), Who::WORKSPACE, get(script_for_a_workspace).with_state(scripts.clone()))
}

async fn script_for_a_workspace(State(scripts): State<Scripts>, uri: Uri, asked: HeaderMap) -> Answer<Response> {
    match scripts.find(uri.path().strip_prefix(TO_WORKSPACES).unwrap_or_default()).await? {
        Found::Script(script) => tilee_web::send(&asked, &script.file, [(header::CONTENT_TYPE, HeaderValue::from_static(tilee_scripts::TYPE))].into_iter().collect()).await,
        Found::Nothing => Err(Refusal::missing("not_found", "the hub has no such script")),
        Found::Busy => Err(Refusal::new(StatusCode::SERVICE_UNAVAILABLE, "busy", "the script is being fetched; try again in a moment")),
    }
}

async fn script(State(mirror): State<Arc<Mirror>>, client: Client, uri: Uri, asked: HeaderMap, loads: Loads) -> Answer<Response> {
    let refused = |status, says| Ok((status, headers(), [(header::CACHE_CONTROL, "no-store")], says).into_response());
    let nothing = || refused(StatusCode::NOT_FOUND, "Not found");
    if !is_for_a_script(&asked) {
        return refused(StatusCode::FORBIDDEN, "A tile's library is loaded by a tile, as a script.");
    }
    if mirror.asked.take(client, mirror.kit.clock.now()).is_err() {
        return Ok(([(header::RETRY_AFTER, "60")], refused(StatusCode::TOO_MANY_REQUESTS, TOO_OFTEN)).into_response());
    }
    if uri.query().is_some() {
        return nothing();
    }
    let script = match mirror.scripts.find(uri.path()).await? {
        Found::Script(script) => script,
        Found::Nothing => return nothing(),
        Found::Busy => return Ok(([(header::RETRY_AFTER, "5")], refused(StatusCode::SERVICE_UNAVAILABLE, "Busy, try again in a moment")).into_response()),
    };
    let mut headers = headers();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(tilee_scripts::TYPE));
    // An exact version never changes, so a browser and whatever is on the way may keep it for a year.
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=31536000, immutable"));
    if let Ok(etag) = HeaderValue::try_from(format!("\"{}\"", script.sha256)) {
        headers.insert(header::ETAG, etag);
    }
    let sent = mirror.sends.send(loads, &script.file, headers).await?;
    // What was cut short on the disk is no script.
    let is_whole = sent.headers().get(header::CONTENT_LENGTH).is_none_or(|length| *length == HeaderValue::from(script.bytes));
    if is_whole { Ok(sent) } else { nothing() }
}

/// What every answer carries. Any page may load it, as a tile's frame has no origin that could be named; there is nothing
/// here that a browser would send with it.
fn headers() -> HeaderMap {
    let headers = [
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::CONTENT_SECURITY_POLICY, "default-src 'none'; frame-ancestors 'none'; sandbox"),
        (HeaderName::from_static("cross-origin-resource-policy"), "cross-origin"),
        (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
        (header::REFERRER_POLICY, "no-referrer"),
        (HeaderName::from_static("x-robots-tag"), "noindex, nofollow"),
    ];
    headers.map(|(name, value)| (name, HeaderValue::from_static(value))).into_iter().collect()
}

/// A script says `script`, and one that is loaded ahead `empty`. A browser that does not say what it wants gets it too.
fn is_for_a_script(asked: &HeaderMap) -> bool {
    let wants = asked.get("sec-fetch-dest").map(|wants| wants.as_bytes().trim_ascii().to_ascii_lowercase());
    wants.is_none_or(|wants| wants == b"script" || wants == b"empty") && !asked.contains_key("service-worker")
}

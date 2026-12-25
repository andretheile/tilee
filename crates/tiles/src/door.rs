//! What holds for everything at the tiles' address, whichever area it is of.

use std::sync::Arc;

use axum::Router;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header};
use axum::middleware::{Next, from_fn_with_state};
use axum::response::{IntoResponse as _, Response};
use tilee_kit::{Kit, Routes, Who};

use crate::instead::Instead;
use crate::sites::barred;

const DESTINATION: HeaderName = HeaderName::from_static("sec-fetch-dest");
/// What a browser may open as a page of its own: a file is saved so, a site may be one, and a program that is checked for
/// whether it follows an address elsewhere may come as it likes.
const STANDS_ALONE: [&str; 3] = ["/f/", "/sites/", "/probe/"];
/// Where files of people are.
const SITES: [&str; 2] = ["/site/", "/sites/"];

struct Door {
    /// The headers of a tile's document.
    document: HeaderMap,
    refused: HeaderMap,
}

/// `document` are the headers of a tile's document. Whatever does not say itself what a browser may do with it gets them,
/// and is kept by nobody: every refusal, and what somebody forgets.
pub(crate) fn around(routes: Routes, kit: &Arc<Kit>, document: HeaderMap) -> Router {
    let nothing = routes.otherwise(Who::SERVICE, async || Instead::Nothing);
    let door = Door { document, refused: tilee_web::refused(&kit.settings.origin) };
    nothing.serve_elsewhere(kit).layer(from_fn_with_state(Arc::new(door), enter))
}

/// What a file carries that is no document of a tile, with this policy: it is what it is said to be, whatever might take it
/// for a page, and any page may show it. The page's is at another address, which may be another site, and a tile's frame is of
/// no site at all. Who may see it is in its address.
pub(crate) fn file_headers(policy: &'static str) -> HeaderMap {
    let headers = [
        (header::CONTENT_SECURITY_POLICY, policy),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::REFERRER_POLICY, "no-referrer"),
        (HeaderName::from_static("x-robots-tag"), "noindex, nofollow"),
        (HeaderName::from_static("cross-origin-resource-policy"), "cross-origin"),
    ];
    headers.map(|(name, value)| (name, HeaderValue::from_static(value))).into_iter().collect()
}

async fn enter(State(door): State<Arc<Door>>, request: Request, next: Next) -> Response {
    let is_a_site = is_below(&SITES, &request);
    let mut answer = if is_to_stand_alone(&request) && !is_below(&STANDS_ALONE, &request) {
        (StatusCode::FORBIDDEN, "A widget is shown on its board or page, not on its own.").into_response()
    } else {
        next.run(request).await
    };
    if is_a_site {
        answer = barred(answer, &door.refused);
    }
    let has = answer.headers_mut();
    if !has.contains_key(header::CONTENT_SECURITY_POLICY) {
        for (name, value) in &door.document {
            has.entry(name).or_insert_with(|| value.clone());
        }
        has.entry(header::CACHE_CONTROL).or_insert(HeaderValue::from_static("no-store"));
    }
    answer
}

fn is_below(paths: &[&str], request: &Request) -> bool {
    paths.iter().any(|path| request.uri().path().starts_with(path))
}

/// Whether a browser wants to show it as a page or in a new tab. One that does not say so gets the document, which its own
/// policy keeps in the sandbox.
fn is_to_stand_alone(request: &Request) -> bool {
    request.headers().get(DESTINATION).is_some_and(|destination| destination.as_bytes().trim_ascii().eq_ignore_ascii_case(b"document"))
}

//! What holds for everything at the tiles' address, whichever area it is of.

use std::sync::Arc;

use axum::Router;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header};
use axum::middleware::{Next, from_fn_with_state};
use axum::response::{IntoResponse as _, Response};
use tilee_kit::{Kit, Routes, Who};

use crate::instead::Instead;

const DESTINATION: HeaderName = HeaderName::from_static("sec-fetch-dest");
/// What a browser may open as a page of its own: a file is saved so, a site may be one, and a program that is checked for
/// whether it follows an address elsewhere may come as it likes.
const STANDS_ALONE: [&str; 3] = ["/f/", "/sites/", "/probe/"];

/// `headers` are those of a tile's document. Whatever does not say itself what a browser may do with it gets them, and is
/// kept by nobody: every refusal, and what somebody forgets.
pub(crate) fn around(routes: Routes, kit: &Arc<Kit>, headers: HeaderMap) -> Router {
    let nothing = routes.otherwise(Who::SERVICE, async || Instead::Nothing);
    nothing.serve_elsewhere(kit).layer(from_fn_with_state(Arc::new(headers), enter))
}

async fn enter(State(headers): State<Arc<HeaderMap>>, request: Request, next: Next) -> Response {
    let mut answer = if is_to_stand_alone(&request) && !STANDS_ALONE.iter().any(|path| request.uri().path().starts_with(path)) {
        (StatusCode::FORBIDDEN, "A widget is shown on its board or page, not on its own.").into_response()
    } else {
        next.run(request).await
    };
    let has = answer.headers_mut();
    if !has.contains_key(header::CONTENT_SECURITY_POLICY) {
        for (name, value) in headers.iter() {
            has.entry(name).or_insert_with(|| value.clone());
        }
        has.entry(header::CACHE_CONTROL).or_insert(HeaderValue::from_static("no-store"));
    }
    answer
}

/// Whether a browser wants to show it as a page or in a new tab. One that does not say so gets the document, which its own
/// policy keeps in the sandbox.
fn is_to_stand_alone(request: &Request) -> bool {
    request.headers().get(DESTINATION).is_some_and(|destination| destination.as_bytes().trim_ascii().eq_ignore_ascii_case(b"document"))
}

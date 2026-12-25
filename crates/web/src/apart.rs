//! What stands at an address where strangers have their files, and can do nothing to anybody there.

use axum::http::{HeaderMap, HeaderName, HeaderValue, header};
use tilee_kit::settings::Origin;

/// What nobody's files may use.
const PERMISSIONS: &str = "camera=(), microphone=(), geolocation=(), payment=(), usb=(), clipboard-read=(), display-capture=()";

/// The headers of what is there, which a browser treats as `policy` says and nobody else. Every page may read it, as a
/// document in a sandbox is of no origin and could not load its own files otherwise. That gives away nothing: whoever knows
/// the address can ask for it themselves, and nobody is signed in there.
#[must_use]
pub fn apart(policy: &str, cache: &'static str) -> HeaderMap {
    let headers = [
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::REFERRER_POLICY, "no-referrer"),
        (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
        (HeaderName::from_static("cross-origin-resource-policy"), "cross-origin"),
        (HeaderName::from_static("cross-origin-opener-policy"), "same-origin"),
        (HeaderName::from_static("permissions-policy"), PERMISSIONS),
        (HeaderName::from_static("x-dns-prefetch-control"), "off"),
        (header::CACHE_CONTROL, cache),
    ];
    let mut headers: HeaderMap = headers.map(|(name, value)| (name, HeaderValue::from_static(value))).into_iter().collect();
    headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::try_from(policy).unwrap_or(HeaderValue::from_static("default-src 'none'; sandbox")));
    headers
}

/// The same for a refusal: nothing loads and nothing runs, whatever was asked for, and nobody keeps it. `page` is where the
/// hub's page is, which may have it in a frame.
#[must_use]
pub fn refused(page: &Origin) -> HeaderMap {
    let mut headers = apart(&format!("default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors {page}; sandbox"), "no-store");
    headers.insert(HeaderName::from_static("x-robots-tag"), HeaderValue::from_static("noindex, nofollow"));
    headers
}

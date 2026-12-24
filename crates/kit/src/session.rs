//! The cookie of a session.

use axum::http::{HeaderMap, HeaderValue, header};
use tilee_storage::SESSION;

/// How the browser of somebody who is signed in keeps their session. On https the cookie has a name (`__Host-`) that a
/// browser only takes from this very host, so that no site beside it can set one here.
#[derive(Clone, Copy, Debug)]
pub struct SessionCookie {
    is_https: bool,
}

impl SessionCookie {
    pub(crate) fn new(is_https: bool) -> Self {
        Self { is_https }
    }

    fn name(self) -> &'static str {
        if self.is_https { "__Host-board_session" } else { "board_session" }
    }

    /// The session's secret that a request came with.
    #[must_use]
    pub fn of(self, headers: &HeaderMap) -> Option<&str> {
        let cookies = headers.get_all(header::COOKIE).iter().filter_map(|cookies| cookies.to_str().ok()).flat_map(|cookies| cookies.split(';'));
        let mut found = cookies.filter_map(|cookie| cookie.trim().split_once('=')).filter(|(name, _)| *name == self.name());
        found.next().map(|(_, secret)| secret).filter(|secret| !secret.is_empty())
    }

    /// Has the browser keep it, for as long as a session lasts without being used.
    #[must_use]
    pub fn keep(self, secret: &str) -> HeaderValue {
        self.set(secret, SESSION.as_secs())
    }

    /// Has the browser forget it.
    #[must_use]
    pub fn forget(self) -> HeaderValue {
        self.set("", 0)
    }

    fn set(self, value: &str, seconds: u64) -> HeaderValue {
        let secure = if self.is_https { "; Secure" } else { "" };
        let cookie = format!("{}={value}; Max-Age={seconds}; Path=/; HttpOnly{secure}; SameSite=Lax", self.name());
        HeaderValue::from_str(&cookie).unwrap_or_else(|_| HeaderValue::from_static(""))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn has_the_name_that_fits_where_the_page_is() {
        let headers = HeaderMap::from_iter([
            (header::COOKIE, HeaderValue::from_static("a=b; board_session=plain")),
            (header::COOKIE, HeaderValue::from_static("__Host-board_session=safe; board_session=other")),
        ]);
        let (plain, safe) = (SessionCookie::new(false), SessionCookie::new(true));
        assert_eq!((plain.of(&headers), safe.of(&headers), safe.of(&HeaderMap::new())), (Some("plain"), Some("safe"), None));
        assert_eq!(plain.keep("x"), "board_session=x; Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax");
        assert_eq!(safe.forget(), "__Host-board_session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax");
    }
}

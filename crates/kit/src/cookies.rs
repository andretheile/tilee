//! What a browser keeps for the hub: cookies that no script and no other site sees.

use std::time::Duration;

use axum::http::{HeaderMap, HeaderValue, header};
use tilee_storage::SESSION;

use crate::settings::Settings;

/// A cookie that the hub alone reads. On https its name begins with `__Host-`, which a browser only takes from this very
/// host, so that no site beside it can set one here.
#[derive(Clone, Copy, Debug)]
pub struct Cookie {
    name: &'static str,
    is_https: bool,
    same_site: &'static str,
}

impl Cookie {
    /// `name` is what it is called on a hub without https.
    #[must_use]
    pub fn new(name: &'static str, settings: &Settings) -> Self {
        Self { name, is_https: settings.origin.is_https(), same_site: "Lax" }
    }

    /// The browser sends it only with what the hub's own pages ask for, and not when somebody comes by a link of another
    /// site.
    #[must_use]
    pub fn strict(self) -> Self {
        Self { same_site: "Strict", ..self }
    }

    /// What a request came with.
    #[must_use]
    pub fn of(self, headers: &HeaderMap) -> Option<&str> {
        let name = self.name();
        let cookies = headers.get_all(header::COOKIE).iter().filter_map(|cookies| cookies.to_str().ok()).flat_map(|cookies| cookies.split(';'));
        let mut found = cookies.filter_map(|cookie| cookie.trim().split_once('=')).filter(|(is, _)| *is == name);
        found.next().map(|(_, value)| value).filter(|value| !value.is_empty())
    }

    /// The header `Set-Cookie` that has the browser keep it this long.
    #[must_use]
    pub fn keep(self, value: &str, how_long: Duration) -> HeaderValue {
        let secure = if self.is_https { "; Secure" } else { "" };
        let cookie = format!("{}={value}; Max-Age={}; Path=/; HttpOnly{secure}; SameSite={}", self.name(), how_long.as_secs(), self.same_site);
        HeaderValue::from_str(&cookie).unwrap_or_else(|_| HeaderValue::from_static(""))
    }

    /// The one that has the browser forget it.
    #[must_use]
    pub fn forget(self) -> HeaderValue {
        self.keep("", Duration::ZERO)
    }

    fn name(self) -> String {
        format!("{}{}", if self.is_https { "__Host-" } else { "" }, self.name)
    }
}

/// How the browser of somebody who is signed in keeps their session.
#[derive(Clone, Copy, Debug)]
pub struct SessionCookie(Cookie);

impl SessionCookie {
    pub(crate) fn new(settings: &Settings) -> Self {
        Self(Cookie::new("board_session", settings))
    }

    /// The session's secret that a request came with.
    #[must_use]
    pub fn of(self, headers: &HeaderMap) -> Option<&str> {
        self.0.of(headers)
    }

    /// Has the browser keep it, for as long as a session lasts without being used.
    #[must_use]
    pub fn keep(self, secret: &str) -> HeaderValue {
        self.0.keep(secret, SESSION)
    }

    /// Has the browser forget it.
    #[must_use]
    pub fn forget(self) -> HeaderValue {
        self.0.forget()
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
        let settings = |origin| Settings::read(&[("PUBLIC_ORIGIN", origin)].into_iter().collect()).unwrap();
        let (plain, safe) = (SessionCookie::new(&settings("http://localhost:4400")), SessionCookie::new(&settings("https://tilee.example")));
        assert_eq!((plain.of(&headers), safe.of(&headers), safe.of(&HeaderMap::new())), (Some("plain"), Some("safe"), None));
        assert_eq!(plain.keep("x"), "board_session=x; Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax");
        assert_eq!(safe.forget(), "__Host-board_session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax");
        let other = Cookie::new("board_passkey", &settings("https://tilee.example")).strict();
        assert_eq!(other.keep("x", Duration::from_secs(60)), "__Host-board_passkey=x; Max-Age=60; Path=/; HttpOnly; Secure; SameSite=Strict");
    }
}

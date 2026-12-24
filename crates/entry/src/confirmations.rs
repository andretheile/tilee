//! That somebody without a password has shown just now that it is them, by signing in at a provider once more.
//!
//! It counts once, for one place of the page, and only for the browser that they did it in: that has a cookie for it
//! besides its session. So whoever has a copy of the session can neither use what the person confirmed nor use it up.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use axum::http::{HeaderMap, HeaderValue};
use tilee_kit::secrets::{hash, is_same, random_secret};
use tilee_kit::settings::Settings;
use tilee_kit::{Confirmed, Cookie, Place};
use tilee_storage::Time;

const LIFE: Duration = Duration::from_secs(5 * 60);
/// With more of them, those that end first are forgotten.
const MOST: usize = 10_000;

pub(crate) struct Confirmations {
    cookie: Cookie,
    /// By session.
    made: Mutex<HashMap<Arc<str>, Made>>,
}

struct Made {
    place: Place,
    /// The hash of what the cookie has.
    cookie: String,
    ends: Time,
}

impl Confirmations {
    pub fn new(settings: &Settings) -> Self {
        Self { cookie: Cookie::new("board_confirm", settings), made: Mutex::default() }
    }

    /// Lets the session do one thing that its person has to confirm at this place. Its browser has to get the cookie.
    pub fn add(&self, session: &str, place: Place, now: Time) -> HeaderValue {
        let secret = random_secret();
        let mut made = self.made.lock().unwrap_or_else(PoisonError::into_inner);
        made.retain(|_, one| one.ends > now);
        if made.len() >= MOST
            && let Some(first) = made.iter().min_by_key(|(_, one)| one.ends).map(|(session, _)| Arc::clone(session))
        {
            made.remove(&first);
        }
        made.insert(session.into(), Made { place, cookie: hash(&secret), ends: now + LIFE });
        self.cookie.keep(&secret, LIFE)
    }

    /// Forgets what a session that ends had confirmed, and has its browser forget the cookie for it, if it has one.
    pub fn forget(&self, session: &str, headers: &HeaderMap) -> Option<HeaderValue> {
        self.made.lock().unwrap_or_else(PoisonError::into_inner).remove(session);
        self.cookie.of(headers).map(|_| self.cookie.forget())
    }

    /// Uses up the one that the session has for this place, if its browser asks.
    pub fn take(&self, session: &str, place: Place, headers: &HeaderMap, now: Time) -> Option<Confirmed> {
        let cookie = hash(self.cookie.of(headers)?);
        let mut made = self.made.lock().unwrap_or_else(PoisonError::into_inner);
        made.get(session).filter(|one| one.place == place && one.ends > now && is_same(&one.cookie, &cookie))?;
        made.remove(session);
        Some(Confirmed::with(self.cookie.forget()))
    }
}

#[cfg(test)]
mod tests {
    use axum::http::header;

    use super::*;

    const NOW: Time = Time(1_798_099_200_000);

    fn confirmations() -> Confirmations {
        Confirmations::new(&Settings::read(&[("PUBLIC_ORIGIN", "https://tilee.example")].into_iter().collect()).unwrap())
    }

    /// The headers of a browser that got this cookie.
    fn with(cookie: &HeaderValue) -> HeaderMap {
        let cookie = cookie.to_str().unwrap().split(';').next().unwrap();
        HeaderMap::from_iter([(header::COOKIE, cookie.parse().unwrap())])
    }

    #[test]
    fn one_counts_once_for_its_place_its_session_and_its_browser() {
        let all = confirmations();
        let cookie = all.add("a", Place::Address, NOW);
        let secret = cookie.to_str().unwrap().strip_prefix("__Host-board_confirm=").unwrap().strip_suffix("; Max-Age=300; Path=/; HttpOnly; Secure; SameSite=Lax");
        assert_eq!(secret.map(str::len), Some(43));
        let (own, other) = (with(&cookie), with(&all.add("b", Place::Address, NOW)));
        for (session, place, headers, now) in [
            ("a", Place::Address, &HeaderMap::new(), NOW),
            ("a", Place::Address, &other, NOW),
            ("a", Place::Account, &own, NOW),
            ("b", Place::Address, &own, NOW),
            ("c", Place::Address, &own, NOW),
            ("a", Place::Address, &own, NOW + LIFE),
        ] {
            assert!(all.take(session, place, headers, now).is_none(), "{session} {place:?}");
        }
        assert!(all.forget("b", &other).is_some() && all.forget("b", &HeaderMap::new()).is_none());
        // None of these used it up.
        let last = NOW + LIFE - Duration::from_millis(1);
        assert!(all.take("a", Place::Address, &own, last).is_some());
        assert!(all.take("a", Place::Address, &own, last).is_none());
    }

    #[test]
    fn a_session_has_its_latest_and_there_are_only_so_many() {
        let all = confirmations();
        let first = with(&all.add("a", Place::Address, NOW));
        let second = with(&all.add("a", Place::Passkeys, NOW));
        assert!(all.take("a", Place::Address, &first, NOW).is_none());
        for other in 1..MOST {
            _ = all.add(&other.to_string(), Place::Address, NOW + Duration::from_millis(1));
        }
        assert_eq!(all.made.lock().unwrap().len(), MOST);
        _ = all.add("one more", Place::Address, NOW + Duration::from_millis(1));
        assert_eq!(all.made.lock().unwrap().len(), MOST);
        assert!(all.take("a", Place::Passkeys, &second, NOW + Duration::from_millis(1)).is_none());
        _ = all.add("later", Place::Address, NOW + 2 * LIFE);
        assert_eq!(all.made.lock().unwrap().len(), 1);
    }
}

//! What the browser of somebody keeps while they are on their way to a provider and back. The server keeps nothing of it,
//! so that whoever starts a million of them takes no room that a person needs.

use std::marker::PhantomData;
use std::time::Duration;

use axum::http::{HeaderMap, HeaderValue};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tilee_kit::secrets::{Key, ServerSecret, random_secret};
use tilee_kit::settings::Settings;
use tilee_kit::{Cookie, Place};
use tilee_storage::Time;

const MINUTE: Duration = Duration::from_secs(60);
/// How long somebody has at the provider, and to make an account afterwards.
pub(super) const FLOW_LIFE: Duration = MINUTE.saturating_mul(10);
const WAIT_LIFE: Duration = MINUTE.saturating_mul(15);

/// Somebody is at a provider.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Flow {
    /// Its id.
    #[serde(rename = "p")]
    pub provider: String,
    /// What the provider gives back, so that this browser is the one that went there.
    #[serde(rename = "s")]
    pub state: String,
    /// What the token has to have, so that it is one for this flow.
    #[serde(rename = "n")]
    pub nonce: String,
    /// Shows the provider that the code comes from whom it was asked for (PKCE).
    #[serde(rename = "k")]
    pub verifier: String,
    #[serde(rename = "u")]
    pub purpose: Purpose,
}

/// What for.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(super) enum Purpose {
    SignIn {
        /// The code of the invitation on whose page they began.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        invite: Option<String>,
    },
    /// To sign in with it from now on. That is for the session that asks and no other.
    Link { session: String, person: String },
    /// To show that it is them, for one place of the page.
    Confirm { session: String, person: String, back: Place },
}

/// Somebody has shown a provider who they are, and has no account here yet.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Newcomer {
    #[serde(rename = "p")]
    pub provider: String,
    #[serde(rename = "i")]
    pub issuer: String,
    #[serde(rename = "s")]
    pub subject: String,
    #[serde(rename = "a")]
    pub address: Option<String>,
    /// The code of the invitation that they came with.
    #[serde(rename = "c")]
    pub invite: Option<String>,
}

impl Flow {
    pub fn new(provider: &str, purpose: Purpose) -> Self {
        Self { provider: provider.to_owned(), state: random_secret(), nonce: random_secret(), verifier: random_secret(), purpose }
    }
}

/// A cookie that nobody but the server can make or change, and that ends at a time of its own:
/// `hs256.<what it has, as JSON>.<signature>`.
pub(super) struct Sealed<T> {
    cookie: Cookie,
    key: Key,
    /// What stands before what is signed, so that one is never taken for another.
    label: &'static str,
    life: Duration,
    has: PhantomData<fn(T) -> T>,
}

#[derive(Serialize, Deserialize)]
struct Written<T> {
    #[serde(rename = "v")]
    version: u8,
    /// In whole seconds.
    #[serde(rename = "e")]
    ends: i64,
    #[serde(flatten)]
    it: T,
}

/// What a browser has of it.
#[derive(Debug, PartialEq)]
pub(super) enum Found<T> {
    /// Until then.
    It(T, Time),
    Ended,
    /// Something that the server did not make.
    Foreign,
    Nothing,
}

impl Sealed<Flow> {
    /// `SameSite=Lax`, as the browser comes back from the provider with it.
    pub fn flows(settings: &Settings, secret: &ServerSecret) -> Self {
        Self { cookie: Cookie::new("board_oidc", settings), key: secret.key("oidc sign-in flows v1"), label: "oidc flow", life: FLOW_LIFE, has: PhantomData }
    }
}

impl Sealed<Newcomer> {
    pub fn newcomers(settings: &Settings, secret: &ServerSecret) -> Self {
        let (cookie, key) = (Cookie::new("board_oidc_pending", settings), secret.key("oidc pending identities v1"));
        Self { cookie, key, label: "oidc pending identity", life: WAIT_LIFE, has: PhantomData }
    }
}

impl<T: Serialize + DeserializeOwned> Sealed<T> {
    pub fn keep(&self, it: T, now: Time) -> HeaderValue {
        let written = Written { version: 1, ends: (now + self.life).0.div_euclid(1000), it };
        let text = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&written).unwrap_or_default());
        self.cookie.keep(&format!("hs256.{text}.{}", self.key.sign_text(&self.signed(&text))), self.life)
    }

    pub fn of(&self, headers: &HeaderMap, now: Time) -> Found<T> {
        let Some(cookie) = self.cookie.of(headers) else { return Found::Nothing };
        let read = || {
            let (text, signature) = cookie.strip_prefix("hs256.")?.split_once('.')?;
            let bytes = self.key.signed(&self.signed(text), signature).then(|| URL_SAFE_NO_PAD.decode(text).ok())??;
            serde_json::from_slice(&bytes).ok().filter(|written: &Written<T>| written.version == 1)
        };
        let Some(Written { ends, it, .. }) = read() else { return Found::Foreign };
        let ends = Time(ends.saturating_mul(1000));
        if ends > now { Found::It(it, ends) } else { Found::Ended }
    }

    pub fn forget(&self) -> HeaderValue {
        self.cookie.forget()
    }

    fn signed(&self, text: &str) -> String {
        format!("{}\n{text}", self.label)
    }
}

#[cfg(test)]
mod tests {
    use axum::http::header;

    use super::*;

    const NOW: Time = Time(1_798_099_200_123);

    /// Those of a server at an address that is not on https, whose cookies have no more than their name.
    fn made<T>(make: impl Fn(&Settings, &ServerSecret) -> Sealed<T>, secret: u8) -> Sealed<T> {
        make(&Settings::read(&[("PUBLIC_ORIGIN", "http://localhost:4400")].into_iter().collect()).unwrap(), &ServerSecret::of(&[secret; 32]))
    }

    fn with(name: &str, value: &str) -> HeaderMap {
        HeaderMap::from_iter([(header::COOKIE, format!("{name}={value}").parse().unwrap())])
    }

    /// What a browser sends of a cookie that it got.
    fn value(cookie: &HeaderValue) -> String {
        cookie.to_str().unwrap().split_once('=').unwrap().1.split_once(';').unwrap().0.to_owned()
    }

    // Made with the same secret and at the same time. A browser may bring one from before an update.
    const FLOW: &str = "hs256.eyJ2IjoxLCJwIjoiZXhhbXBsZSIsInMiOiJnd2tLZ3lmbXM3R3hnbE42YXZ6c1V5WXZnS1JqTlp6SXRkbkVCRGpzTGVRIiwibiI6IlRDVHdmZ2xHTnZmd2JSdENVVnlBekFZTHRSZEV0Nk5MUm9uWjQ4MG5NQjQiLCJrIjoiak1LbTVIVnBnYmNwMmY3QW9SeURudWlud3Y4WXdQbnZ2UHZHRHI1ZVJEdyIsImUiOjE3OTgwOTk4MDAsInUiOnsia2luZCI6ImNvbmZpcm0iLCJzZXNzaW9uIjoiYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYSIsInBlcnNvbiI6IjEiLCJiYWNrIjoicGFnZS1hY2NvdW50cyJ9fQ.Kru3FiBbwcyAPcxeVsWHWdhNpUjvpasRx2Gb1VX83QY";
    const NEWCOMER: &str = "hs256.eyJ2IjoxLCJwIjoiZXhhbXBsZSIsImkiOiJodHRwczovL2lkLmV4YW1wbGUub3JnIiwicyI6InN1YmplY3Qtb2YtYW5uYSIsImEiOiJBbm5hQGV4YW1wbGUub3JnIiwiYyI6bnVsbCwiZSI6MTc5ODEwMDEwMH0.MNYMLVubG9tmkUKpYe7SkINl1Hy0McZjVkbhH6suc14";

    fn flow() -> Flow {
        Flow {
            provider: "example".into(),
            state: "gwkKgyfms7GxglN6avzsUyYvgKRjNZzItdnEBDjsLeQ".into(),
            nonce: "TCTwfglGNvfwbRtCUVyAzAYLtRdEt6NLRonZ480nMB4".into(),
            verifier: "jMKm5HVpgbcp2f7AoRyDnuinwv8YwPnvvPvGDr5eRDw".into(),
            purpose: Purpose::Confirm { session: "a".repeat(64), person: "1".into(), back: Place::PageAccounts },
        }
    }

    fn newcomer() -> Newcomer {
        let (issuer, subject, address) = ("https://id.example.org".into(), "subject-of-anna".into(), Some("Anna@example.org".into()));
        Newcomer { provider: "example".into(), issuer, subject, address, invite: None }
    }

    #[test]
    fn what_the_old_server_gave_a_browser_holds() {
        assert_eq!(made(Sealed::flows, 7).of(&with("board_oidc", FLOW), NOW), Found::It(flow(), Time(1_798_099_800_000)));
        assert_eq!(made(Sealed::newcomers, 7).of(&with("board_oidc_pending", NEWCOMER), NOW), Found::It(newcomer(), Time(1_798_100_100_000)));
    }

    #[test]
    fn what_a_browser_got_comes_back_as_it_was_until_it_ends() {
        let flows = made(Sealed::flows, 7);
        let purposes = [Purpose::SignIn { invite: None }, Purpose::SignIn { invite: Some("i".repeat(43)) }, Purpose::Link { session: "b".repeat(64), person: "2".into() }];
        for purpose in purposes.into_iter().chain([flow().purpose]) {
            let cookie = flows.keep(Flow { purpose: purpose.clone(), ..flow() }, NOW);
            assert!(cookie.to_str().unwrap().ends_with("; Max-Age=600; Path=/; HttpOnly; SameSite=Lax"));
            let (headers, ends) = (with("board_oidc", &value(&cookie)), Time(1_798_099_800_000));
            assert_eq!(flows.of(&headers, Time(ends.0 - 1)), Found::It(Flow { purpose, ..flow() }, ends));
            assert_eq!(flows.of(&headers, ends), Found::Ended);
        }
        assert_eq!(flows.of(&HeaderMap::new(), NOW), Found::Nothing);
        let newcomers = made(Sealed::newcomers, 7);
        let cookie = newcomers.keep(newcomer(), NOW);
        assert!(cookie.to_str().unwrap().ends_with("; Max-Age=900; Path=/; HttpOnly; SameSite=Lax"));
        assert_eq!(newcomers.of(&with("board_oidc_pending", &value(&cookie)), NOW), Found::It(newcomer(), Time(1_798_100_100_000)));
    }

    #[test]
    fn nobody_else_can_make_or_change_one() {
        let flows = made(Sealed::flows, 7);
        let (text, signature) = FLOW.strip_prefix("hs256.").unwrap().split_once('.').unwrap();
        let longer = String::from_utf8(URL_SAFE_NO_PAD.decode(text).unwrap()).unwrap().replace("1798099800", "1798199800");
        let of_a_newcomer = NEWCOMER.strip_prefix("hs256.").unwrap();
        for other in [
            "hs256.".to_owned(),
            "hs256..".to_owned(),
            text.to_owned(),
            format!("none.{text}.{signature}"),
            format!("hs256.{text}"),
            format!("hs256.{text}."),
            format!("hs256.{text}.{signature}A"),
            format!("hs256.{}.{signature}", URL_SAFE_NO_PAD.encode(longer)),
            format!("hs256.{of_a_newcomer}"),
        ] {
            assert_eq!(flows.of(&with("board_oidc", &other), NOW), Found::Foreign, "{other}");
        }
        assert_eq!(made(Sealed::flows, 8).of(&with("board_oidc", FLOW), NOW), Found::Foreign);
    }
}

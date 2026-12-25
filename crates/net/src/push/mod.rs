//! Notifications on a person's own devices, by web push: the hub posts a message to the push service of the
//! browser's maker, which hands it to the device.
//!
//! - The address that a browser names is not trusted. [`Subscription`] holds only one of a known push
//!   service, and it is judged like every address that somebody else chose when something goes there.
//! - The message is encrypted for the device alone (`seal.rs`). A push service learns when one comes and how
//!   large it is, its topic, and the hub's public key and address, but not what it says.
//! - Every subscription is bound to the hub's key (`key.rs`). Without its file every device has to be allowed
//!   again.

mod key;
mod seal;
mod subscription;

use std::path::Path;
use std::time::{Duration, SystemTime};

use hyper::StatusCode;
use hyper::header::{AUTHORIZATION, CONTENT_ENCODING, HeaderName, HeaderValue, RETRY_AFTER, USER_AGENT};
use serde_json::json;

use crate::connect::Net;
use crate::request::{Ask, Failure};
use key::HubKey;
pub use key::PushKeyError;
use seal::PLAIN_MOST;
pub use subscription::{NotSubscribed, Subscription};

/// How long a push service keeps a message for a device that is away, in seconds: a day.
const KEPT: &str = "86400";
const TITLE_MOST: usize = 120;

/// What a notification says.
#[derive(Clone, Copy, Debug)]
pub struct Notice<'a> {
    pub title: &'a str,
    pub body: &'a str,
    /// What a press on it opens, on the hub's own address.
    pub opens: &'a str,
    /// The number on the app's icon.
    pub badge: u32,
    pub language: &'a str,
    /// One that is still on its way to the device is replaced by the next with the same topic. At most 32
    /// letters, digits, `-` and `_`.
    pub topic: &'a str,
}

/// What became of a notification.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Pushed {
    Taken,
    /// The browser gave the subscription up, or made another one. This one never works again.
    Gone,
    /// It may work later: after this time where the push service said one.
    Later {
        after: Option<Duration>,
        why: String,
    },
    /// Trying again would change nothing.
    Refused {
        why: String,
    },
}

/// What sends notifications for the hub.
pub struct Pushes {
    key: HubKey,
    net: Net,
}

impl Pushes {
    /// `origin` is the hub's public address, by which a push service can turn to its operator. The key is in
    /// the data folder and is made there the first time.
    pub fn open(data: &Path, origin: &str, net: Net) -> Result<Self, PushKeyError> {
        Ok(Self { key: HubKey::open(data, origin)?, net })
    }

    /// The hub's public key, which a browser needs to subscribe.
    pub fn public_key(&self) -> &str {
        self.key.public()
    }

    /// `now` is the hub's time, from which on the push service may know for a while that it is the hub.
    pub async fn send(&self, to: &Subscription, notice: &Notice<'_>, now: SystemTime) -> Pushed {
        let mut ask = Ask::post(to.endpoint.clone(), "application/octet-stream", seal::seal(to, message(notice).as_bytes()))
            .with(CONTENT_ENCODING, "aes128gcm")
            .with(HeaderName::from_static("ttl"), KEPT)
            .with(HeaderName::from_static("urgency"), "normal")
            .with(USER_AGENT, "Tilee-push/1");
        let (Ok(topic), Ok(token)) = (HeaderValue::from_str(notice.topic), HeaderValue::from_str(&self.key.token_for(&to.endpoint, now))) else {
            return Pushed::Refused { why: "address".into() };
        };
        ask.headers.insert(HeaderName::from_static("topic"), topic);
        ask.headers.insert(AUTHORIZATION, token);
        let answer = match self.net.ask(ask, self.net.patience).await {
            Ok(answer) => answer,
            Err(failure @ (Failure::Address { .. } | Failure::NotPublic(_))) => return Pushed::Refused { why: failure.code().into() },
            Err(failure) => return Pushed::Later { after: None, why: failure.code().into() },
        };
        let why = || format!("its push service answered {}", answer.status.as_u16());
        match answer.status {
            status if status.is_success() => Pushed::Taken,
            StatusCode::NOT_FOUND | StatusCode::GONE => Pushed::Gone,
            StatusCode::TOO_MANY_REQUESTS => {
                let after = answer.header(RETRY_AFTER).and_then(|seconds| seconds.trim().parse().ok()).map(Duration::from_secs);
                Pushed::Later { after: after.or(Some(Duration::from_secs(60))), why: why() }
            }
            status if status.is_server_error() => Pushed::Later { after: None, why: why() },
            _ => Pushed::Refused { why: why() },
        }
    }
}

/// The message in the declarative form (WebKit's Declarative Web Push), which some browsers show by
/// themselves and the page's service worker (`shell/public/sw.js`) reads for the others. A body that is too
/// long for a push service is cut.
fn message(notice: &Notice<'_>) -> String {
    let title = Some(cut(notice.title, TITLE_MOST)).filter(|title| !title.is_empty()).unwrap_or_else(|| " ".into());
    let write = |body: &str| {
        let shown = json!({ "title": title, "body": body, "navigate": notice.opens, "lang": notice.language, "dir": "ltr", "silent": false });
        json!({ "web_push": 8030, "notification": shown, "app_badge": notice.badge.to_string() }).to_string()
    };
    let mut body = notice.body.to_owned();
    loop {
        let message = write(&body);
        if message.len() <= PLAIN_MOST || body.is_empty() {
            return message;
        }
        // A character takes up to six bytes, so what is over says only about how much has to go.
        let count = body.chars().count();
        body = if count <= 2 { String::new() } else { cut(&body, count * 4 / 5) };
    }
}

/// At most this many characters, with `…` for what is missing.
fn cut(text: &str, most: usize) -> String {
    if text.chars().count() <= most {
        return text.to_owned();
    }
    let kept: String = text.chars().take(most - 1).collect();
    format!("{}…", kept.trim_end())
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;

    const NOTICE: Notice<'static> =
        Notice { title: "Sourdough", body: "Feed the starter", opens: "https://board.example.org/widget/sourdough", badge: 3, language: "en", topic: "t" };

    #[test]
    fn a_message_has_the_form_that_browsers_show() {
        let expected = json!({
            "web_push": 8030,
            "notification": { "title": "Sourdough", "body": "Feed the starter", "navigate": "https://board.example.org/widget/sourdough", "lang": "en", "dir": "ltr", "silent": false },
            "app_badge": "3",
        });
        assert_eq!(serde_json::from_str::<Value>(&message(&NOTICE)).unwrap(), expected);
    }

    #[test]
    fn a_long_message_is_cut_to_what_a_push_service_takes() {
        for body in ["ä".repeat(5000), "\u{1}".repeat(5000), "👋 ".repeat(3000)] {
            let message = message(&Notice { title: &"T".repeat(200), body: &body, ..NOTICE });
            assert!(message.len() <= PLAIN_MOST && message.len() > PLAIN_MOST / 2);
            let read: Value = serde_json::from_str(&message).unwrap();
            assert!(read["notification"]["body"].as_str().unwrap().ends_with('…'));
            assert_eq!(read["notification"]["title"].as_str().unwrap().chars().count(), TITLE_MOST);
        }
    }
}

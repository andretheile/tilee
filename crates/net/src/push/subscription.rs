//! What a browser gives the hub so that it can reach a device.

use std::fmt;

use aws_lc_rs::agreement::{ECDH_P256, PrivateKey, UnparsedPublicKey, agree};
use base64::Engine as _;
use base64::alphabet::URL_SAFE;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use url::Url;

const ENDPOINT_MOST: usize = 2048;

/// The push services that the hub posts to, each by its whole host or by what its host ends in. Read on
/// 2026-12-18:
///
/// - Apple: "allow *.push.apple.com" (<https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/>)
/// - Google (Chrome, Android): <https://firebase.google.com/docs/cloud-messaging/send/v1-api>
/// - Mozilla (Firefox): updates.push.services.mozilla.com (<https://mozilla-services.github.io/autopush-rs/>)
/// - Microsoft (Edge on Windows): *.notify.windows.com
///   (<https://learn.microsoft.com/en-us/windows/apps/develop/notifications/push-notifications/firewall-allowlist-config>)
const SERVICES: [&str; 4] = [".push.apple.com", "fcm.googleapis.com", ".push.services.mozilla.com", ".notify.windows.com"];

/// Base64url, as browsers write it with and without padding.
const BASE64URL: GeneralPurpose = GeneralPurpose::new(&URL_SAFE, GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent));

/// A device that can be reached: an address at a known push service, and the keys that a message is encrypted
/// with.
#[derive(Clone, PartialEq, Eq)]
pub struct Subscription {
    pub(super) endpoint: Url,
    /// A point of P-256, uncompressed.
    pub(super) key: [u8; 65],
    pub(super) secret: [u8; 16],
}

/// Why what a browser gave is no subscription.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum NotSubscribed {
    #[error("{0}")]
    Service(&'static str),
    #[error("{0}")]
    Keys(&'static str),
}

impl Subscription {
    /// Reads the three texts of a browser's `PushSubscription`.
    pub fn parse(endpoint: &str, p256dh: &str, auth: &str) -> Result<Self, NotSubscribed> {
        let endpoint = known_service(endpoint).map_err(NotSubscribed::Service)?;
        let (key, secret) = keys(p256dh, auth).map_err(NotSubscribed::Keys)?;
        Ok(Self { endpoint, key, secret })
    }
}

/// Whoever knows the endpoint may post to it, so nothing prints it.
impl fmt::Debug for Subscription {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Subscription({})", self.endpoint.host_str().unwrap_or_default())
    }
}

fn known_service(endpoint: &str) -> Result<Url, &'static str> {
    if endpoint.len() > ENDPOINT_MOST {
        return Err("the address is too long");
    }
    let url = Url::parse(endpoint).map_err(|_| "it is no address")?;
    if url.scheme() != "https" {
        return Err("it must be an https address");
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("it may not carry a name or a password");
    }
    if url.port().is_some() {
        return Err("it must use the port of https");
    }
    if url.fragment().is_some() {
        return Err("it may not have a fragment");
    }
    let host = url.host_str().unwrap_or_default();
    let known = SERVICES.iter().any(|service| if service.starts_with('.') { host.len() > service.len() && host.ends_with(service) } else { host == *service });
    if known { Ok(url) } else { Err("it is not the address of a known push service") }
}

fn keys(p256dh: &str, auth: &str) -> Result<([u8; 65], [u8; 16]), &'static str> {
    let read = |text: &str| BASE64URL.decode(text).map_err(|_| "the keys must be base64url");
    let (key, secret) = (read(p256dh)?, read(auth)?);
    let key: [u8; 65] = key.try_into().ok().filter(|key: &[u8; 65]| key[0] == 4).ok_or("p256dh must be an uncompressed P-256 point")?;
    let secret = secret.try_into().map_err(|_| "auth must be 16 bytes")?;
    // A point beside the curve is found out by calculating with it.
    let probe = PrivateKey::generate(&ECDH_P256).map_err(|_| "p256dh cannot be checked")?;
    agree(&probe, UnparsedPublicKey::new(&ECDH_P256, key), "p256dh is not a point of P-256", |_| Ok(()))?;
    Ok((key, secret))
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
    const SECRET: &str = "BTBZMqHH6r4Tts7J_aSIgg";

    fn at(endpoint: &str) -> Option<String> {
        Subscription::parse(endpoint, KEY, SECRET).err().map(|problem| problem.to_string())
    }

    #[test]
    fn only_known_push_services_are_posted_to() {
        for endpoint in [
            "https://web.push.apple.com/QGw8abc",
            "https://api.push.apple.com/3/device/x",
            "https://fcm.googleapis.com/fcm/send/abc:def",
            "https://updates.push.services.mozilla.com/wpush/v2/gAAA",
            "https://wns2-par02p.notify.windows.com/w/?token=BQYAAA",
            "https://web.push.apple.com:443/x",
        ] {
            assert_eq!(at(endpoint), None, "{endpoint}");
        }
        let too_long = format!("https://web.push.apple.com/{}", "a".repeat(3000));
        for (endpoint, problem) in [
            ("http://web.push.apple.com/x", "it must be an https address"),
            ("https://web.push.apple.com:8443/x", "it must use the port of https"),
            ("https://push.apple.com.evil.example/x", "it is not the address of a known push service"),
            ("https://evilfcm.googleapis.com/x", "it is not the address of a known push service"),
            ("https://notify.windows.com/x", "it is not the address of a known push service"),
            ("https://.notify.windows.com/x", "it is not the address of a known push service"),
            ("https://127.0.0.1/x", "it is not the address of a known push service"),
            ("https://user:pw@web.push.apple.com/x", "it may not carry a name or a password"),
            ("https://web.push.apple.com/x#y", "it may not have a fragment"),
            (&too_long, "the address is too long"),
            ("not an address", "it is no address"),
        ] {
            assert_eq!(at(endpoint).as_deref(), Some(problem), "{endpoint}");
        }
    }

    #[test]
    fn the_keys_are_a_point_and_sixteen_bytes() {
        let with = |key: &str, secret: &str| Subscription::parse("https://fcm.googleapis.com/x", key, secret).map(|_| ());
        assert_eq!(with(&format!("{KEY}="), &format!("{SECRET}==")), Ok(()));
        let beside = BASE64URL.encode([4; 65]);
        for (key, secret, problem) in [
            (KEY, "BTBZMqHH6r4", "auth must be 16 bytes"),
            (&beside[..], SECRET, "p256dh is not a point of P-256"),
            (SECRET, SECRET, "p256dh must be an uncompressed P-256 point"),
            ("not base64!", SECRET, "the keys must be base64url"),
        ] {
            assert_eq!(with(key, secret), Err(NotSubscribed::Keys(problem)));
        }
    }
}

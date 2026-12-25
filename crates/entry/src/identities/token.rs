//! Whether an ID token holds, with which a provider says who signed in (OpenID Connect Core 1.0, 3.1.3.7).
//!
//! It is checked here and by nothing else. It must be signed with one of four algorithms, by the one key of the provider
//! that it can be from, and be for this server and for what was asked just now. No key or address that it names itself is
//! ever looked at. What it lacks is said in a word for the log, and never with anything that it holds.

use std::time::Duration;

use aws_lc_rs::signature::{ECDSA_P256_SHA256_FIXED, ParsedPublicKey, RSA_PKCS1_2048_8192_SHA256, RSA_PSS_2048_8192_SHA256};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::Value;
use tilee_kit::secrets::is_same;
use tilee_rules::email::EmailAddress;
use tilee_rules::text;
use tilee_storage::Time;

use crate::keys::{Unfit, ed25519, p256, rsa};

/// How far a provider's clock may be from this server's.
pub(super) const LEEWAY: Duration = Duration::from_secs(60);
/// No token is longer, no name of a key and no subject.
const LONGEST: usize = 16 * 1024;
const LONGEST_KEY_ID: usize = 256;
const LONGEST_SUBJECT: usize = 255;

/// What is wrong with it.
type Because = &'static str;

/// One that was not checked yet.
pub(super) struct Token<'a> {
    algorithm: Algorithm,
    /// Which of the provider's keys it is signed with.
    key: Option<String>,
    signed: &'a str,
    signature: Vec<u8>,
    claims: Value,
}

/// How it may be signed, whatever a provider offers besides: with none that knows no key, and none with a shared secret.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Algorithm {
    Rs256,
    Ps256,
    Es256,
    EdDsa,
}

/// The keys that a provider signs with (JWKS, RFC 7517).
pub(super) struct Keys(Vec<Value>);

/// What a token must say to be for here and now.
pub(super) struct Expected<'a> {
    pub issuer: &'a str,
    pub client: &'a str,
    pub nonce: &'a str,
    pub now: Time,
}

/// What it says of whoever signed in.
#[derive(Debug, PartialEq)]
pub(super) struct Said {
    /// Who that is at this provider, for good.
    pub subject: String,
    /// The e-mail address that is theirs, as the provider says.
    pub address: Option<EmailAddress>,
    /// When they last proved to the provider who they are, where it says so.
    pub proved: Option<Time>,
}

impl Algorithm {
    const ALL: [Self; 4] = [Self::Rs256, Self::Ps256, Self::Es256, Self::EdDsa];

    const fn name(self) -> &'static str {
        match self {
            Self::Rs256 => "RS256",
            Self::Ps256 => "PS256",
            Self::Es256 => "ES256",
            Self::EdDsa => "EdDSA",
        }
    }
}

impl Keys {
    /// `None` for what is no list of keys. Those that something is encrypted with are left out.
    pub fn read(json: &Value) -> Option<Self> {
        let keys = json.get("keys")?.as_array()?;
        Some(Self(keys.iter().filter(|key| key.is_object() && key.get("use").is_none_or(|used| used == "sig")).cloned().collect()))
    }

    /// Whether the token names a key that is not among these, and so may be from one that is newer.
    pub(crate) fn lack(&self, token: &Token<'_>) -> bool {
        token.key.as_ref().is_some_and(|id| self.0.iter().all(|key| key["kid"] != **id))
    }

    /// The one that the token must be from: the one that it names, or the only one there is.
    fn of(&self, token: &Token<'_>) -> Result<ParsedPublicKey, Because> {
        let mut fitting = self.0.iter().filter(|key| token.key.as_ref().is_none_or(|id| key["kid"] == **id));
        let (Some(key), None) = (fitting.next(), fitting.next()) else { return Err("kid") };
        read_key(token.algorithm, key).map_err(|_| "key")
    }
}

impl<'a> Token<'a> {
    /// `offered` are the algorithms that the provider says it signs with.
    pub fn read(text: &'a str, offered: &[String]) -> Result<Self, Because> {
        const NO_TOKEN: Because = "token_format";
        let parts: Vec<_> = text.split('.').collect();
        let &[header, claims, signature] = &parts[..] else { return Err(NO_TOKEN) };
        if text.len() > LONGEST {
            return Err(NO_TOKEN);
        }
        let decoded = |part: &str| URL_SAFE_NO_PAD.decode(part).map_err(|_| NO_TOKEN);
        let object = |part: &str| serde_json::from_slice(&decoded(part)?).ok().filter(Value::is_object).ok_or(NO_TOKEN);
        let (header, claims, signature) = (object(header)?, object(claims)?, decoded(signature)?);
        let algorithm = Algorithm::ALL.into_iter().find(|algorithm| header["alg"] == algorithm.name() && offered.iter().any(|offered| offered == algorithm.name()));
        let algorithm = algorithm.ok_or("alg")?;
        // Something that whoever reads it must understand, and this does not.
        if header.get("crit").is_some() {
            return Err("crit");
        }
        let key = match header.get("kid") {
            None => None,
            Some(Value::String(id)) if (1..=LONGEST_KEY_ID).contains(&id.len()) => Some(id.clone()),
            Some(_) => return Err("kid"),
        };
        let signed = &text[..text.rfind('.').unwrap_or_default()];
        Ok(Self { algorithm, key, signed, signature, claims })
    }

    pub fn check(&self, keys: &Keys, expected: &Expected<'_>) -> Result<Said, Because> {
        let Self { signed, signature, claims, .. } = self;
        keys.of(self)?.verify_sig(signed.as_bytes(), signature).map_err(|_| "signature")?;
        let Expected { issuer, client, nonce, now } = *expected;
        if claims["iss"] != issuer {
            return Err("iss");
        }
        let audience = claims["aud"].as_array().map_or_else(|| std::slice::from_ref(&claims["aud"]), Vec::as_slice);
        if !audience.iter().all(Value::is_string) || !audience.iter().any(|one| one == client) {
            return Err("aud");
        }
        // Whom it was given to, which has to be said when it is for several.
        if claims.get("azp").map_or(audience.len() > 1, |given| given != client) {
            return Err("azp");
        }
        // A time, if it is there. What is none is wrong.
        let time = |name: Because| claims.get(name).map(|time| read_time(time).ok_or(name)).transpose();
        if time("exp")?.is_none_or(|ends| now >= ends + LEEWAY) {
            return Err("exp");
        }
        for name in ["iat", "nbf"] {
            if time(name)?.is_some_and(|begins| begins > now + LEEWAY) {
                return Err(name);
            }
        }
        if !claims["nonce"].as_str().is_some_and(|given| is_same(given, nonce)) {
            return Err("nonce");
        }
        let subject = claims["sub"].as_str().filter(|subject| (1..=LONGEST_SUBJECT).contains(&text::units(subject))).ok_or("sub")?;
        let proved = time("auth_time")?;
        // Nothing but `true` itself says that the provider made sure.
        let address = claims["email"].as_str().filter(|_| claims["email_verified"] == true).and_then(EmailAddress::read);
        Ok(Said { subject: subject.to_owned(), address, proved })
    }
}

/// A key as a provider gives it, if it is one for this algorithm.
fn read_key(algorithm: Algorithm, key: &Value) -> Result<ParsedPublicKey, Unfit> {
    if key.get("alg").is_some_and(|only| only != algorithm.name()) {
        return Err(Unfit::Algorithm);
    }
    let number = |name: &str| key[name].as_str().and_then(|number| URL_SAFE_NO_PAD.decode(number).ok()).ok_or(Unfit::Form);
    match (algorithm, key["kty"].as_str(), key["crv"].as_str()) {
        (Algorithm::Rs256, Some("RSA"), _) => rsa(&RSA_PKCS1_2048_8192_SHA256, &number("n")?, &number("e")?, 2048..=8192),
        (Algorithm::Ps256, Some("RSA"), _) => rsa(&RSA_PSS_2048_8192_SHA256, &number("n")?, &number("e")?, 2048..=8192),
        (Algorithm::Es256, Some("EC"), Some("P-256")) => p256(&ECDSA_P256_SHA256_FIXED, &number("x")?, &number("y")?),
        (Algorithm::EdDsa, Some("OKP"), Some("Ed25519")) => ed25519(&number("x")?),
        _ => Err(Unfit::Form),
    }
}

/// Seconds since 1970, of which some providers give parts.
fn read_time(seconds: &Value) -> Option<Time> {
    #[expect(clippy::cast_possible_truncation, reason = "one that is out of reach becomes the last there is")]
    seconds.as_f64().map(|seconds| Time((seconds * 1000.0) as i64))
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tilee_stand_ins::SigningKey;

    use super::*;

    const ISSUER: &str = "https://id.example.org";
    const NONCE: &str = "nnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnn";
    /// In seconds.
    const NOW: i64 = 1_798_099_200;

    /// The claims of a good token with others in their place.
    fn claims(change: &Value) -> Value {
        let mut claims = json!({ "iss": ISSUER, "aud": "board", "sub": "subject-of-anna", "nonce": NONCE, "iat": NOW, "exp": NOW + 300 });
        claims.as_object_mut().unwrap().extend(change.as_object().unwrap().clone());
        claims
    }

    /// What comes of a token that a provider with these keys gave.
    fn check(text: &str, keys: &[Value]) -> Result<Said, Because> {
        let token = Token::read(text, &Algorithm::ALL.map(|algorithm| algorithm.name().to_owned()))?;
        token.check(&Keys::read(&json!({ "keys": keys })).unwrap(), &Expected { issuer: ISSUER, client: "board", nonce: NONCE, now: Time(NOW * 1000) })
    }

    fn with(mut key: Value, change: &Value) -> Value {
        key.as_object_mut().unwrap().extend(change.as_object().unwrap().clone());
        key
    }

    #[test]
    fn each_kind_of_signature_holds_with_its_own_key_alone() {
        let kinds = Algorithm::ALL.map(Algorithm::name);
        let keys = kinds.map(|kind| SigningKey::new(kind, kind));
        let all = keys.each_ref().map(SigningKey::public);
        for (key, kind) in keys.iter().zip(kinds) {
            assert_eq!(check(&key.sign(&json!({}), &claims(&json!({}))), &all).map(|said| said.subject).as_deref(), Ok("subject-of-anna"), "{kind}");
            // Another's key, or what another kind makes of the same key.
            assert_eq!(check(&SigningKey::new(kind, kind).sign(&json!({}), &claims(&json!({}))), &all), Err("signature"), "{kind}");
            for other in kinds.into_iter().filter(|other| *other != kind) {
                assert_eq!(check(&key.sign(&json!({ "alg": other }), &claims(&json!({}))), &all), Err("key"), "{kind} as {other}");
            }
        }
        // An RSA key that is not for one alone may be for the other.
        let either = |mut key: Value| {
            key.as_object_mut().unwrap().remove("alg");
            key
        };
        let [rs256, ps256, ..] = all.map(either);
        assert!(check(&keys[0].sign(&json!({}), &claims(&json!({}))), &[rs256]).is_ok());
        assert_eq!(check(&keys[1].sign(&json!({ "alg": "RS256" }), &claims(&json!({}))), &[ps256]), Err("signature"));
    }

    #[test]
    fn no_other_kind_is_taken_whatever_the_provider_offers() {
        let key = SigningKey::new("ES256", "a");
        let offered = ["none", "HS256", "ES256", "RS512"].map(str::to_owned);
        for other in [json!("none"), json!("HS256"), json!("RS512"), json!("es256"), json!(null), json!(["ES256"])] {
            assert_eq!(Token::read(&key.sign(&json!({ "alg": other }), &claims(&json!({}))), &offered).err(), Some("alg"), "{other}");
        }
        // One that is known here has to be offered too.
        assert_eq!(Token::read(&SigningKey::new("EdDSA", "a").sign(&json!({}), &claims(&json!({}))), &offered).err(), Some("alg"));
        let unsigned = key.sign(&json!({ "alg": "none" }), &claims(&json!({})));
        assert_eq!(Token::read(&format!("{}.", unsigned.rsplit_once('.').unwrap().0), &offered).err(), Some("alg"));
    }

    #[test]
    fn the_key_is_the_one_that_the_token_names_or_the_only_one() {
        let (key, other) = (SigningKey::new("ES256", "a"), SigningKey::new("ES256", "b"));
        let [named, unnamed] = [json!({}), json!({ "kid": null })].map(|header| key.sign(&header, &claims(&json!({}))));
        let (own, others, encrypts) = (key.public(), other.public(), with(other.public(), &json!({ "use": "enc" })));
        assert!(check(&named, &[own.clone(), others.clone()]).is_ok());
        assert!(check(&unnamed, std::slice::from_ref(&own)).is_ok() && check(&unnamed, &[own.clone(), encrypts, json!("no key")]).is_ok());
        assert_eq!(check(&unnamed, &[own.clone(), others.clone()]), Err("kid"));
        assert_eq!(check(&named, std::slice::from_ref(&others)), Err("kid"));
        assert_eq!(check(&named, &[own.clone(), own.clone()]), Err("kid"));
        assert_eq!(check(&unnamed, std::slice::from_ref(&others)), Err("signature"));
        assert_eq!(check(&named, &[with(own.clone(), &json!({ "use": "enc" }))]), Err("kid"));
        for kid in [json!(""), json!(1), json!("k".repeat(257))] {
            assert_eq!(check(&key.sign(&json!({ "kid": kid }), &claims(&json!({}))), std::slice::from_ref(&own)), Err("kid"), "{kid}");
        }
        let keys = Keys::read(&json!({ "keys": [others] })).unwrap();
        assert!([(&named, true), (&unnamed, false)].iter().all(|(text, lacks)| keys.lack(&Token::read(text, &["ES256".to_owned()]).unwrap()) == *lacks));
        assert!(Keys::read(&json!({ "keys": "none" })).is_none() && Keys::read(&json!([own])).is_none());
    }

    #[test]
    fn a_key_has_the_form_that_its_kind_has() {
        let (rsa, curve) = (SigningKey::new("RS256", "a"), SigningKey::new("ES256", "a"));
        let token = |key: &SigningKey| key.sign(&json!({}), &claims(&json!({})));
        let short = rsa.public()["n"].as_str().unwrap()[..172].to_owned();
        for (key, change) in [
            (&rsa, json!({ "n": short })),
            (&rsa, json!({ "n": "not base64url!" })),
            (&rsa, json!({ "e": null })),
            (&rsa, json!({ "kty": "EC" })),
            (&curve, json!({ "crv": "P-384" })),
            (&curve, json!({ "x": "AAAA" })),
            (&curve, json!({ "y": curve.public()["x"] })),
            (&curve, json!({ "alg": "RS256" })),
        ] {
            assert_eq!(check(&token(key), &[with(key.public(), &change)]), Err("key"), "{change}");
        }
    }

    #[test]
    fn a_token_is_signed_as_it_is() {
        let key = SigningKey::new("ES256", "a");
        let good = key.sign(&json!({}), &claims(&json!({})));
        let of = |text: &str| check(text, &[key.public()]).err();
        assert_eq!(of(&good), None);
        let [header, _, signature] = good.split('.').collect::<Vec<_>>().try_into().unwrap();
        let other = URL_SAFE_NO_PAD.encode(claims(&json!({ "sub": "subject-of-berta" })).to_string());
        assert_eq!(of(&format!("{header}.{other}.{signature}")), Some("signature"));
        assert_eq!(of(&good[..good.len() - 2]), Some("signature"));
        assert_eq!(of(&format!("{good}AAAA")), Some("signature"));
        assert_eq!(of(&key.sign(&json!({ "crit": ["exp"] }), &claims(&json!({})))), Some("crit"));
        let array = URL_SAFE_NO_PAD.encode("[]");
        for text in ["", "one.two", "a.b.c.d", "not.a token.at all", &format!("{array}.{array}."), &format!("{header}.{array}."), &format!("{good}.{}", "A".repeat(LONGEST))] {
            assert_eq!(of(text), Some("token_format"), "{text}");
        }
    }

    #[test]
    fn it_is_for_this_server_for_now_and_for_what_was_asked() {
        let key = SigningKey::new("EdDSA", "a");
        let of = |change: Value| check(&key.sign(&json!({}), &claims(&change)), &[key.public()]);
        for change in [
            json!({ "aud": ["board"] }),
            json!({ "azp": "board" }),
            json!({ "aud": ["another", "board"], "azp": "board" }),
            json!({ "exp": NOW - 59 }),
            json!({ "iat": NOW + 60, "nbf": NOW + 60 }),
            json!({ "exp": NOW as f64 + 0.5 }),
            json!({ "sub": "s".repeat(255) }),
            json!({ "email": 42, "email_verified": "yes" }),
        ] {
            assert!(of(change.clone()).is_ok(), "{change}");
        }
        for (change, why) in [
            (json!({ "iss": format!("{ISSUER}/") }), "iss"),
            (json!({ "iss": null }), "iss"),
            (json!({ "aud": "another" }), "aud"),
            (json!({ "aud": [] }), "aud"),
            (json!({ "aud": ["board", 1], "azp": "board" }), "aud"),
            (json!({ "aud": ["another", "board"] }), "azp"),
            (json!({ "aud": ["another", "board"], "azp": "another" }), "azp"),
            (json!({ "azp": "another" }), "azp"),
            (json!({ "azp": null }), "azp"),
            (json!({ "exp": NOW - 60 }), "exp"),
            (json!({ "exp": (NOW + 300).to_string() }), "exp"),
            (json!({ "exp": null }), "exp"),
            (json!({ "iat": NOW + 61 }), "iat"),
            (json!({ "nbf": NOW + 61 }), "nbf"),
            (json!({ "nbf": "now" }), "nbf"),
            (json!({ "nonce": "another" }), "nonce"),
            (json!({ "nonce": null }), "nonce"),
            (json!({ "sub": "" }), "sub"),
            (json!({ "sub": 1 }), "sub"),
            (json!({ "sub": "s".repeat(256) }), "sub"),
            (json!({ "auth_time": NOW.to_string() }), "auth_time"),
            (json!({ "auth_time": null }), "auth_time"),
        ] {
            assert_eq!(of(change.clone()), Err(why), "{change}");
        }
        // One without an end is good for ever, and so for nothing.
        let mut endless = claims(&json!({}));
        endless.as_object_mut().unwrap().remove("exp");
        assert_eq!(check(&key.sign(&json!({}), &endless), &[key.public()]), Err("exp"));
    }

    #[test]
    fn it_says_whose_address_it_is_and_when_they_proved_who_they_are() {
        let key = SigningKey::new("EdDSA", "a");
        let of = |change: Value| check(&key.sign(&json!({}), &claims(&change)), &[key.public()]).unwrap();
        for (change, address) in [
            (json!({ "email": "Anna@Example.ORG", "email_verified": true }), Some("Anna@example.org")),
            (json!({ "email": "anna@example.org", "email_verified": false }), None),
            (json!({ "email": "anna@example.org", "email_verified": "true" }), None),
            (json!({ "email": "anna@example.org" }), None),
            (json!({ "email": "not an address", "email_verified": true }), None),
            (json!({ "email": ["anna@example.org"], "email_verified": true }), None),
            (json!({ "email_verified": true }), None),
        ] {
            assert_eq!(of(change.clone()).address.map(|address| address.to_string()).as_deref(), address, "{change}");
        }
        assert_eq!((of(json!({})).proved, of(json!({ "auth_time": NOW - 3600 })).proved), (None, Some(Time((NOW - 3600) * 1000))));
    }
}

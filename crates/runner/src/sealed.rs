//! What the page seals for the runner, so that the hub passes on what it cannot read.
//!
//! The page makes a key for this one thing, agrees with the runner's key on a secret (ECDH, P-256), and encrypts with what
//! HKDF-SHA-256 makes of that (AES-256-GCM). What it is for, and about, go in too: what was sealed as one thing does not
//! open as another. The page's side is `shell/src/server/login-crypto.ts`; `docs/test-vectors/` has examples that a browser made.

use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use aws_lc_rs::agreement::{ECDH_P256, PrivateKey, UnparsedPublicKey, agree};
use aws_lc_rs::error::Unspecified;
use aws_lc_rs::hkdf::{HKDF_SHA256, Salt};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use tilee_rules::addresses::MailServer;
use tilee_rules::secrets::{MAILBOX_MAX_BYTES, SecretName, VALUE_MAX_BYTES};

/// The length of a coordinate of a P-256 key.
const COORDINATE: usize = 32;
/// How a public key begins of which both coordinates follow.
const BOTH: u8 = 4;

/// More than any code that a service shows, or the address that it leads back to.
const PASTED_MAX_BYTES: usize = 2032;

/// What something was sealed for.
#[derive(Clone, Copy, Debug)]
pub enum Purpose<'a> {
    /// The value of the secret of this name.
    Secret(&'a SecretName),
    /// What the person pastes for the connection or the sign-in with this id.
    Pasted(&'a str),
    /// The name and the password for the mailbox on this server.
    Mailbox(&'a MailServer),
}

impl<'a> Purpose<'a> {
    /// The words for it in the key, what it is about, and how long it may be.
    fn parts(self) -> (&'static str, &'a str, usize) {
        match self {
            Self::Secret(name) => ("board-secret", name, VALUE_MAX_BYTES),
            Self::Pasted(id) => ("board-login-code", id, PASTED_MAX_BYTES),
            Self::Mailbox(server) => ("board-mail", server, MAILBOX_MAX_BYTES),
        }
    }
}

/// Something sealed, as it comes from the page.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sealed {
    ephemeral_key: PublicKey,
    iv: String,
    ciphertext: String,
}

/// A public key, as the page's cryptography reads and writes it (JWK).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PublicKey {
    kty: Kty,
    crv: Crv,
    x: String,
    y: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
enum Kty {
    #[serde(rename = "EC")]
    Ec,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
enum Crv {
    #[serde(rename = "P-256")]
    P256,
}

/// A key of the runner's. It is in this process's memory alone, and gone with it.
pub struct Key {
    private: PrivateKey,
    public: PublicKey,
}

impl Key {
    pub fn new() -> Result<Self, Unspecified> {
        Self::of(PrivateKey::generate(&ECDH_P256)?)
    }

    fn of(private: PrivateKey) -> Result<Self, Unspecified> {
        let point = private.compute_public_key()?;
        let (x, y) = point.as_ref().get(1..).and_then(|both| both.split_at_checked(COORDINATE)).ok_or(Unspecified)?;
        let public = PublicKey { kty: Kty::Ec, crv: Crv::P256, x: URL_SAFE_NO_PAD.encode(x), y: URL_SAFE_NO_PAD.encode(y) };
        Ok(Self { private, public })
    }

    /// The part of it that the page seals with.
    pub fn public(&self) -> &PublicKey {
        &self.public
    }

    /// The text that was sealed with this key for this purpose; `None` when it was not.
    pub fn open(&self, sealed: &Sealed, purpose: Purpose<'_>) -> Option<String> {
        let (info, about, most) = purpose.parts();
        self.open_as(sealed, info, about, most)
    }

    fn open_as(&self, sealed: &Sealed, info: &str, about: &str, most: usize) -> Option<String> {
        let bytes = |text: &str| URL_SAFE_NO_PAD.decode(text).ok();
        let (x, y) = (bytes(&sealed.ephemeral_key.x)?, bytes(&sealed.ephemeral_key.y)?);
        (x.len() == COORDINATE && y.len() == COORDINATE).then_some(())?;
        let point = [&[BOTH], x.as_slice(), y.as_slice()].concat();
        let nonce = Nonce::try_assume_unique_for_key(&bytes(&sealed.iv)?).ok()?;
        let mut text = bytes(&sealed.ciphertext)?;
        (text.len() <= most + AES_256_GCM.tag_len()).then_some(())?;

        let key = agree(&self.private, UnparsedPublicKey::new(&ECDH_P256, point), Unspecified, |shared| {
            let mut key = [0; 32];
            Salt::new(HKDF_SHA256, &[]).extract(shared).expand(&[info.as_bytes()], HKDF_SHA256)?.fill(&mut key)?;
            Ok(LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &key)?))
        });
        let length = key.ok()?.open_in_place(nonce, Aad::from(about.as_bytes()), &mut text).ok()?.len();
        text.truncate(length);
        String::from_utf8(text).ok()
    }
}

#[cfg(test)]
pub mod tests {
    use aws_lc_rs::rand;
    use serde_json::{Value, json};

    use super::*;

    /// Seals as the page does.
    pub fn seal(text: &str, to: &PublicKey, info: &str, about: &str) -> Value {
        let own = Key::new().unwrap();
        let bytes = |text: &str| URL_SAFE_NO_PAD.decode(text).unwrap();
        let point = [vec![BOTH], bytes(&to.x), bytes(&to.y)].concat();
        let mut iv = [0; 12];
        rand::fill(&mut iv).unwrap();
        let mut sealed = text.as_bytes().to_vec();
        agree(&own.private, UnparsedPublicKey::new(&ECDH_P256, point), Unspecified, |shared| {
            let mut key = [0; 32];
            Salt::new(HKDF_SHA256, &[]).extract(shared).expand(&[info.as_bytes()], HKDF_SHA256)?.fill(&mut key)?;
            LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &key)?).seal_in_place_append_tag(Nonce::assume_unique_for_key(iv), Aad::from(about.as_bytes()), &mut sealed)
        })
        .unwrap();
        json!({ "ephemeralKey": own.public(), "iv": URL_SAFE_NO_PAD.encode(iv), "ciphertext": URL_SAFE_NO_PAD.encode(sealed) })
    }

    #[test]
    fn what_a_browser_sealed_opens() {
        for (example, info, about, text) in [
            (include_str!("../../../docs/test-vectors/secret.json"), "board-secret", "name", "value"),
            (include_str!("../../../docs/test-vectors/login-code.json"), "board-login-code", "login", "code"),
        ] {
            let example: Value = serde_json::from_str(example).unwrap();
            let own = URL_SAFE_NO_PAD.decode(example["runnerKey"]["privateJwk"]["d"].as_str().unwrap()).unwrap();
            let key = Key::of(PrivateKey::from_private_key(&ECDH_P256, &own).unwrap()).unwrap();
            assert_eq!(serde_json::to_value(key.public()).unwrap(), example["runnerKey"]["publicJwk"]);
            let sealed = Sealed::deserialize(&example["request"]).unwrap();
            let about = example[about].as_str().unwrap();
            assert_eq!(key.open_as(&sealed, info, about, 8192).as_deref(), example[text].as_str());
            for (info, about, most) in [("board-mail", about, 8192), (info, "another", 8192), (info, about, 16)] {
                assert_eq!(key.open_as(&sealed, info, about, most), None);
            }
            assert_eq!(Key::new().unwrap().open_as(&sealed, info, about, 8192), None);
        }
    }

    #[test]
    fn what_is_not_sealed_does_not_open() {
        let key = Key::new().unwrap();
        let name = SecretName::try_from("API_KEY").unwrap();
        let good = seal("value", key.public(), "board-secret", "API_KEY");
        let open = |sealed: &Value| Sealed::deserialize(sealed).ok().and_then(|sealed| key.open(&sealed, Purpose::Secret(&name)));
        assert_eq!(open(&good).as_deref(), Some("value"));
        assert_eq!(key.open(&Sealed::deserialize(&good).unwrap(), Purpose::Pasted("API_KEY")), None);
        for (field, value) in [
            ("/iv", json!("AAAA")),
            ("/iv", json!("not base64!")),
            ("/ciphertext", json!("")),
            ("/ciphertext", json!("AAAA")),
            ("/ephemeralKey/x", json!("AAAA")),
            // No point of the curve.
            ("/ephemeralKey/x", json!(URL_SAFE_NO_PAD.encode([1; 32]))),
            ("/ephemeralKey/crv", json!("P-384")),
        ] {
            let mut bad = good.clone();
            *bad.pointer_mut(field).unwrap() = value;
            assert_eq!(open(&bad), None, "{field}");
        }
    }
}

//! The keys by which the two ends of a link know each other. A key pair is Ed25519, made from 32 random
//! bytes. There are no certificates and no authority that signs them: each end holds the other's
//! public key and accepts nobody else, so the public key is the name.

use std::fmt;
use std::str::FromStr;
use std::sync::Arc;

use anyhow::{Context, Result, anyhow};
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use tokio_rustls::rustls::crypto::aws_lc_rs::sign::any_eddsa_type;
use tokio_rustls::rustls::pki_types::{CertificateDer, PrivatePkcs8KeyDer};
use tokio_rustls::rustls::sign::CertifiedKey;

const KEY_BYTES: usize = 32;

/// How TLS carries an Ed25519 public key without a certificate (RFC 8410): these bytes, then the key.
const PUBLIC_PREFIX: [u8; 12] = [0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00];
/// The same for the private key (PKCS #8).
const PRIVATE_PREFIX: [u8; 16] = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20];

fn from_text(text: &str) -> Result<[u8; KEY_BYTES]> {
    let bytes = URL_SAFE_NO_PAD.decode(text).map_err(|_| anyhow!("not a key: 43 url-safe characters are expected"))?;
    bytes.try_into().map_err(|_| anyhow!("not a key: it has another length"))
}

/// One end of a link, as the other end knows it. Written as 43 url-safe characters.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct PublicKey([u8; KEY_BYTES]);

impl PublicKey {
    /// The key the other end showed in the handshake, or none when it is no Ed25519 key.
    pub(crate) fn from_tls(shown: &CertificateDer<'_>) -> Option<Self> {
        let key = shown.as_ref().strip_prefix(&PUBLIC_PREFIX)?;
        Some(Self(key.try_into().ok()?))
    }
}

impl fmt::Display for PublicKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&URL_SAFE_NO_PAD.encode(self.0))
    }
}

impl FromStr for PublicKey {
    type Err = anyhow::Error;
    fn from_str(text: &str) -> Result<Self> {
        from_text(text).map(Self)
    }
}

/// An end's own key. It has no `Debug` and no `Display`, so that it reaches no log by accident.
#[derive(Clone)]
pub struct SecretKey([u8; KEY_BYTES]);

impl SecretKey {
    pub fn generate() -> Result<Self> {
        let mut seed = [0; KEY_BYTES];
        SystemRandom::new().fill(&mut seed).map_err(|_| anyhow!("the system gave no random numbers"))?;
        Ok(Self(seed))
    }

    pub(crate) fn from_secret_text(text: &str) -> Result<Self> {
        from_text(text).map(Self)
    }

    /// The key as its file and the code for a machine hold it: whoever has it is this end.
    pub fn secret_text(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.0)
    }

    pub fn public(&self) -> Result<PublicKey> {
        let pair = Ed25519KeyPair::from_seed_unchecked(&self.0).map_err(|_| anyhow!("not a private key"))?;
        let public = pair.public_key().as_ref().try_into().context("a public key of another length")?;
        Ok(PublicKey(public))
    }

    /// The key as TLS uses it, with the public key in place of a certificate.
    pub(crate) fn for_tls(&self) -> Result<Arc<CertifiedKey>> {
        let private = PrivatePkcs8KeyDer::from([&PRIVATE_PREFIX[..], &self.0[..]].concat());
        let public = CertificateDer::from([&PUBLIC_PREFIX[..], &self.public()?.0[..]].concat());
        let signer = any_eddsa_type(&private).map_err(|error| anyhow!("TLS takes no such key: {error}"))?;
        Ok(Arc::new(CertifiedKey::new(vec![public], signer)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_survives_being_written_down() {
        let key = SecretKey::generate().unwrap();
        let again = SecretKey::from_secret_text(&key.secret_text()).unwrap();
        assert_eq!(key.public().unwrap(), again.public().unwrap());
        let public = key.public().unwrap();
        assert_eq!(public.to_string().parse::<PublicKey>().unwrap(), public);
        assert_eq!(public.to_string().len(), 43);
        assert_eq!(PublicKey::from_tls(&key.for_tls().unwrap().cert[0]), Some(public));
    }

    /// RFC 8032, section 7.1, test 1.
    #[test]
    fn a_known_seed_gives_its_known_public_key() {
        let hex = |text: &str| -> [u8; 32] {
            let bytes: Vec<u8> = (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap()).collect();
            bytes.try_into().unwrap()
        };
        let secret = SecretKey(hex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
        assert_eq!(secret.public().unwrap().0, hex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"));
    }

    #[test]
    fn what_is_no_key_is_refused() {
        for text in ["", "short", "=", &"a".repeat(44), "with spaces in it, forty-three characters!!!"] {
            assert!(text.parse::<PublicKey>().is_err(), "{text}");
        }
    }
}

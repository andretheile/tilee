//! A message encrypted for one device (RFC 8291): a key agreed between the device's and one made for this
//! message alone, and one record of `aes128gcm` (RFC 8188).

use aws_lc_rs::aead::{AES_128_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use aws_lc_rs::agreement::{ECDH_P256, PrivateKey, UnparsedPublicKey, agree};
use aws_lc_rs::error::Unspecified;
use aws_lc_rs::hkdf::{HKDF_SHA256, KeyType, Salt};
use aws_lc_rs::rand;

use super::Subscription;

/// The largest body that every push service takes (RFC 8291, 4).
const BODY_MOST: usize = 4096;
/// The salt, the record's size, and the sender's key with its length.
const HEADER: usize = 16 + 4 + 1 + 65;
const TAG: usize = 16;
/// The most a message may have before it is encrypted. One more byte marks its end.
pub(super) const PLAIN_MOST: usize = BODY_MOST - HEADER - TAG - 1;

/// A key's length, as HKDF asks for it.
struct Length(usize);

impl KeyType for Length {
    fn len(&self) -> usize {
        self.0
    }
}

pub(super) fn seal(to: &Subscription, message: &[u8]) -> Vec<u8> {
    let mut salt = [0; 16];
    rand::fill(&mut salt).expect("the system gives random bytes");
    let own = PrivateKey::generate(&ECDH_P256).expect("a key can always be made");
    seal_with(to, message, &own, salt).expect("a subscription holds a point of the curve")
}

/// The key and the salt are named only for the RFC's own example.
fn seal_with(to: &Subscription, message: &[u8], own: &PrivateKey, salt: [u8; 16]) -> Result<Vec<u8>, Unspecified> {
    let own_public = own.compute_public_key()?;
    let own_public = own_public.as_ref();
    let derive = |salt: &[u8], from: &[u8], info: &[&[u8]], out: &mut [u8]| Salt::new(HKDF_SHA256, salt).extract(from).expand(info, Length(out.len()))?.fill(out);

    let mut secret = [0; 32];
    agree(own, UnparsedPublicKey::new(&ECDH_P256, to.key), Unspecified, |shared| derive(&to.secret, shared, &[b"WebPush: info\0", &to.key, own_public], &mut secret))?;
    let (mut key, mut nonce) = ([0; 16], [0; 12]);
    derive(&salt, &secret, &[b"Content-Encoding: aes128gcm\0"], &mut key)?;
    derive(&salt, &secret, &[b"Content-Encoding: nonce\0"], &mut nonce)?;

    // The byte 2 ends the last record.
    let mut sealed = [message, &[2]].concat();
    LessSafeKey::new(UnboundKey::new(&AES_128_GCM, &key)?).seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::empty(), &mut sealed)?;
    let record_size = (BODY_MOST as u32).to_be_bytes();
    Ok([&salt[..], &record_size, &[own_public.len() as u8], own_public, &sealed].concat())
}

#[cfg(test)]
mod tests {
    use base64::Engine as _;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use serde_json::Value;

    use super::*;

    #[test]
    fn the_example_of_the_rfc_comes_out_as_it_stands_there() {
        let example: Value = serde_json::from_str(include_str!("../../../../docs/test-vectors/web-push.json")).unwrap();
        let text = |name: &str| example[name].as_str().unwrap();
        let bytes = |name: &str| URL_SAFE_NO_PAD.decode(text(name)).unwrap();
        let to = Subscription::parse("https://fcm.googleapis.com/x", text("receiverPublic"), text("auth")).unwrap();
        let own = PrivateKey::from_private_key(&ECDH_P256, &bytes("senderPrivate")).unwrap();
        let body = seal_with(&to, text("plaintext").as_bytes(), &own, bytes("salt").try_into().unwrap()).unwrap();
        assert_eq!(URL_SAFE_NO_PAD.encode(&body), text("body"));
        assert_ne!(seal(&to, b"the same"), seal(&to, b"the same"));
        assert_eq!(seal(&to, &[b'a'; PLAIN_MOST]).len(), BODY_MOST);
    }
}

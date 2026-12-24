//! Secrets: what is made at random, how it is kept, and the server's own secret with the keys that are drawn from it.

use std::fs;
use std::io::{self, Write as _};
use std::os::unix::fs::OpenOptionsExt as _;
use std::path::Path;

use aws_lc_rs::constant_time::verify_slices_are_equal;
use aws_lc_rs::digest::{SHA256, digest};
use aws_lc_rs::{hmac, rand};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;

pub(crate) fn random_bytes<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    // The system's own source, whose failure leaves nothing that could be done safely.
    rand::fill(&mut bytes).expect("the system gives random bytes");
    bytes
}

/// `N` random bytes in base64url.
#[must_use]
pub fn random<const N: usize>() -> String {
    URL_SAFE_NO_PAD.encode(random_bytes::<N>())
}

/// What nobody can guess: a session, a token, the code in a link. 43 characters.
#[must_use]
pub fn random_secret() -> String {
    random::<32>()
}

/// An id that nothing else has, in the form of a UUID (version 4).
#[must_use]
pub fn random_id() -> String {
    let mut bytes = [0; 16];
    rand::fill(&mut bytes).expect("the system gives random bytes");
    bytes[6] = bytes[6] & 0x0f | 0x40;
    bytes[8] = bytes[8] & 0x3f | 0x80;
    let id = hex(&bytes);
    [&id[..8], &id[8..12], &id[12..16], &id[16..20], &id[20..]].join("-")
}

/// The form in which a secret is kept and looked up, so that a copy of the database lets nobody in.
#[must_use]
pub fn hash(secret: &str) -> String {
    hex(digest(&SHA256, secret.as_bytes()).as_ref())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Whether two texts are the same. How long it takes tells nothing of where they differ, nor of how long they are.
#[must_use]
pub fn is_same(one: &str, other: &str) -> bool {
    let [one, other] = [one, other].map(|text| digest(&SHA256, text.as_bytes()));
    verify_slices_are_equal(one.as_ref(), other.as_ref()).is_ok()
}

/// The server's secret. Everything that it signs, or hides behind a key, is made with a key drawn from it for that
/// one purpose, and so nothing made for one purpose is ever taken for another.
pub struct ServerSecret(Vec<u8>);

const FILE: &str = "secret";

impl ServerSecret {
    #[must_use]
    pub fn of(secret: &[u8]) -> Self {
        Self(secret.to_vec())
    }

    /// The one in `{DATA_DIR}/secret`, which only the hub may read. It is made at the first start.
    pub fn load_or_make(data_dir: &Path) -> io::Result<Self> {
        fs::create_dir_all(data_dir)?;
        let file = data_dir.join(FILE);
        match fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&file) {
            Ok(mut new) => {
                let mut secret = [0; 32];
                rand::fill(&mut secret).map_err(|_| io::Error::other("the system gives no random bytes"))?;
                new.write_all(hex(&secret).as_bytes())?;
                new.sync_all()?;
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
        if !fs::symlink_metadata(&file)?.is_file() {
            return Err(io::Error::new(io::ErrorKind::InvalidData, format!("{} must be a regular file", file.display())));
        }
        let damaged = || io::Error::new(io::ErrorKind::InvalidData, format!("{} is damaged: delete it and restart (open widget frames will need a reload)", file.display()));
        from_hex(fs::read_to_string(&file)?.trim()).map(Self).ok_or_else(damaged)
    }

    /// The key for one purpose. What was made with it is only read again as long as the purpose has the same name.
    #[must_use]
    pub fn key(&self, purpose: &str) -> Key {
        Key::of(self.own().sign(purpose).as_ref())
    }

    /// The secret itself as a key, for what is signed with it since before there were purposes.
    #[must_use]
    pub fn own(&self) -> Key {
        Key::of(&self.0)
    }

    #[must_use]
    pub fn bytes(&self) -> &[u8] {
        &self.0
    }
}

/// At least 32 bytes, in lower case.
fn from_hex(text: &str) -> Option<Vec<u8>> {
    let digit = |byte: u8| match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        _ => None,
    };
    if text.len() < 64 || !text.len().is_multiple_of(2) {
        return None;
    }
    text.as_bytes().chunks(2).map(|pair| Some(digit(pair[0])? << 4 | digit(pair[1])?)).collect()
}

/// A key that signs for this server alone (HMAC with SHA-256).
pub struct Key(hmac::Key);

impl Key {
    #[must_use]
    pub fn of(bytes: &[u8]) -> Self {
        Self(hmac::Key::new(hmac::HMAC_SHA256, bytes))
    }

    #[must_use]
    pub fn sign(&self, text: &str) -> [u8; 32] {
        let mut signature = [0; 32];
        signature.copy_from_slice(hmac::sign(&self.0, text.as_bytes()).as_ref());
        signature
    }

    /// The signature in base64url, 43 characters.
    #[must_use]
    pub fn sign_text(&self, text: &str) -> String {
        URL_SAFE_NO_PAD.encode(self.sign(text))
    }

    /// The signature in hexadecimal, 64 characters.
    #[must_use]
    pub fn sign_hex(&self, text: &str) -> String {
        hex(&self.sign(text))
    }

    /// Whether `signature` is what [`Self::sign_text`] gives for the text.
    #[must_use]
    pub fn signed(&self, text: &str, signature: &str) -> bool {
        verify_slices_are_equal(self.sign_text(text).as_bytes(), signature.as_bytes()).is_ok()
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::{PermissionsExt as _, symlink};

    use super::*;

    #[test]
    fn what_is_random_is_never_the_same_and_safe_in_an_address() {
        let secret = random_secret();
        assert_eq!(secret.len(), 43);
        assert!(secret.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte)));
        assert_ne!(secret, random_secret());
        assert_eq!(random::<12>().len(), 16);
        let id = random_id();
        assert_eq!(id.split('-').map(str::len).collect::<Vec<_>>(), [8, 4, 4, 4, 12]);
        assert!(id.as_bytes()[14] == b'4' && b"89ab".contains(&id.as_bytes()[19]) && id != random_id(), "{id}");
    }

    #[test]
    fn a_secret_is_kept_as_its_sha_256() {
        assert_eq!(hash("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn texts_of_any_length_are_compared() {
        assert!(is_same("abc", "abc") && is_same("", ""));
        assert!(!is_same("abc", "abcd") && !is_same("abc", "abd") && !is_same("", "a"));
    }

    #[test]
    fn the_servers_secret_is_made_once_and_only_the_hub_reads_it() {
        let folder = tempfile::tempdir().unwrap();
        let data = folder.path().join("data");
        let made = ServerSecret::load_or_make(&data).unwrap();
        assert_eq!(made.bytes().len(), 32);
        let file = data.join(FILE);
        assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(fs::read_to_string(&file).unwrap(), hex(made.bytes()));
        assert_eq!(ServerSecret::load_or_make(&data).unwrap().bytes(), made.bytes());
        // Written by hand, with a line's end.
        fs::write(&file, format!("{}\n", "0f".repeat(40))).unwrap();
        assert_eq!(ServerSecret::load_or_make(&data).unwrap().bytes(), [15; 40]);
    }

    #[test]
    fn a_damaged_secret_stops_the_start_and_stays() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join(FILE);
        for damaged in ["", "0f0f", &"0F".repeat(32), &"0f".repeat(32)[1..], &"0g".repeat(32), &"é".repeat(40)] {
            fs::write(&file, damaged).unwrap();
            assert!(ServerSecret::load_or_make(folder.path()).is_err(), "{damaged}");
            assert_eq!(fs::read_to_string(&file).unwrap(), damaged);
        }
        fs::write(folder.path().join("elsewhere"), "0f".repeat(32)).unwrap();
        fs::remove_file(&file).unwrap();
        symlink("elsewhere", &file).unwrap();
        assert!(ServerSecret::load_or_make(folder.path()).is_err());
    }

    /// Made with Node: what the hub in TypeScript signed holds here.
    #[test]
    fn keys_are_drawn_as_they_always_were() {
        let secret = ServerSecret::of(&[7; 32]);
        let key = secret.key("oidc sign-in flows v1");
        let signature = "iwN9ApXOqpPlkyicbBxJTKpDi2J6hRyHuUP5f5slk4E";
        assert_eq!(key.sign_text("oidc flow\nabc"), signature);
        assert!(key.signed("oidc flow\nabc", signature));
        assert!(!key.signed("oidc flow\nabd", signature) && !key.signed("oidc flow\nabc", &signature[1..]) && !key.signed("oidc flow\nabc", ""));
        assert!(!secret.key("oidc pending identities v1").signed("oidc flow\nabc", signature));
        assert!(!secret.own().signed("oidc flow\nabc", signature));
    }
}

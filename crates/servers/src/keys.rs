//! Ed25519 keys: this server's own, kept in a file, and the public ones of others.

use std::fmt;
use std::fs;
use std::io::{self, Write as _};
use std::os::unix::fs::OpenOptionsExt as _;
use std::path::Path;

use aws_lc_rs::digest::{SHA256, digest};
use aws_lc_rs::rand;
use aws_lc_rs::signature::{ED25519, Ed25519KeyPair, KeyPair as _, UnparsedPublicKey};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rusqlite::types::{Assign, FromSql, FromSqlError, FromSqlResult, ToSql, ValueRef};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::name::ServerName;

/// How many of a server's former keys its card names.
pub(crate) const MOST_BEFORE: usize = 10;

/// `N` bytes that are written in base64url without padding, in exactly one way.
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, JsonSchema)]
#[serde(try_from = "String", into = "String")]
#[schemars(inline)]
pub struct Bytes<const N: usize>(pub [u8; N]);

/// A public key.
pub type PublicKey = Bytes<32>;
/// What a public key is named by: the first half of its SHA-256.
pub type KeyId = Bytes<16>;
/// A signature.
pub type Signature = Bytes<64>;
/// What is made at random to be told apart from every other: a share's id, a message's nonce, a code.
pub type Random = Bytes<16>;

#[derive(Debug, thiserror::Error)]
#[error("not {0} bytes in base64url")]
pub struct NotBytes(usize);

impl<const N: usize> Bytes<N> {
    pub fn parse(text: &str) -> Result<Self, NotBytes> {
        URL_SAFE_NO_PAD.decode(text).ok().and_then(|bytes| bytes.try_into().ok()).map(Self).ok_or(NotBytes(N))
    }

    /// From the system's own source, whose failure leaves nothing that could be done safely.
    pub fn random() -> Self {
        let mut bytes = [0; N];
        rand::fill(&mut bytes).expect("the system gives random bytes");
        Self(bytes)
    }
}

impl<const N: usize> fmt::Display for Bytes<N> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&URL_SAFE_NO_PAD.encode(self.0))
    }
}

impl<const N: usize> fmt::Debug for Bytes<N> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{self}")
    }
}

impl<const N: usize> TryFrom<String> for Bytes<N> {
    type Error = NotBytes;

    fn try_from(text: String) -> Result<Self, NotBytes> {
        Self::parse(&text)
    }
}

impl<const N: usize> From<Bytes<N>> for String {
    fn from(bytes: Bytes<N>) -> Self {
        bytes.to_string()
    }
}

impl<const N: usize> ToSql for Bytes<N> {
    fn to_sql(&self, to: Assign<'_>) -> rusqlite::Result<()> {
        self.to_string().to_sql(to)
    }
}

impl<const N: usize> FromSql for Bytes<N> {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        Self::parse(value.as_str()?).map_err(FromSqlError::other)
    }
}

impl PublicKey {
    pub fn id(&self) -> KeyId {
        let mut id = [0; 16];
        id.copy_from_slice(&digest(&SHA256, &self.0).as_ref()[..16]);
        Bytes(id)
    }

    pub fn signed(&self, text: &[u8], signature: &Signature) -> bool {
        UnparsedPublicKey::new(&ED25519, self.0).verify(text, &signature.0).is_ok()
    }
}

/// A key a server had before, and its signature under the key that came after it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Before {
    pub key: PublicKey,
    pub signature: Signature,
}

fn succession(server: &ServerName, next: &PublicKey) -> String {
    format!("tilee server key 1\n{server}\n{next}")
}

/// Whether `now` is the key of a server whose key was `kept`: the same, or its successor by an unbroken line of signatures.
pub(crate) fn succeeds(server: &ServerName, kept: &PublicKey, now: &PublicKey, before: &[Before]) -> bool {
    let mut next = now;
    for link in before.iter().take(MOST_BEFORE) {
        if next == kept {
            break;
        }
        if !link.key.signed(succession(server, next).as_bytes(), &link.signature) {
            return false;
        }
        next = &link.key;
    }
    next == kept
}

/// This server's key with those it had before.
pub struct ServerKey {
    pair: Ed25519KeyPair,
    pub public: PublicKey,
    pub before: Vec<Before>,
}

/// The key's file. Whoever reads it can speak as this server.
#[derive(Serialize, Deserialize)]
struct Kept {
    seed: Bytes<32>,
    #[serde(default)]
    before: Vec<Before>,
}

impl ServerKey {
    /// The key in `file`, made there first if there is none. A file that holds no key is an error and is
    /// never written over: another key would be another server to everyone who knows this one.
    pub fn load_or_make(file: &Path) -> io::Result<Self> {
        match fs::read(file) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            read => return Self::from_file(file, &read?),
        }
        let new = write_beside(file, &Kept { seed: Bytes::random(), before: Vec::new() })?;
        // A link, unlike a rename, never takes the place of a key that another process made meanwhile.
        let linked = fs::hard_link(&new, file);
        fs::remove_file(&new)?;
        match linked {
            Err(error) if error.kind() != io::ErrorKind::AlreadyExists => return Err(error),
            _ => sync_folder(file)?,
        }
        Self::from_file(file, &fs::read(file)?)
    }

    /// Puts a new key in `file`, signed by the one that is there, so that servers that know the old one take it.
    pub fn renew(file: &Path, server: &ServerName) -> io::Result<Self> {
        let old = Self::from_file(file, &fs::read(file)?)?;
        let seed = Bytes::random();
        let signature = old.sign(succession(server, &Self::from_seed(seed, Vec::new())?.public).as_bytes());
        let mut before = vec![Before { key: old.public, signature }];
        before.extend(old.before);
        before.truncate(MOST_BEFORE);
        fs::rename(write_beside(file, &Kept { seed, before })?, file)?;
        sync_folder(file)?;
        Self::from_file(file, &fs::read(file)?)
    }

    fn from_file(file: &Path, bytes: &[u8]) -> io::Result<Self> {
        let damaged = |_| io::Error::new(io::ErrorKind::InvalidData, format!("{} holds no server key; put back the one from your backup", file.display()));
        let kept: Kept = serde_json::from_slice(bytes).map_err(damaged)?;
        Self::from_seed(kept.seed, kept.before)
    }

    fn from_seed(seed: Bytes<32>, before: Vec<Before>) -> io::Result<Self> {
        let pair = Ed25519KeyPair::from_seed_unchecked(&seed.0).map_err(|_| io::Error::other("the key cannot be used"))?;
        let mut public = [0; 32];
        public.copy_from_slice(pair.public_key().as_ref());
        Ok(Self { pair, public: Bytes(public), before })
    }

    pub fn sign(&self, text: &[u8]) -> Signature {
        let mut signature = [0; 64];
        signature.copy_from_slice(self.pair.sign(text).as_ref());
        Bytes(signature)
    }
}

/// Writes a key into a new file beside `file`, for its owner alone and down to the disk, and says where.
fn write_beside(file: &Path, kept: &Kept) -> io::Result<std::path::PathBuf> {
    let new = file.with_extension(format!("{}.new", Random::random()));
    let mut out = fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&new)?;
    out.write_all(&serde_json::to_vec(kept)?)?;
    out.sync_all()?;
    Ok(new)
}

fn sync_folder(file: &Path) -> io::Result<()> {
    file.parent().map_or(Ok(()), |folder| fs::File::open(folder)?.sync_all())
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt as _;

    use super::*;

    fn name() -> ServerName {
        ServerName::parse("tilee.app").unwrap()
    }

    #[test]
    fn a_key_is_made_once_and_only_its_owner_reads_it() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("server-key");
        let made = ServerKey::load_or_make(&file).unwrap();
        assert_eq!(ServerKey::load_or_make(&file).unwrap().public, made.public);
        assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_damaged_file_is_not_written_over() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("server-key");
        fs::write(&file, "{\"seed\":\"short\"}").unwrap();
        assert!(ServerKey::load_or_make(&file).is_err());
        assert!(ServerKey::renew(&file, &name()).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "{\"seed\":\"short\"}");
    }

    #[test]
    fn a_new_key_is_known_by_the_old_ones() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("server-key");
        let first = ServerKey::load_or_make(&file).unwrap().public;
        let second = ServerKey::renew(&file, &name()).unwrap();
        let third = ServerKey::renew(&file, &name()).unwrap();
        assert_eq!(third.before.len(), 2);
        for kept in [first, second.public, third.public] {
            assert!(succeeds(&name(), &kept, &third.public, &third.before));
        }
        // Not backwards, not for another server, and not with a link missing.
        assert!(!succeeds(&name(), &third.public, &second.public, &second.before));
        assert!(!succeeds(&ServerName::parse("other.example").unwrap(), &first, &third.public, &third.before));
        assert!(!succeeds(&name(), &first, &third.public, &third.before[..1]));
        assert!(!succeeds(&name(), &first, &third.public, &third.before[1..]));
        assert!(!succeeds(&name(), &first, &PublicKey::random(), &third.before));
    }

    #[test]
    fn bytes_have_one_way_to_be_written() {
        let id = Random::random();
        assert_eq!(Random::parse(&id.to_string()).unwrap(), id);
        // 22 characters hold 132 bits: the last four must be nothing.
        assert!(Random::parse("AAAAAAAAAAAAAAAAAAAAAA").is_ok());
        for bad in ["AAAAAAAAAAAAAAAAAAAAAB", "AAAAAAAAAAAAAAAAAAAAAA==", "AAAAAAAAAAAAAAAAAAAAA", "", "AAAAAAAAAAAAAAAAAAAAA+"] {
            assert!(Random::parse(bad).is_err(), "{bad}");
        }
    }
}

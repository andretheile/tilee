//! The hub's key for push services, and the tokens signed with it (VAPID, RFC 8292).

use std::collections::HashMap;
use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair as _};
use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde_json::json;
use tokio_rustls::rustls::pki_types::PrivatePkcs8KeyDer;
use tokio_rustls::rustls::pki_types::pem::PemObject as _;
use url::Url;

/// Its file, beside the hub's database, so that a backup of the data folder has it.
const FILE: &str = "vapid-key.pem";
/// How long a token is good for, in seconds: a day would be allowed.
const TOKEN_LIVES: u64 = 12 * 60 * 60;
/// One that ends sooner than this is made anew. Apple wants none more often than each hour.
const TOKEN_RENEWED: u64 = 60 * 60;
/// There are four push services, some with many hosts.
const TOKENS_MOST: usize = 100;

#[derive(Debug, thiserror::Error)]
pub enum PushKeyError {
    #[error("{} is damaged: restore it from a backup, or delete it and restart (every device then has to allow notifications again)", .0.display())]
    Damaged(PathBuf),
    #[error("{} cannot be read: {error}", .file.display())]
    File { file: PathBuf, error: io::Error },
}

pub(super) struct HubKey {
    pair: EcdsaKeyPair,
    public: String,
    /// Whom a push service can turn to: the hub's public address.
    subject: String,
    /// The token for each push service, by its origin, and when it ends.
    tokens: Mutex<HashMap<String, (String, u64)>>,
}

impl HubKey {
    pub fn open(data: &Path, subject: &str) -> Result<Self, PushKeyError> {
        let file = data.join(FILE);
        let text = read_or_make(data, &file).map_err(|error| PushKeyError::File { file: file.clone(), error })?;
        let pair = PrivatePkcs8KeyDer::from_pem_slice(&text).ok().and_then(|key| EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, key.secret_pkcs8_der()).ok());
        let pair = pair.ok_or(PushKeyError::Damaged(file))?;
        let public = URL_SAFE_NO_PAD.encode(pair.public_key());
        Ok(Self { pair, public, subject: subject.to_owned(), tokens: Mutex::default() })
    }

    /// The point of the curve, uncompressed, as browsers take it for `applicationServerKey`.
    pub fn public(&self) -> &str {
        &self.public
    }

    /// The `Authorization` for a push service, the same for as long as it is good.
    pub(crate) fn token_for(&self, endpoint: &Url, now: SystemTime) -> String {
        let service = endpoint.origin().ascii_serialization();
        let now = now.duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
        let mut tokens = self.tokens.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((token, ends)) = tokens.get(&service)
            && *ends > now + TOKEN_RENEWED
        {
            return token.clone();
        }
        if tokens.len() == TOKENS_MOST {
            tokens.clear();
        }
        let ends = now + TOKEN_LIVES;
        let token = self.signed(&service, ends);
        tokens.insert(service, (token.clone(), ends));
        token
    }

    fn signed(&self, service: &str, ends: u64) -> String {
        let part = |value: serde_json::Value| URL_SAFE_NO_PAD.encode(value.to_string());
        let said = format!("{}.{}", part(json!({ "typ": "JWT", "alg": "ES256" })), part(json!({ "aud": service, "exp": ends, "sub": self.subject })));
        let signature = self.pair.sign(&SystemRandom::new(), said.as_bytes()).expect("a key that was read can sign");
        format!("vapid t={said}.{}, k={}", URL_SAFE_NO_PAD.encode(signature), self.public)
    }
}

fn read_or_make(data: &Path, file: &Path) -> io::Result<Vec<u8>> {
    match fs::symlink_metadata(file) {
        Ok(there) if there.is_file() => return fs::read(file),
        Ok(_) => return Err(io::Error::other("it must be a regular file")),
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
        Err(_) => {}
    }
    let key = EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING).and_then(|pair| pair.to_pkcs8v1()).map_err(|_| io::Error::other("no key could be made"))?;
    let lines: Vec<_> = STANDARD.encode(&key).into_bytes().chunks(64).map(<[u8]>::to_vec).collect();
    let text = [b"-----BEGIN PRIVATE KEY-----", &lines.join(&b'\n')[..], b"-----END PRIVATE KEY-----\n"].join(&b'\n');
    // Whole or not at all, and for the hub's own user alone, as every temporary file is.
    fs::create_dir_all(data)?;
    let mut new = tempfile::NamedTempFile::new_in(data)?;
    new.write_all(&text)?;
    new.as_file().sync_all()?;
    new.persist_noclobber(file)?;
    Ok(text)
}

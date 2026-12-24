use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use aws_lc_rs::aead::{AES_128_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use aws_lc_rs::agreement::{ECDH_P256, PrivateKey, UnparsedPublicKey, agree};
use aws_lc_rs::hkdf::{HKDF_SHA256, KeyType, Salt};
use aws_lc_rs::signature::{ECDSA_P256_SHA256_FIXED, UnparsedPublicKey as Signer};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;

use crate::{Asked, Certificate, Reply, Web};

/// The real push service whose name the stand-in has.
const HOST: &str = "fcm.googleapis.com";

/// A browser on a person's device, with the keys it made for the hub.
pub struct Device {
    name: String,
    key: PrivateKey,
    secret: [u8; 16],
}

impl Device {
    pub fn new(name: &str) -> Self {
        let mut secret = [0; 16];
        aws_lc_rs::rand::fill(&mut secret).unwrap();
        Self { name: name.to_owned(), key: PrivateKey::generate(&ECDH_P256).unwrap(), secret }
    }

    /// The three texts that the browser gives the hub: its address at the push service and its keys.
    pub fn subscription(&self) -> [String; 3] {
        [format!("https://{HOST}/{}", self.name), URL_SAFE_NO_PAD.encode(self.key.compute_public_key().unwrap()), URL_SAFE_NO_PAD.encode(self.secret)]
    }

    /// Takes a message apart as a browser does (RFC 8291 and RFC 8188), unless it is for another one.
    pub fn read(&self, message: &[u8]) -> Option<String> {
        let (salt, rest) = message.split_at_checked(16)?;
        let (size, rest) = rest.split_at_checked(4)?;
        let (sender, sealed) = rest.get(1..)?.split_at_checked(rest[0].into())?;
        assert_eq!(size, 4096_u32.to_be_bytes());
        let own = self.key.compute_public_key().unwrap();
        let secret: [u8; 32] =
            agree(&self.key, UnparsedPublicKey::new(&ECDH_P256, sender), (), |shared| Ok(derived(&self.secret, shared, &[b"WebPush: info\0", own.as_ref(), sender]))).ok()?;
        let key: [u8; 16] = derived(salt, &secret, &[b"Content-Encoding: aes128gcm\0"]);
        let nonce = Nonce::assume_unique_for_key(derived(salt, &secret, &[b"Content-Encoding: nonce\0"]));
        let mut plain = sealed.to_vec();
        let plain = LessSafeKey::new(UnboundKey::new(&AES_128_GCM, &key).unwrap()).open_in_place(nonce, Aad::empty(), &mut plain).ok()?;
        // The byte 2 ends the last record, and zeros may follow it.
        let end = plain.iter().rposition(|b| *b != 0).filter(|end| plain[*end] == 2)?;
        String::from_utf8(plain[..end].to_vec()).ok()
    }
}

struct Length(usize);

impl KeyType for Length {
    fn len(&self) -> usize {
        self.0
    }
}

fn derived<const N: usize>(salt: &[u8], from: &[u8], info: &[&[u8]]) -> [u8; N] {
    let mut out = [0; N];
    Salt::new(HKDF_SHA256, salt).extract(from).expand(info, Length(N)).unwrap().fill(&mut out).unwrap();
    out
}

/// A push service that takes every message and answers for each device what a test says, else 201.
pub struct PushStandIn {
    web: Web,
    answers: Arc<Mutex<HashMap<String, Answer>>>,
}

#[derive(Clone, Copy)]
struct Answer {
    status: u16,
    retry_after: Option<u32>,
}

impl PushStandIn {
    /// The certificate it has. Whoever is to reach it leads the name of the real service here.
    pub fn certificate() -> Certificate {
        Certificate::of(&[HOST])
    }

    pub async fn start(certificate: &Certificate) -> Self {
        let answers = Arc::<Mutex<HashMap<String, Answer>>>::default();
        let given = answers.clone();
        let web = Web::start(Some(certificate), move |asked| {
            let answer = given.lock().unwrap_or_else(PoisonError::into_inner).get(&asked.path).copied();
            async move {
                let Some(Answer { status, retry_after }) = answer else { return Reply::status(201) };
                let reply = Reply::status(status);
                if let Some(seconds) = retry_after { reply.with("retry-after", seconds.to_string()) } else { reply }
            }
        })
        .await;
        Self { web, answers }
    }

    pub fn address(&self) -> SocketAddr {
        self.web.address
    }

    /// From now on it answers this for a device.
    pub fn answer(&self, device: &Device, status: u16, retry_after: Option<u32>) {
        self.answers.lock().unwrap_or_else(PoisonError::into_inner).insert(format!("/{}", device.name), Answer { status, retry_after });
    }

    /// What it took for a device, in order, once each request proved to come from the hub at `origin`.
    pub fn taken_for(&self, device: &Device, origin: &str) -> Vec<Asked> {
        let path = format!("/{}", device.name);
        let taken: Vec<_> = self.web.asked().into_iter().filter(|asked| asked.path == path).collect();
        for asked in &taken {
            prove(asked.header("authorization").unwrap(), origin);
        }
        taken
    }

    pub fn count(&self) -> usize {
        self.web.asked().len()
    }
}

/// Checks a token as a push service does (RFC 8292): signed with the key it names, for this service, for a day
/// at most, and with somebody to turn to.
fn prove(authorization: &str, origin: &str) {
    let (token, key) = authorization.strip_prefix("vapid t=").unwrap().split_once(", k=").unwrap();
    let (said, signature) = token.rsplit_once('.').unwrap();
    let bytes = |text: &str| URL_SAFE_NO_PAD.decode(text).unwrap();
    Signer::new(&ECDSA_P256_SHA256_FIXED, bytes(key)).verify(said.as_bytes(), &bytes(signature)).unwrap();
    let (head, claims) = said.split_once('.').unwrap();
    let head = String::from_utf8(bytes(head)).unwrap();
    assert!(head.contains(r#""alg":"ES256""#) && head.contains(r#""typ":"JWT""#), "{head}");
    let claims: serde_json::Value = serde_json::from_slice(&bytes(claims)).unwrap();
    assert_eq!((claims["aud"].as_str(), claims["sub"].as_str()), (Some(&format!("https://{HOST}")[..]), Some(origin)));
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs();
    let ends = claims["exp"].as_u64().unwrap();
    assert!(ends > now && ends <= now + 24 * 60 * 60);
}

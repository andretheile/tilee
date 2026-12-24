//! A browser with a device that makes passkeys and signs in with them. A test changes what it sends, as whoever has a
//! program in place of a browser can.

use aws_lc_rs::digest::{SHA256, digest};
use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::signature::{ECDSA_P256_SHA256_ASN1_SIGNING, EcdsaKeyPair, KeyPair as _};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use minicbor::Encoder;
use serde_json::{Map, Value, json};
use tilee_entry::passkeys::{Assertion, Made};

pub const PRESENT: u8 = 1;
pub const VERIFIED: u8 = 4;
pub const MAY_BE_SYNCED: u8 = 8;
pub const SYNCED: u8 = 16;
const HAS_CREDENTIAL: u8 = 64;
pub const HAS_EXTENSIONS: u8 = 128;

pub const ORIGIN: &str = "https://tilee.example";
pub const HOST: &str = "tilee.example";

/// A passkey of ES256.
pub struct Device {
    pub credential: Vec<u8>,
    pair: EcdsaKeyPair,
    pub user_handle: Option<String>,
}

/// What a browser sends, before it is put together.
pub struct Sent {
    pub client: Map<String, Value>,
    pub host: &'static str,
    pub flags: u8,
    pub counter: u32,
    /// After everything else that the device says.
    pub rest: Vec<u8>,

    // Of a new passkey.
    /// COSE: type, algorithm, curve and the point's two numbers.
    pub key: Vec<u8>,
    pub format: &'static str,
    /// CBOR.
    pub statement: Vec<u8>,
    /// The new key's own signature in the statement.
    pub signs_itself: bool,
    pub is_discoverable: Option<bool>,
    pub transports: Value,

    // Of a sign-in.
    pub user_handle: Option<String>,
    pub signature: Option<Vec<u8>>,
}

pub fn cbor(write: impl FnOnce(&mut Encoder<&mut Vec<u8>>)) -> Vec<u8> {
    let mut bytes = Vec::new();
    write(&mut Encoder::new(&mut bytes));
    bytes
}

impl Device {
    pub fn new() -> Self {
        let mut credential = vec![0; 32];
        aws_lc_rs::rand::fill(&mut credential).unwrap();
        Self { credential, pair: EcdsaKeyPair::generate(&ECDSA_P256_SHA256_ASN1_SIGNING).unwrap(), user_handle: None }
    }

    fn key(&self) -> Vec<u8> {
        let point = self.pair.public_key().as_ref();
        cbor(|to| {
            to.map(5).unwrap().i64(1).unwrap().i64(2).unwrap().i64(3).unwrap().i64(-7).unwrap().i64(-1).unwrap().i64(1).unwrap();
            to.i64(-2).unwrap().bytes(&point[1..33]).unwrap().i64(-3).unwrap().bytes(&point[33..]).unwrap();
        })
    }

    fn sent(&self, ceremony: &str, options: &Value, flags: u8) -> Sent {
        let Value::Object(client) = json!({ "type": ceremony, "challenge": options["challenge"], "origin": ORIGIN, "crossOrigin": false }) else { unreachable!() };
        Sent {
            client,
            host: HOST,
            flags,
            counter: 0,
            rest: Vec::new(),
            key: self.key(),
            format: "none",
            statement: cbor(|to| _ = to.map(0).unwrap()),
            signs_itself: false,
            is_discoverable: Some(true),
            transports: json!(["internal", "hybrid"]),
            user_handle: self.user_handle.clone(),
            signature: None,
        }
    }

    pub fn make(&mut self, options: &Value) -> Made {
        self.make_with(options, |_| {})
    }

    pub fn make_with(&mut self, options: &Value, change: impl FnOnce(&mut Sent)) -> Made {
        let mut sent = self.sent("webauthn.create", options, PRESENT | VERIFIED | HAS_CREDENTIAL);
        change(&mut sent);
        self.user_handle = options["user"]["id"].as_str().map(str::to_owned);
        let length = u16::try_from(self.credential.len()).unwrap().to_be_bytes();
        let data = [&sent.data()[..], &[0; 16], &length, &self.credential, &sent.key, &sent.rest].concat();
        let client = sent.client();
        if sent.signs_itself {
            let signature = self.sign(&data, &client);
            sent.statement = cbor(|to| _ = to.map(2).unwrap().str("alg").unwrap().i64(-7).unwrap().str("sig").unwrap().bytes(&signature).unwrap());
        }
        let mut attestation = cbor(|to| _ = to.map(3).unwrap().str("fmt").unwrap().str(sent.format).unwrap().str("attStmt").unwrap());
        attestation.extend(&sent.statement);
        attestation.extend(cbor(|to| _ = to.str("authData").unwrap().bytes(&data).unwrap()));
        let id = URL_SAFE_NO_PAD.encode(&self.credential);
        let made = json!({
            "id": id,
            "rawId": id,
            "type": "public-key",
            "authenticatorAttachment": "platform",
            "clientExtensionResults": sent.is_discoverable.map_or_else(|| json!({}), |rk| json!({ "credProps": { "rk": rk } })),
            "response": { "clientDataJSON": URL_SAFE_NO_PAD.encode(client), "attestationObject": URL_SAFE_NO_PAD.encode(attestation), "transports": sent.transports },
        });
        serde_json::from_value(made).unwrap()
    }

    pub fn sign_in(&self, options: &Value) -> Assertion {
        self.sign_in_with(options, |_| {})
    }

    pub fn sign_in_with(&self, options: &Value, change: impl FnOnce(&mut Sent)) -> Assertion {
        let mut sent = self.sent("webauthn.get", options, PRESENT | VERIFIED);
        change(&mut sent);
        let (data, client) = ([sent.data(), sent.rest.clone()].concat(), sent.client());
        let signature = sent.signature.unwrap_or_else(|| self.sign(&data, &client));
        let id = URL_SAFE_NO_PAD.encode(&self.credential);
        let assertion = json!({
            "id": id,
            "rawId": id,
            "type": "public-key",
            "clientExtensionResults": {},
            "response": {
                "clientDataJSON": URL_SAFE_NO_PAD.encode(client),
                "authenticatorData": URL_SAFE_NO_PAD.encode(data),
                "signature": URL_SAFE_NO_PAD.encode(signature),
                "userHandle": sent.user_handle,
            },
        });
        serde_json::from_value(assertion).unwrap()
    }

    fn sign(&self, data: &[u8], client: &[u8]) -> Vec<u8> {
        let text = [data, digest(&SHA256, client).as_ref()].concat();
        self.pair.sign(&SystemRandom::new(), &text).unwrap().as_ref().to_vec()
    }
}

impl Sent {
    fn data(&self) -> Vec<u8> {
        [digest(&SHA256, self.host.as_bytes()).as_ref(), &[self.flags], &self.counter.to_be_bytes()].concat()
    }

    fn client(&self) -> Vec<u8> {
        serde_json::to_vec(&self.client).unwrap()
    }
}

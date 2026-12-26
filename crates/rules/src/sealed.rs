//! What a person types for one program alone, such as the value of a secret, as their page encrypts it for the key of that
//! program. The hub passes it on and cannot read it. How it is made and opened, `docs/test-vectors/` has examples of.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::checked::Not;

/// Something that a page encrypted.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Sealed {
    /// The page's half of the exchange, which it made for this one thing.
    pub ephemeral_key: PublicKey,
    pub iv: String,
    pub ciphertext: String,
}

/// The public half of a key, of an exchange over the curve P-256.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(try_from = "Jwk", into = "Jwk")]
pub struct PublicKey {
    x: String,
    y: String,
}

/// The form in which a browser has it. A field more, such as the private half, is no such key.
#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "PublicJwk")]
struct Jwk {
    #[schemars(extend("const" = "EC"))]
    kty: String,
    #[schemars(extend("const" = "P-256"))]
    crv: String,
    x: String,
    y: String,
}

const NO_KEY: Not = Not("a P-256 public key as a JWK, with kty, crv, x and y only");

impl PublicKey {
    /// The key at this point of the curve, whose coordinates are written in base64url.
    pub fn at(x: String, y: String) -> Result<Self, Not> {
        let is_coordinate = |text: &str| text.len() == 43 && is_base64url(text);
        if is_coordinate(&x) && is_coordinate(&y) { Ok(Self { x, y }) } else { Err(NO_KEY) }
    }

    pub fn x(&self) -> &str {
        &self.x
    }

    pub fn y(&self) -> &str {
        &self.y
    }
}

impl TryFrom<Jwk> for PublicKey {
    type Error = Not;

    fn try_from(Jwk { kty, crv, x, y }: Jwk) -> Result<Self, Not> {
        if kty == "EC" && crv == "P-256" { Self::at(x, y) } else { Err(NO_KEY) }
    }
}

impl From<PublicKey> for Jwk {
    fn from(PublicKey { x, y }: PublicKey) -> Self {
        Self { kty: "EC".to_owned(), crv: "P-256".to_owned(), x, y }
    }
}

pub fn is_base64url(text: &str) -> bool {
    text.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

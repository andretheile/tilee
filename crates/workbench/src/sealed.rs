//! What a person types for their workspace alone, such as the value of a secret. The page encrypts it for the key of the
//! program that is to have it; on the way here nobody can read it, and nothing of it is kept or logged.

use axum::http::StatusCode;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tilee_kit::typed::Body;
use tilee_kit::{Answer, Refusal};
use tilee_workspaces::Trigger;

/// The key for which a page encrypts, of an exchange over the curve P-256.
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

impl TryFrom<Jwk> for PublicKey {
    type Error = &'static str;

    fn try_from(Jwk { kty, crv, x, y }: Jwk) -> Result<Self, &'static str> {
        let is_coordinate = |text: &str| text.len() == 43 && is_base64url(text);
        if kty == "EC" && crv == "P-256" && is_coordinate(&x) && is_coordinate(&y) { Ok(Self { x, y }) } else { Err("a P-256 public key as a JWK has kty, crv, x and y only") }
    }
}

impl From<PublicKey> for Jwk {
    fn from(PublicKey { x, y }: PublicKey) -> Self {
        Self { kty: "EC".to_owned(), crv: "P-256".to_owned(), x, y }
    }
}

fn is_base64url(text: &str) -> bool {
    text.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

/// What a page encrypted.
#[derive(JsonSchema)]
#[schemars(rename_all = "camelCase")]
pub struct Sealed {
    ephemeral_key: PublicKey,
    iv: String,
    ciphertext: String,
}

/// What is said of one that is too large, or none. None of it repeats what was sent.
pub struct Limit {
    /// Of the bytes that are encrypted, with their tag of 16 bytes.
    pub most: usize,
    /// The code of one that is larger, and what is said of it.
    pub too_large: (&'static str, &'static str),
    /// The code of what is none.
    pub invalid: &'static str,
}

const TAG: usize = 16;

impl Sealed {
    /// Hands it on with this trigger.
    pub fn on(self, trigger: Trigger) -> Trigger {
        trigger.with("ephemeralKey", self.ephemeral_key).with("iv", self.iv).with("ciphertext", self.ciphertext)
    }

    pub async fn read(sent: Body<Self>, limit: &Limit) -> Answer<Self> {
        Ok(Self::read_beside(sent, None, limit).await?.0)
    }

    /// The same with what stands beside it in the field of this name, which anybody can read.
    pub(crate) async fn read_beside<T>(sent: Body<T>, name: Option<&str>, limit: &Limit) -> Answer<(Self, Value)> {
        let too_large = || Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, limit.too_large.0, limit.too_large.1);
        // As base64url in JSON, with the page's key beside it.
        let body = sent.sent().bytes(limit.most * 4 / 3 + 1024).await;
        let body = body.map_err(|refusal| if refusal.status() == StatusCode::PAYLOAD_TOO_LARGE { too_large() } else { refusal })?;
        let mut body: Value = serde_json::from_slice(&body).map_err(|_| Refusal::invalid("invalid_json", "the body must be JSON"))?;
        let beside = name.and_then(|name| body.as_object_mut()?.remove(name)).unwrap_or_default();
        let sealed = Self::of(body).map_err(|message| Refusal::invalid(limit.invalid, message))?;
        if sealed.ciphertext.len() * 3 / 4 > limit.most {
            return Err(too_large());
        }
        Ok((sealed, beside))
    }

    fn of(body: Value) -> Result<Self, &'static str> {
        const NO_KEY: &str = "ephemeralKey must be a P-256 public key as a JWK";
        let Value::Object(mut body) = body else { return Err("expected { \"ephemeralKey\", \"iv\", \"ciphertext\" }") };
        let [key, iv, ciphertext] = ["ephemeralKey", "iv", "ciphertext"].map(|name| body.remove(name).unwrap_or_default());
        if !body.is_empty() {
            return Err("expected only \"ephemeralKey\", \"iv\" and \"ciphertext\"");
        }
        let Value::Object(mut key) = key else { return Err(NO_KEY) };
        if key.contains_key("d") {
            return Err("ephemeralKey must be a public key");
        }
        // What browsers add when they export a key.
        for more in ["ext", "key_ops"] {
            key.remove(more);
        }
        let ephemeral_key = serde_json::from_value(Value::Object(Map::from_iter(key))).map_err(|_| NO_KEY)?;
        let Value::String(iv) = iv else { return Err("iv must be 12 bytes as base64url") };
        if iv.len() != 16 || !is_base64url(&iv) {
            return Err("iv must be 12 bytes as base64url");
        }
        match ciphertext {
            Value::String(text) if !text.is_empty() && is_base64url(&text) && text.len() % 4 != 1 => {
                if text.len() * 3 / 4 <= TAG {
                    return Err("ciphertext is too short to hold anything and its tag");
                }
                Ok(Self { ephemeral_key, iv, ciphertext: text })
            }
            _ => Err("ciphertext must be base64url"),
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn body() -> Value {
        json!({ "ephemeralKey": { "kty": "EC", "crv": "P-256", "x": "x".repeat(43), "y": "y".repeat(43), "ext": true, "key_ops": [] }, "iv": "i".repeat(16), "ciphertext": "c".repeat(30) })
    }

    fn with(at: &str, value: Value) -> Result<Sealed, &'static str> {
        let mut body = body();
        *body.pointer_mut(at).unwrap() = value;
        Sealed::of(body)
    }

    #[test]
    fn anything_else_is_refused_and_not_repeated() {
        assert!(Sealed::of(body()).is_ok());
        let said = |sealed: Result<Sealed, &'static str>| sealed.err().unwrap();
        assert_eq!(said(Sealed::of(json!([]))), "expected { \"ephemeralKey\", \"iv\", \"ciphertext\" }");
        assert_eq!(said(with("/ephemeralKey", json!("AAAA"))), "ephemeralKey must be a P-256 public key as a JWK");
        assert_eq!(said(with("/ephemeralKey/crv", json!("P-384"))), "ephemeralKey must be a P-256 public key as a JWK");
        assert_eq!(said(with("/ephemeralKey/x", json!("short"))), "ephemeralKey must be a P-256 public key as a JWK");
        assert_eq!(said(with("/iv", json!("i".repeat(15)))), "iv must be 12 bytes as base64url");
        for bad in [json!(""), json!("a b"), json!("ccccc"), json!(3), Value::Null] {
            assert_eq!(said(with("/ciphertext", bad)), "ciphertext must be base64url");
        }
        assert_eq!(said(with("/ciphertext", json!("c".repeat(22)))), "ciphertext is too short to hold anything and its tag");
        let mut more = body();
        more["value"] = json!("in the open");
        assert_eq!(said(Sealed::of(more)), "expected only \"ephemeralKey\", \"iv\" and \"ciphertext\"");
        let mut private = body();
        private["ephemeralKey"]["d"] = json!("d".repeat(43));
        assert_eq!(said(Sealed::of(private)), "ephemeralKey must be a public key");
    }
}

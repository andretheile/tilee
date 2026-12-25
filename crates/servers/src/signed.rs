//! Signed messages: the one form of HTTP Message Signatures (RFC 9421) that servers use with each other.
//!
//! The form is fixed, so a header is not parsed as the standard's general syntax. It is taken apart at
//! the places where something may differ, and what was signed is put together anew from what this server
//! knows itself: its own name, the path, the digest of the body it holds.

use aws_lc_rs::digest::{SHA256, digest};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};

use crate::keys::{KeyId, PublicKey, Random, ServerKey, Signature};
use crate::name::ServerName;

/// Where a server takes messages.
pub const INBOX: &str = "/api/servers/inbox";

const REQUEST_PARTS: &str = r#"("@method" "@authority" "@path" "content-digest")"#;
const ANSWER_PARTS: &str = r#"("@status" "content-digest" "signature";req;key="tilee")"#;
const CARD_PARTS: &str = r#"("@status" "content-digest")"#;
const LABEL: &str = "tilee=";
const END: &str = r#";alg="ed25519";tag="tilee-servers-1""#;

/// The three headers that sign a message, by their names. One that is missing is empty and holds for nothing.
#[derive(Clone, Debug, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", default)]
pub struct Headers {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub content_digest: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub signature_input: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub signature: String,
}

/// A signature's headers were not of the one form, or not those of this body.
#[derive(Debug, PartialEq, Eq)]
pub struct Malformed;

/// What a request says about itself before anything of it is proven.
#[derive(Debug)]
pub struct Claim {
    pub from: ServerName,
    pub key: KeyId,
    /// Seconds since 1970.
    pub created: u64,
    pub nonce: Random,
    signed: String,
    signature: Signature,
}

/// What an answer is an answer to: a request by its signature, or the card's request, which has none.
#[derive(Clone, Copy)]
pub enum To<'a> {
    Request(&'a Signature),
    Card,
}

/// Signs a message that `from` sends to `to`. The signature is given back too: the answer is held to it.
pub fn sign_request(key: &ServerKey, from: &ServerName, to: &ServerName, created: u64, body: &[u8]) -> (Headers, Signature) {
    let content_digest = digest_of(body);
    let nonce = Random::random();
    let params = format!(r#"{REQUEST_PARTS};created={created};nonce="{nonce}";keyid="{from}#{}"{END}"#, key.public.id());
    seal(key, request_base(to, &content_digest, &params), content_digest, &params)
}

/// Takes a request apart that came to the server `to`. Its sender is only claimed until `Claim::holds` says otherwise.
pub fn read_request(to: &ServerName, headers: &Headers, body: &[u8]) -> Result<Claim, Malformed> {
    let (params, signature) = open(headers, body)?;
    let rest = params.strip_prefix(REQUEST_PARTS).and_then(|rest| rest.strip_prefix(";created=")).ok_or(Malformed)?;
    let (created, rest) = rest.split_once(r#";nonce=""#).ok_or(Malformed)?;
    let (nonce, rest) = rest.split_once(r#"";keyid=""#).ok_or(Malformed)?;
    let (from, key) = key_id(rest)?;
    let nonce = Random::parse(nonce).map_err(|_| Malformed)?;
    Ok(Claim { from, key, created: seconds(created)?, nonce, signed: request_base(to, &headers.content_digest, params), signature })
}

impl Claim {
    /// Whether the one who has this key signed the request, for this server.
    pub fn holds(&self, key: &PublicKey) -> bool {
        key.id() == self.key && key.signed(self.signed.as_bytes(), &self.signature)
    }

    pub fn signature(&self) -> &Signature {
        &self.signature
    }
}

pub fn sign_answer(key: &ServerKey, from: &ServerName, to: To<'_>, created: u64, status: u16, body: &[u8]) -> Headers {
    let content_digest = digest_of(body);
    let params = format!(r#"{};created={created};keyid="{from}#{}"{END}"#, answer_parts(to), key.public.id());
    seal(key, answer_base(to, status, &content_digest, &params), content_digest, &params).0
}

/// Whether `key` signed this answer, to this request. When it was signed is not looked at: the request
/// it answers was made a moment ago.
pub(crate) fn answer_holds(key: &PublicKey, to: To<'_>, status: u16, headers: &Headers, body: &[u8]) -> bool {
    let Ok((params, signature)) = open(headers, body) else { return false };
    let id = params.strip_prefix(answer_parts(to)).and_then(|rest| rest.strip_prefix(";created=")).and_then(|rest| rest.split_once(r#";keyid=""#));
    let named = id.is_some_and(|(created, rest)| seconds(created).is_ok() && key_id(rest).is_ok_and(|(_, id)| id == key.id()));
    named && key.signed(answer_base(to, status, &headers.content_digest, params).as_bytes(), &signature)
}

fn answer_parts(to: To<'_>) -> &'static str {
    match to {
        To::Request(_) => ANSWER_PARTS,
        To::Card => CARD_PARTS,
    }
}

fn request_base(to: &ServerName, digest: &str, params: &str) -> String {
    base(&[(r#""@method""#, "POST"), (r#""@authority""#, to.as_str()), (r#""@path""#, INBOX), (r#""content-digest""#, digest)], params)
}

fn answer_base(to: To<'_>, status: u16, digest: &str, params: &str) -> String {
    let status = status.to_string();
    let mut parts = vec![(r#""@status""#, status.as_str()), (r#""content-digest""#, digest)];
    let request = if let To::Request(signature) = to { in_header(signature) } else { String::new() };
    if let To::Request(_) = to {
        parts.push((r#""signature";req;key="tilee""#, &request));
    }
    base(&parts, params)
}

/// The text that is signed (RFC 9421, section 2.5).
fn base(parts: &[(&str, &str)], params: &str) -> String {
    let mut text = String::new();
    for (name, value) in parts {
        text.extend([name, ": ", value, "\n"]);
    }
    text + r#""@signature-params": "# + params
}

fn seal(key: &ServerKey, base: String, content_digest: String, params: &str) -> (Headers, Signature) {
    let signature = key.sign(base.as_bytes());
    (Headers { content_digest, signature_input: format!("{LABEL}{params}"), signature: format!("{LABEL}{}", in_header(&signature)) }, signature)
}

/// The signature's parameters and the signature, once the digest is that of the body.
fn open<'a>(headers: &'a Headers, body: &[u8]) -> Result<(&'a str, Signature), Malformed> {
    if headers.content_digest != digest_of(body) {
        return Err(Malformed);
    }
    let params = headers.signature_input.strip_prefix(LABEL).ok_or(Malformed)?;
    let signature = headers.signature.strip_prefix(LABEL).and_then(|text| text.strip_prefix(':')?.strip_suffix(':')).ok_or(Malformed)?;
    let signature = STANDARD.decode(signature).ok().and_then(|bytes| bytes.try_into().ok()).ok_or(Malformed)?;
    Ok((params, crate::keys::Bytes(signature)))
}

fn digest_of(body: &[u8]) -> String {
    format!("sha-256=:{}:", STANDARD.encode(digest(&SHA256, body)))
}

fn in_header(signature: &Signature) -> String {
    format!(":{}:", STANDARD.encode(signature.0))
}

/// `<server>#<key id>"` and the end that every signature has.
fn key_id(rest: &str) -> Result<(ServerName, KeyId), Malformed> {
    let (server, key) = rest.strip_suffix(END).and_then(|rest| rest.strip_suffix('"')).and_then(|id| id.split_once('#')).ok_or(Malformed)?;
    Ok((ServerName::parse(server).map_err(|_| Malformed)?, KeyId::parse(key).map_err(|_| Malformed)?))
}

fn seconds(text: &str) -> Result<u64, Malformed> {
    text.parse().ok().filter(|n: &u64| n.to_string() == text).ok_or(Malformed)
}

#[cfg(test)]
mod tests {
    use aws_lc_rs::signature::Ed25519KeyPair;

    use super::*;

    fn server(name: &str) -> (ServerKey, ServerName, tempfile::TempDir) {
        let folder = tempfile::tempdir().unwrap();
        (ServerKey::load_or_make(&folder.path().join("server-key")).unwrap(), ServerName::parse(name).unwrap(), folder)
    }

    /// RFC 9421, appendix B.2.6, with the key of appendix B.1.4.
    #[test]
    fn the_text_that_is_signed_is_the_standards() {
        let params = r#"("date" "@method" "@path" "@authority" "content-type" "content-length");created=1618884473;keyid="test-key-ed25519""#;
        let text = base(
            &[
                (r#""date""#, "Tue, 20 Apr 2021 02:07:55 GMT"),
                (r#""@method""#, "POST"),
                (r#""@path""#, "/foo"),
                (r#""@authority""#, "example.com"),
                (r#""content-type""#, "application/json"),
                (r#""content-length""#, "18"),
            ],
            params,
        );
        let key = STANDARD.decode("MC4CAQAwBQYDK2VwBCIEIJ+DYvh6SEqVTm50DFtMDoQikTmiCqirVv9mWG9qfSnF").unwrap();
        let signature = Ed25519KeyPair::from_pkcs8_maybe_unchecked(&key).unwrap().sign(text.as_bytes());
        assert_eq!(STANDARD.encode(signature), "wqcAqbmYJ2ji2glfAMaRy4gruYYnx2nEFN2HN6jrnDnQCK1u02Gb04v9EDgwUPiu4A0w6vuQv5lIp5WPpBKRCw==");
    }

    #[test]
    fn a_digest_is_written_as_the_standard_does() {
        assert_eq!(digest_of(br#"{"hello": "world"}"#), "sha-256=:X48E9qOokqqrvdts8nOJRJN3OWDUoyWxBf7kbu9DBPE=:");
    }

    #[test]
    fn a_request_holds_for_its_sender_its_receiver_and_its_body_alone() {
        let ((key, from, _a), (other, to, _b)) = (server("tilee.app"), server("mira.example"));
        let (headers, signature) = sign_request(&key, &from, &to, 1_798_060_000, b"{}");
        let claim = read_request(&to, &headers, b"{}").unwrap();
        assert_eq!((claim.from.clone(), claim.key, claim.created, *claim.signature()), (from, key.public.id(), 1_798_060_000, signature));
        assert!(claim.holds(&key.public));
        assert!(!claim.holds(&other.public));
        // Another server cannot use it as its own message to a third one.
        assert!(!read_request(&ServerName::parse("third.example").unwrap(), &headers, b"{}").unwrap().holds(&key.public));
        assert_eq!(read_request(&to, &headers, b"{ }").unwrap_err(), Malformed);
    }

    #[test]
    fn nothing_in_the_headers_can_be_changed() {
        let ((key, from, _a), (_, to, _b)) = (server("tilee.app"), server("mira.example"));
        let (good, _) = sign_request(&key, &from, &to, 1_798_060_000, b"{}");
        let holds = |headers: &Headers| read_request(&to, headers, b"{}").is_ok_and(|claim| claim.holds(&key.public));
        assert!(holds(&good));
        for (old, new) in [
            ("1798060000", "1798060001"),
            ("1798060000", "01798060000"),
            ("1798060000", "+1798060000"),
            ("tilee.app", "tilee.apq"),
            ("tilee.app", "TILEE.APP"),
            ("ed25519", "hmac-sha256"),
            ("tilee-servers-1", "tilee-servers-2"),
            ("\"@path\" ", ""),
            ("\"@authority\" \"@path\"", "\"@path\" \"@authority\""),
            ("tilee=", "other="),
            ("tilee=", " tilee="),
            (";created", "; created"),
        ] {
            assert!(good.signature_input.contains(old), "{old}");
            assert!(!holds(&Headers { signature_input: good.signature_input.replacen(old, new, 1), ..good.clone() }), "{old} -> {new}");
        }
        for more in [";expires=1", ", other=()", " "] {
            assert!(!holds(&Headers { signature_input: format!("{}{more}", good.signature_input), ..good.clone() }));
            assert!(!holds(&Headers { signature: format!("{}{more}", good.signature), ..good.clone() }));
            assert!(!holds(&Headers { content_digest: format!("{}{more}", good.content_digest), ..good.clone() }));
        }
        assert!(!holds(&Headers::default()));
    }

    #[test]
    fn an_answer_answers_one_request() {
        let ((asker, from, _a), (key, to, _b)) = (server("tilee.app"), server("mira.example"));
        let (_, first) = sign_request(&asker, &from, &to, 1, b"{}");
        let (_, second) = sign_request(&asker, &from, &to, 1, b"{}");
        let headers = sign_answer(&key, &to, To::Request(&first), 2, 200, b"{}");
        assert!(answer_holds(&key.public, To::Request(&first), 200, &headers, b"{}"));
        assert!(!answer_holds(&key.public, To::Request(&second), 200, &headers, b"{}"));
        assert!(!answer_holds(&key.public, To::Request(&first), 404, &headers, b"{}"));
        assert!(!answer_holds(&key.public, To::Request(&first), 200, &headers, b"[]"));
        assert!(!answer_holds(&asker.public, To::Request(&first), 200, &headers, b"{}"));
        assert!(!answer_holds(&key.public, To::Card, 200, &headers, b"{}"));
        let card = sign_answer(&key, &to, To::Card, 2, 200, b"{}");
        assert!(answer_holds(&key.public, To::Card, 200, &card, b"{}"));
        assert!(!answer_holds(&key.public, To::Request(&first), 200, &card, b"{}"));
    }
}

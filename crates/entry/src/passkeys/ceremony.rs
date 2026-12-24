//! What a browser and its authenticator send when a passkey is made and when one signs in (Web Authentication Level 3,
//! sections 7.1 and 7.2), read and held to what this server asked for.
//!
//! A server here asks for a passkey that the device finds by itself, for the person's own check every time and for no
//! attestation. So the statement about who made the device is never read: one with certificates is refused, and no
//! certificate of a stranger's is ever looked at.

use aws_lc_rs::digest::{SHA256, digest};
use base64::Engine as _;
use base64::alphabet::URL_SAFE;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use minicbor::Decoder;
use minicbor::data::Type;
use serde::de::{Error as _, IgnoredAny};
use serde::{Deserialize, Deserializer, Serialize};

use super::cose::{Algorithm, PublicKey, Unfit, indefinite};
use super::settings::Site;
use super::store::Transport;

/// A credential's id has at most so many bytes.
const MOST_ID: usize = 1023;
/// The largest key of the algorithms, ML-DSA-87 with 2592 bytes, fits well.
const MOST_KEY: usize = 4096;

/// Bytes that a browser sends in base64url, at most `MOST` characters of it.
#[derive(Clone, Debug, PartialEq)]
struct Sent<const MOST: usize>(Vec<u8>);

/// Without padding. The bits that are left over in the last character may be anything, as browsers read it.
const BASE64URL: GeneralPurpose =
    GeneralPurpose::new(&URL_SAFE, GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::RequireNone).with_decode_allow_trailing_bits(true));

impl<'de, const MOST: usize> Deserialize<'de> for Sent<MOST> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        if text.is_empty() || text.len() > MOST {
            return Err(D::Error::custom("too short or too long"));
        }
        BASE64URL.decode(text).map(Self).map_err(|_| D::Error::custom("not base64url"))
    }
}

/// What the browser gives after it made a passkey. Fields that are not named here do not matter.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Made {
    id: Sent<1400>,
    raw_id: Sent<1400>,
    #[serde(rename = "type")]
    _type: PublicKeyType,
    #[serde(default)]
    client_extension_results: ExtensionResults,
    response: MadeResponse,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum PublicKeyType {
    PublicKey,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExtensionResults {
    cred_props: Option<CredentialProperties>,
}

#[derive(Clone, Debug, Deserialize)]
struct CredentialProperties {
    /// The browser's word on whether the device finds the passkey by itself.
    rk: Option<bool>,
}

#[derive(Clone, Debug, Deserialize)]
struct MadeResponse {
    #[serde(rename = "clientDataJSON")]
    client_data: Sent<8192>,
    #[serde(rename = "attestationObject")]
    attestation: Sent<16_384>,
    #[serde(default)]
    transports: Vec<Transport>,
}

/// What the browser gives when a passkey signs in.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Assertion {
    id: Sent<1400>,
    raw_id: Sent<1400>,
    #[serde(rename = "type")]
    _type: PublicKeyType,
    response: AssertionResponse,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssertionResponse {
    #[serde(rename = "clientDataJSON")]
    client_data: Sent<8192>,
    authenticator_data: Sent<8192>,
    signature: Sent<8192>,
    user_handle: Option<String>,
}

/// Why a new passkey is not taken, as the page says it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Refused {
    /// The device did not check that it is the person.
    NotVerified,
    NotDiscoverable,
    Algorithm,
    KeySize,
    Attestation,
    /// Anything else, which no browser sends by itself.
    Invalid,
}

/// Any error of a form. What is wrong in it is nobody's business but the sender's.
#[derive(Debug)]
pub(super) struct Malformed;

impl From<minicbor::decode::Error> for Malformed {
    fn from(_: minicbor::decode::Error) -> Self {
        Self
    }
}

impl From<Malformed> for Refused {
    fn from(_: Malformed) -> Self {
        Self::Invalid
    }
}

/// A passkey as its device made it.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct NewPasskey {
    pub credential: Vec<u8>,
    /// The key in the form the device gave it.
    pub key: Vec<u8>,
    pub algorithm: Algorithm,
    pub counter: u32,
    /// Those that are known, each once.
    pub transports: Vec<Transport>,
    /// It may be on several devices of the person's.
    pub may_be_synced: bool,
    pub synced: bool,
}

/// What a sign-in says, once everything in it but its signature was found right.
#[derive(Debug)]
pub(super) struct Claim {
    pub counter: u32,
    pub synced: bool,
    signed: Vec<u8>,
    signature: Vec<u8>,
}

/// Reads what the device says of a new passkey, made for this `challenge`.
pub(super) fn read_made(site: &Site, challenge: &str, accepted: &[Algorithm], made: &Made) -> Result<NewPasskey, Refused> {
    let client = ClientData::read(&made.response.client_data.0)?;
    let attestation = Attestation::read(&made.response.attestation.0)?;
    if attestation.is_foreign() {
        return Err(Refused::Attestation);
    }
    let data = AuthenticatorData::read(attestation.data)?;
    if !data.has(VERIFIED) {
        return Err(Refused::NotVerified);
    }
    let credential = data.credential.as_ref().ok_or(Refused::Invalid)?;
    let key = PublicKey::read(credential.key).map_err(|unfit| match unfit {
        Unfit::Form => Refused::Invalid,
        Unfit::Algorithm => Refused::Algorithm,
        Unfit::Size => Refused::KeySize,
    })?;
    if !accepted.contains(&key.algorithm) {
        return Err(Refused::Algorithm);
    }
    let is_right = made.id == made.raw_id
        && client.is_for(site, "webauthn.create", challenge)
        && data.is_for(site)
        && attestation.holds(&key, &made.response.client_data.0)
        && (1..=MOST_ID).contains(&credential.id.len())
        && credential.key.len() <= MOST_KEY;
    if !is_right {
        return Err(Refused::Invalid);
    }
    // A browser that does not say is believed, as it was asked for no other.
    if made.client_extension_results.cred_props.as_ref().and_then(|props| props.rk) == Some(false) {
        return Err(Refused::NotDiscoverable);
    }
    let mut transports = Vec::new();
    for transport in &made.response.transports {
        if *transport != Transport::Unknown && !transports.contains(transport) {
            transports.push(*transport);
        }
    }
    Ok(NewPasskey {
        credential: credential.id.to_vec(),
        key: credential.key.to_vec(),
        algorithm: key.algorithm,
        counter: data.counter,
        transports,
        may_be_synced: data.has(MAY_BE_SYNCED),
        synced: data.has(SYNCED),
    })
}

impl Assertion {
    /// The name of the passkey, in the form that it is stored in.
    pub(super) fn credential(&self) -> String {
        URL_SAFE_NO_PAD.encode(&self.id.0)
    }

    /// The random name of an account that the device was given with the passkey, if it says one.
    pub(super) fn user_handle(&self) -> Option<&str> {
        self.response.user_handle.as_deref().filter(|handle| !handle.is_empty())
    }

    /// Reads everything but whether the signature holds, for which it takes the passkey's key.
    pub(super) fn read(&self, site: &Site, challenge: &str) -> Result<Claim, Malformed> {
        let AssertionResponse { client_data, authenticator_data, signature, .. } = &self.response;
        let client = ClientData::read(&client_data.0)?;
        let data = AuthenticatorData::read(&authenticator_data.0)?;
        if self.id != self.raw_id || !client.is_for(site, "webauthn.get", challenge) || !data.is_for(site) || !data.has(VERIFIED) {
            return Err(Malformed);
        }
        Ok(Claim { counter: data.counter, synced: data.has(SYNCED), signed: signed_text(&authenticator_data.0, &client_data.0), signature: signature.0.clone() })
    }
}

impl Claim {
    pub(super) fn holds(&self, key: &PublicKey) -> bool {
        key.signed(&self.signed, &self.signature)
    }
}

/// What a device signs.
fn signed_text(authenticator_data: &[u8], client_data: &[u8]) -> Vec<u8> {
    [authenticator_data, digest(&SHA256, client_data).as_ref()].concat()
}

/// What the browser saw.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClientData {
    r#type: String,
    challenge: String,
    origin: String,
    #[serde(default)]
    cross_origin: bool,
    top_origin: Option<IgnoredAny>,
}

impl ClientData {
    fn read(json: &[u8]) -> Result<Self, Malformed> {
        serde_json::from_slice(json).map_err(|_| Malformed)
    }

    /// Whether it happened on a page of the server's own, and not in a frame of another site.
    fn is_for(&self, site: &Site, ceremony: &str, challenge: &str) -> bool {
        self.r#type == ceremony && self.challenge == challenge && self.origin == site.origin && !self.cross_origin && self.top_origin.is_none()
    }
}

// The flags of an authenticator.
const PRESENT: u8 = 1;
const VERIFIED: u8 = 1 << 2;
const MAY_BE_SYNCED: u8 = 1 << 3;
const SYNCED: u8 = 1 << 4;
const HAS_CREDENTIAL: u8 = 1 << 6;
const HAS_EXTENSIONS: u8 = 1 << 7;

/// What the device says (section 6.1).
struct AuthenticatorData<'a> {
    host_hash: &'a [u8; 32],
    flags: u8,
    counter: u32,
    credential: Option<Credential<'a>>,
}

struct Credential<'a> {
    id: &'a [u8],
    key: &'a [u8],
}

impl<'a> AuthenticatorData<'a> {
    fn read(bytes: &'a [u8]) -> Result<Self, Malformed> {
        let (host_hash, rest) = bytes.split_first_chunk().ok_or(Malformed)?;
        let ([flags], rest) = rest.split_first_chunk().ok_or(Malformed)?;
        let (counter, mut rest) = rest.split_first_chunk().ok_or(Malformed)?;
        let credential = if flags & HAS_CREDENTIAL == 0 {
            None
        } else {
            // First which model the device is.
            let (_, after) = rest.split_first_chunk::<16>().ok_or(Malformed)?;
            let (length, after) = after.split_first_chunk().ok_or(Malformed)?;
            let (id, after) = after.split_at_checked(u16::from_be_bytes(*length).into()).ok_or(Malformed)?;
            let (key, after) = split_item(after)?;
            rest = after;
            Some(Credential { id, key })
        };
        if flags & HAS_EXTENSIONS != 0 {
            let is_map = Decoder::new(rest).datatype()? == Type::Map;
            rest = if is_map { split_item(rest)?.1 } else { return Err(Malformed) };
        }
        // A passkey that is synced and must not be is of no device that keeps to the standard.
        let is_consistent = flags & SYNCED == 0 || flags & MAY_BE_SYNCED != 0;
        if !rest.is_empty() || !is_consistent {
            return Err(Malformed);
        }
        Ok(Self { host_hash, flags: *flags, counter: u32::from_be_bytes(*counter), credential })
    }

    fn has(&self, flag: u8) -> bool {
        self.flags & flag != 0
    }

    fn is_for(&self, site: &Site) -> bool {
        self.host_hash == digest(&SHA256, site.host.as_bytes()).as_ref() && self.has(PRESENT)
    }
}

/// The first item of CBOR, and what comes after it.
fn split_item(bytes: &[u8]) -> Result<(&[u8], &[u8]), Malformed> {
    let mut cbor = Decoder::new(bytes);
    cbor.skip()?;
    bytes.split_at_checked(cbor.position()).ok_or(Malformed)
}

/// What a device says when it makes a passkey, with a statement about itself (section 6.5.4).
struct Attestation<'a> {
    format: &'a str,
    data: &'a [u8],
    statement: Statement<'a>,
}

#[derive(Default)]
struct Statement<'a> {
    members: u64,
    algorithm: Option<i64>,
    signature: Option<&'a [u8]>,
    has_certificates: bool,
}

impl<'a> Attestation<'a> {
    fn read(bytes: &'a [u8]) -> Result<Self, Malformed> {
        let mut cbor = Decoder::new(bytes);
        let (mut format, mut data, mut statement) = (None, None, None);
        for _ in 0..cbor.map()?.ok_or_else(indefinite)? {
            match cbor.str()? {
                "fmt" if format.is_none() => format = Some(cbor.str()?),
                "authData" if data.is_none() => data = Some(cbor.bytes()?),
                "attStmt" if statement.is_none() => statement = Some(Statement::read(&mut cbor)?),
                "fmt" | "authData" | "attStmt" => return Err(Malformed),
                _ => cbor.skip()?,
            }
        }
        Ok(Self { format: format.ok_or(Malformed)?, data: data.ok_or(Malformed)?, statement: statement.ok_or(Malformed)? })
    }

    /// Whether it is anything else than none, or the new key's own signature, which says nothing about the device.
    fn is_foreign(&self) -> bool {
        match self.format {
            "none" => false,
            "packed" => self.statement.has_certificates,
            _ => true,
        }
    }

    fn holds(&self, key: &PublicKey, client_data: &[u8]) -> bool {
        if self.format == "none" {
            return self.statement.members == 0;
        }
        self.statement.algorithm == Some(key.algorithm.number()) && self.statement.signature.is_some_and(|signature| key.signed(&signed_text(self.data, client_data), signature))
    }
}

impl<'a> Statement<'a> {
    /// Reads no more of it than a key's own signature has. What is in other statements may have any form.
    fn read(cbor: &mut Decoder<'a>) -> Result<Self, Malformed> {
        let mut statement = Self { members: cbor.map()?.ok_or_else(indefinite)?, ..Self::default() };
        for _ in 0..statement.members {
            match cbor.str()? {
                "alg" => statement.algorithm = cbor.probe().i64().ok(),
                "sig" => statement.signature = cbor.probe().bytes().ok(),
                "x5c" => statement.has_certificates = true,
                _ => {}
            }
            cbor.skip()?;
        }
        Ok(statement)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;

    #[test]
    fn a_new_passkey_is_what_the_old_server_made_of_it() {
        let old: Value = serde_json::from_str(include_str!("../../tests/entry/old_server.json")).unwrap();
        let site = Site { origin: "https://tilee.example".into(), host: "tilee.example".into() };
        for case in old["cases"].as_array().unwrap() {
            let (stored, made) = (&case["stored"], Made::deserialize(&case["made"]).unwrap());
            let made = read_made(&site, case["creation"]["challenge"].as_str().unwrap(), &Algorithm::ALL, &made).unwrap();
            let synced = u8::from(made.synced);
            assert_eq!(stored["credential_id"], URL_SAFE_NO_PAD.encode(made.credential));
            assert_eq!(stored["public_key"], URL_SAFE_NO_PAD.encode(made.key));
            assert_eq!((&stored["algorithm"], &stored["counter"]), (&made.algorithm.number().into(), &made.counter.into()));
            assert_eq!(stored["transports"], serde_json::to_string(&made.transports).unwrap());
            assert_eq!((&stored["backed_up"], stored["device_type"] == "multiDevice"), (&synced.into(), made.may_be_synced));
        }
    }

    #[test]
    fn what_was_sent_is_read_as_browsers_read_it() {
        let read = |text: &str| serde_json::from_value::<Sent<8>>(text.into()).ok().map(|sent| sent.0);
        assert_eq!(read("_-8"), Some(vec![0xff, 0xef]));
        // Also with something in the bits that are left over.
        assert_eq!(read("_-9"), Some(vec![0xff, 0xef]));
        for text in ["", "_-8=", "/+8", "A", "AAAAAAAAA", " AAA"] {
            assert_eq!(read(text), None, "{text}");
        }
    }
}

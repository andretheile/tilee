//! The public keys of passkeys, in the form an authenticator gives them (COSE, RFC 9052 and 9053).

use aws_lc_rs::signature::VerificationAlgorithm;
use aws_lc_rs::signature::{ECDSA_P256_SHA256_ASN1, ED25519, ML_DSA_44, ML_DSA_65, ML_DSA_87, ParsedPublicKey, RSA_PKCS1_2048_8192_SHA256, RsaPublicKeyComponents};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use minicbor::Decoder;
use minicbor::data::Type;

/// A kind of signature that a server may accept.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Algorithm {
    Es256,
    EdDsa,
    Rs256,
    // These hold against quantum computers.
    MlDsa44,
    MlDsa65,
    MlDsa87,
}

impl Algorithm {
    pub const ALL: [Self; 6] = [Self::Es256, Self::EdDsa, Self::Rs256, Self::MlDsa44, Self::MlDsa65, Self::MlDsa87];

    /// Its number, which an authenticator is asked for and a stored passkey has.
    #[must_use]
    pub const fn number(self) -> i64 {
        match self {
            Self::Es256 => -7,
            Self::EdDsa => -8,
            Self::Rs256 => -257,
            Self::MlDsa44 => -48,
            Self::MlDsa65 => -49,
            Self::MlDsa87 => -50,
        }
    }

    /// As the setting and the page write it.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Es256 => "ES256",
            Self::EdDsa => "EdDSA",
            Self::Rs256 => "RS256",
            Self::MlDsa44 => "ML-DSA-44",
            Self::MlDsa65 => "ML-DSA-65",
            Self::MlDsa87 => "ML-DSA-87",
        }
    }

    #[must_use]
    pub fn of(number: i64) -> Option<Self> {
        Self::ALL.into_iter().find(|algorithm| algorithm.number() == number)
    }
}

/// Why a key is not taken.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Unfit {
    /// It is no key, or none that a signature could be checked with.
    Form,
    /// It is for a kind of signature that no server accepts.
    Algorithm,
    /// An RSA key of fewer than 2048 or more than 4096 bits.
    Size,
}

/// A key that signatures can be checked with.
#[derive(Debug)]
pub(super) struct PublicKey {
    pub algorithm: Algorithm,
    key: ParsedPublicKey,
}

// The names of a key's members, which mean something else for each type of key.
const TYPE: i64 = 1;
const ALGORITHM: i64 = 3;
const FIRST: i64 = -1;
const SECOND: i64 = -2;
const THIRD: i64 = -3;

/// Of RSA keys.
const BITS: std::ops::RangeInclusive<usize> = 2048..=4096;

/// The members of a key that matter here.
#[derive(Default)]
struct Members<'a> {
    kind: Option<i64>,
    algorithm: Option<i64>,
    curve: Option<i64>,
    first: Option<&'a [u8]>,
    second: Option<&'a [u8]>,
    third: Option<&'a [u8]>,
}

impl<'a> Members<'a> {
    fn read(cose: &'a [u8]) -> Result<Self, minicbor::decode::Error> {
        let mut cbor = Decoder::new(cose);
        let mut members = Self::default();
        let mut seen = Vec::new();
        for _ in 0..cbor.map()?.ok_or_else(indefinite)? {
            let name = cbor.i64()?;
            if seen.contains(&name) {
                return Err(minicbor::decode::Error::message("a member is there twice"));
            }
            seen.push(name);
            match name {
                TYPE => members.kind = Some(cbor.i64()?),
                ALGORITHM => members.algorithm = Some(cbor.i64()?),
                FIRST if cbor.datatype()? == Type::Bytes => members.first = Some(cbor.bytes()?),
                FIRST => members.curve = Some(cbor.i64()?),
                SECOND => members.second = Some(cbor.bytes()?),
                THIRD => members.third = Some(cbor.bytes()?),
                _ => cbor.skip()?,
            }
        }
        Ok(members)
    }
}

/// Authenticators write how long everything is in front of it.
pub(super) fn indefinite() -> minicbor::decode::Error {
    minicbor::decode::Error::message("of no definite length")
}

/// An ES256 key whose private half was thrown away when it was made.
const NOBODYS: &str = "pQECAyYgASFYIJSiOPBaCQkugv1LN7YaaUF3gWoXu9C1fHC1MV-CCnt7IlggJv48FkJsJSwh-k4JywJ3Z1_71S8ZEWbmG6JHKSAyo7A";

impl PublicKey {
    /// A key that no signature holds with. To check one with it takes as long as with a person's.
    pub fn nobodys() -> Self {
        let cose = URL_SAFE_NO_PAD.decode(NOBODYS).expect("it is base64url");
        Self::read(&cose).expect("it is a key")
    }

    pub fn read(cose: &[u8]) -> Result<Self, Unfit> {
        let Members { kind, algorithm, curve, first, second, third } = Members::read(cose).map_err(|_| Unfit::Form)?;
        let algorithm = Algorithm::of(algorithm.ok_or(Unfit::Form)?).ok_or(Unfit::Algorithm)?;
        let key = match (algorithm, kind, curve, first, second, third) {
            (Algorithm::Es256, Some(2), Some(1), None, Some(x), Some(y)) if x.len() == 32 && y.len() == 32 => parse(&ECDSA_P256_SHA256_ASN1, &[&[4], x, y].concat()),
            (Algorithm::EdDsa, Some(1), Some(6), None, Some(x), None) if x.len() == 32 => parse(&ED25519, x),
            (Algorithm::Rs256, Some(3), None, Some(modulus), Some(exponent), None) => {
                let (n, e) = (without_zeros(modulus), without_zeros(exponent));
                if !BITS.contains(&bits(n)) {
                    return Err(Unfit::Size);
                }
                RsaPublicKeyComponents { n, e }.to_parsed_public_key(&RSA_PKCS1_2048_8192_SHA256).map_err(|_| Unfit::Form)
            }
            (Algorithm::MlDsa44, Some(7), None, Some(key), None, None) if key.len() == 1312 => parse(&ML_DSA_44, key),
            (Algorithm::MlDsa65, Some(7), None, Some(key), None, None) if key.len() == 1952 => parse(&ML_DSA_65, key),
            (Algorithm::MlDsa87, Some(7), None, Some(key), None, None) if key.len() == 2592 => parse(&ML_DSA_87, key),
            _ => Err(Unfit::Form),
        }?;
        Ok(Self { algorithm, key })
    }

    #[must_use]
    pub fn signed(&self, text: &[u8], signature: &[u8]) -> bool {
        self.key.verify_sig(text, signature).is_ok()
    }
}

/// The library takes other forms of a key too, by its look. So whoever calls this has checked how long it is.
fn parse(algorithm: &'static dyn VerificationAlgorithm, key: &[u8]) -> Result<ParsedPublicKey, Unfit> {
    ParsedPublicKey::new(algorithm, key).map_err(|_| Unfit::Form)
}

fn without_zeros(number: &[u8]) -> &[u8] {
    &number[number.iter().take_while(|byte| **byte == 0).count()..]
}

/// How many bits a number has that begins with no zero byte.
fn bits(number: &[u8]) -> usize {
    number.first().map_or(0, |first| number.len() * 8 - first.leading_zeros() as usize)
}

#[cfg(test)]
mod tests {
    use minicbor::Encoder;

    use super::*;

    fn rsa(modulus: &[u8], exponent: &[u8]) -> Result<Algorithm, Unfit> {
        let mut cose = Vec::new();
        let mut to = Encoder::new(&mut cose);
        to.map(4).unwrap().i64(TYPE).unwrap().i64(3).unwrap().i64(ALGORITHM).unwrap().i64(-257).unwrap();
        to.i64(FIRST).unwrap().bytes(modulus).unwrap().i64(SECOND).unwrap().bytes(exponent).unwrap();
        PublicKey::read(&cose).map(|key| key.algorithm)
    }

    /// An odd number of so many bits.
    fn number(bits: usize) -> Vec<u8> {
        let mut number = vec![0xff; bits.div_ceil(8)];
        number[0] >>= number.len() * 8 - bits;
        number
    }

    #[test]
    fn an_rsa_key_has_2048_to_4096_bits() {
        for (bits, read) in
            [(512, Err(Unfit::Size)), (2047, Err(Unfit::Size)), (2048, Ok(Algorithm::Rs256)), (3072, Ok(Algorithm::Rs256)), (4096, Ok(Algorithm::Rs256)), (4097, Err(Unfit::Size))]
        {
            assert_eq!(rsa(&number(bits), &[1, 0, 1]), read, "{bits}");
        }
        assert_eq!(rsa(&[], &[1, 0, 1]), Err(Unfit::Size));
        // Zeros in front make it no larger.
        assert_eq!(rsa(&[vec![0; 192], number(512)].concat(), &[1, 0, 1]), Err(Unfit::Size));
        assert_eq!(rsa(&[vec![0], number(2048)].concat(), &[0, 1, 0, 1]), Ok(Algorithm::Rs256));
    }

    #[test]
    fn an_rsa_key_has_an_odd_exponent_from_3() {
        assert_eq!(rsa(&number(2048), &[3]), Ok(Algorithm::Rs256));
        for exponent in [&[][..], &[0], &[1], &[2], &[1, 0, 0], &[1, 0, 0, 0, 0, 0, 0, 0, 1]] {
            assert_eq!(rsa(&number(2048), exponent), Err(Unfit::Form), "{exponent:?}");
        }
    }

    #[test]
    fn a_member_is_there_once() {
        let once = URL_SAFE_NO_PAD.decode(NOBODYS).unwrap();
        // One more: the curve again.
        let twice = [&[0xa6], &once[1..], &[0x20, 0x01]].concat();
        assert!(PublicKey::read(&once).is_ok());
        assert_eq!(PublicKey::read(&twice).err(), Some(Unfit::Form));
    }
}

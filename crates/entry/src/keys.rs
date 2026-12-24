//! Public keys that somebody else gives, from the numbers they are made of.

use std::ops::RangeInclusive;

use aws_lc_rs::signature::{ED25519, EcdsaVerificationAlgorithm, ParsedPublicKey, RsaParameters, RsaPublicKeyComponents, VerificationAlgorithm};

/// Why a key is not taken.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Unfit {
    /// It is no key, or none that a signature could be checked with.
    Form,
    /// It is for a kind of signature that nobody asked for.
    Algorithm,
    /// An RSA key of too few bits, or of too many.
    Size,
}

/// On the curve P-256.
pub(crate) fn p256(algorithm: &'static EcdsaVerificationAlgorithm, x: &[u8], y: &[u8]) -> Result<ParsedPublicKey, Unfit> {
    if x.len() == y.len() { parse(algorithm, &[&[4], x, y].concat(), 65) } else { Err(Unfit::Form) }
}

pub(crate) fn ed25519(x: &[u8]) -> Result<ParsedPublicKey, Unfit> {
    parse(&ED25519, x, 32)
}

pub(crate) fn rsa(algorithm: &'static RsaParameters, modulus: &[u8], exponent: &[u8], bits: RangeInclusive<usize>) -> Result<ParsedPublicKey, Unfit> {
    let (n, e) = (without_zeros(modulus), without_zeros(exponent));
    let has = n.first().map_or(0, |first| n.len() * 8 - first.leading_zeros() as usize);
    if !bits.contains(&has) {
        return Err(Unfit::Size);
    }
    RsaPublicKeyComponents { n, e }.to_parsed_public_key(algorithm).map_err(|_| Unfit::Form)
}

/// The library takes other forms of a key too, by its look. So it is said here how long this one is.
pub(crate) fn parse(algorithm: &'static dyn VerificationAlgorithm, key: &[u8], length: usize) -> Result<ParsedPublicKey, Unfit> {
    if key.len() == length { ParsedPublicKey::new(algorithm, key).map_err(|_| Unfit::Form) } else { Err(Unfit::Form) }
}

fn without_zeros(number: &[u8]) -> &[u8] {
    &number[number.iter().take_while(|byte| **byte == 0).count()..]
}

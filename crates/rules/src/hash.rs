//! The hash by which two sides see that they mean the same text or file.

use std::fmt::Write;

use aws_lc_rs::digest::{SHA256, digest};

use crate::checked::{Not, checked_text};

checked_text! {
    /// The SHA-256 of a text or a file, in lower-case hex.
    Sha256, check_sha256, Not
}

impl Sha256 {
    pub fn of(bytes: impl AsRef<[u8]>) -> Self {
        Self(sha256(bytes))
    }
}

/// The SHA-256 of some bytes, in lower-case hex.
pub fn sha256(bytes: impl AsRef<[u8]>) -> String {
    let hash = digest(&SHA256, bytes.as_ref());
    hash.as_ref().iter().fold(String::with_capacity(64), |mut hex, byte| {
        _ = write!(hex, "{byte:02x}");
        hex
    })
}

fn check_sha256(text: &str) -> Result<(), Not> {
    let is = text.len() == 64 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    if is { Ok(()) } else { Err(Not("a SHA-256")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn is_the_known_one() {
        let known = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert_eq!(sha256("abc"), known);
        assert_eq!(Sha256::try_from(known), Ok(Sha256::of("abc")));
        for not in ["", &known[1..], &known.to_uppercase(), &format!("{known}0")] {
            assert!(Sha256::try_from(not).is_err(), "{not}");
        }
    }
}

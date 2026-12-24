//! The versions of documents, by what each is made of. A document is made for a request that needs it, and not
//! only to say that it is as it was. A restart loses the versions, and they are known again when asked for.

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

use aws_lc_rs::digest::{Context, SHA256};
use tilee_rules::hash;

/// How many versions are known.
const KNOWN_MOST: usize = 4096;

pub(super) type Key = [u8; 32];

#[derive(Default)]
pub(super) struct Versions(Mutex<Known>);

#[derive(Default)]
struct Known {
    versions: HashMap<Key, Version>,
    /// Counts what is asked, to tell which version was not asked for the longest.
    asked: u64,
}

struct Version {
    etag: String,
    account: String,
    asked: u64,
}

impl Versions {
    pub fn known(&self, key: Key) -> Option<String> {
        let mut known = self.lock();
        known.asked += 1;
        let asked = known.asked;
        let version = known.versions.get_mut(&key)?;
        version.asked = asked;
        Some(version.etag.clone())
    }

    pub fn keep(&self, key: Key, account: &str, etag: &str) {
        let mut known = self.lock();
        if known.versions.len() >= KNOWN_MOST {
            // An eighth at once, so that the versions are looked through only so often.
            let mut asked: Vec<_> = known.versions.values().map(|version| version.asked).collect();
            let (_, oldest, _) = asked.select_nth_unstable(KNOWN_MOST / 8);
            let oldest = *oldest;
            known.versions.retain(|_, version| version.asked > oldest);
        }
        let asked = known.asked;
        known.versions.insert(key, Version { etag: etag.to_owned(), account: account.to_owned(), asked });
    }

    pub fn forget(&self, account: &str) {
        self.lock().versions.retain(|_, version| version.account != account);
    }

    /// Nothing here is ever half changed, so what a thread left that panicked is still right.
    fn lock(&self) -> MutexGuard<'_, Known> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The key of a document that is made of `parts`.
pub(super) fn key(parts: &[&str]) -> Key {
    let mut hash = Context::new(&SHA256);
    for part in parts {
        hash.update(&(part.len() as u64).to_be_bytes());
        hash.update(part.as_bytes());
    }
    let mut key = Key::default();
    key.copy_from_slice(hash.finish().as_ref());
    key
}

/// The ETag of a document: the first 24 hexadecimal digits of its SHA-256.
pub(super) fn etag(document: &str) -> String {
    format!("\"{}\"", &hash::sha256(document)[..24])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_versions_that_are_asked_for_stay_known() {
        let versions = Versions::default();
        let of = |i: usize| key(&[&i.to_string()]);
        for i in 0..KNOWN_MOST + 10 {
            assert_eq!(versions.known(of(i)), None);
            versions.keep(of(i), "a", &i.to_string());
            assert_eq!(versions.known(of(0)), Some("0".into()));
        }
        assert_eq!(versions.known(of(1)), None);
        assert_eq!(versions.known(of(KNOWN_MOST + 9)), Some((KNOWN_MOST + 9).to_string()));
        assert!(versions.lock().versions.len() <= KNOWN_MOST);
    }

    #[test]
    fn parts_that_read_the_same_together_have_different_keys() {
        assert_ne!(key(&["ab", "c"]), key(&["a", "bc"]));
    }
}

//! What only this hub can put into an address, for the origin of the tiles, which has no session to ask who somebody is.

use std::time::Duration;

use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tilee_storage::Time;

use crate::Kit;
use crate::secrets::{Key, ServerSecret, random_bytes};

/// In seconds.
const HOUR: i64 = 3600;
const HOLDS: Duration = Duration::from_hours(12);
/// What is sealed is filled up to a multiple of so many bytes. All addresses of tiles need less than three, and so have one
/// length: a tile, which can read its own, cannot tell by it who looks.
const BLOCK: usize = 64;
const BLOCKS_LEAST: usize = 3;
/// More than any address has, also of a visitor who is on many lists.
const SEALED_MOST: usize = 4096;

/// The keys, drawn from the server's secret. Addresses that were made with it before an update hold on.
pub(crate) struct Keys {
    tickets: Key,
    seals: LessSafeKey,
    /// For [`Kit::seal_steadily`].
    nonces: Key,
}

#[derive(Serialize, Deserialize)]
struct Until<T> {
    #[serde(flatten)]
    fields: T,
    /// In seconds.
    e: i64,
}

impl Kit {
    /// Shows that this hub made an address for `what`, which can be read in it, for twelve hours at most and eleven at least:
    /// it is the same within an hour, so that a browser can keep what it got there.
    #[must_use]
    pub fn ticket(&self, what: &str) -> String {
        self.addresses.ticket(what, self.clock.now())
    }

    /// Whether a ticket is for this, and holds.
    #[must_use]
    pub fn admits(&self, ticket: &str, what: &str) -> bool {
        self.addresses.admits(ticket, what, self.clock.now())
    }

    /// Hides `fields` in an address, where nobody but this hub can read or change them, for twelve hours. It is another
    /// text each time, so that nobody who sees two can tell whether they say the same. What is sealed for one purpose
    /// cannot be opened for another.
    #[must_use]
    pub fn seal(&self, purpose: &str, fields: &impl Serialize) -> String {
        self.addresses.seal(purpose, fields, self.clock.now())
    }

    /// The same, but it stays one text for the same fields within an hour, and holds to the end of the hour that is twelve
    /// hours on, so that a browser can keep what it got there. Whoever sees two can tell whether they say the same.
    #[must_use]
    pub fn seal_steadily(&self, purpose: &str, fields: &impl Serialize) -> String {
        self.addresses.seal_steadily(purpose, fields, self.clock.now())
    }

    /// The same for what the hub keeps, such as the key to another service: it holds for good, and a copy of the database alone
    /// says nothing of it.
    #[must_use]
    pub fn seal_to_keep(&self, purpose: &str, fields: &impl Serialize) -> String {
        self.addresses.seal_with(random_bytes(), purpose, plain(fields, i64::MAX))
    }

    /// What was sealed for this purpose, while it holds.
    #[must_use]
    pub fn unseal<T: DeserializeOwned>(&self, purpose: &str, sealed: &str) -> Option<T> {
        self.addresses.unseal(purpose, sealed, self.clock.now())
    }
}

impl Keys {
    pub fn of(secret: &ServerSecret) -> Self {
        let key = secret.own().sign("sealed widget addresses v1");
        let seals = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &key).expect("a key of 32 bytes"));
        Self { tickets: secret.own(), seals, nonces: secret.key("sealed widget addresses, steady nonces v1") }
    }

    fn ticket(&self, what: &str, now: Time) -> String {
        let until = seconds(now + HOLDS) / HOUR * HOUR;
        format!("{until}.{}", self.tickets.sign_text(&format!("{what}\n{until}")))
    }

    fn admits(&self, ticket: &str, what: &str, now: Time) -> bool {
        let Some((until, signature)) = ticket.split_once('.') else { return false };
        self.tickets.signed(&format!("{what}\n{until}"), signature) && until.parse().is_ok_and(|until: i64| until > seconds(now))
    }

    fn seal(&self, purpose: &str, fields: &impl Serialize, now: Time) -> String {
        self.seal_with(random_bytes(), purpose, plain(fields, seconds(now + HOLDS)))
    }

    fn seal_steadily(&self, purpose: &str, fields: &impl Serialize, now: Time) -> String {
        let plain = plain(fields, (seconds(now + HOLDS) / HOUR + 1) * HOUR);
        // Two texts that differ never have one nonce, which is all that the cipher asks of it.
        let signature = self.nonces.sign(&format!("{purpose}\0{plain}"));
        self.seal_with(*signature.first_chunk().expect("a signature is longer than a nonce"), purpose, plain)
    }

    fn seal_with(&self, nonce: [u8; NONCE_LEN], purpose: &str, plain: String) -> String {
        let mut sealed = plain.into_bytes();
        self.seals.seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::from(purpose), &mut sealed).expect("so little can always be sealed");
        URL_SAFE_NO_PAD.encode([&nonce[..], &sealed].concat())
    }

    fn unseal<T: DeserializeOwned>(&self, purpose: &str, sealed: &str, now: Time) -> Option<T> {
        if sealed.len() > SEALED_MOST {
            return None;
        }
        let mut sealed = URL_SAFE_NO_PAD.decode(sealed).ok()?;
        let (nonce, sealed) = sealed.split_first_chunk_mut::<NONCE_LEN>()?;
        let plain = self.seals.open_in_place(Nonce::assume_unique_for_key(*nonce), Aad::from(purpose), sealed).ok()?;
        let Until { fields, e } = serde_json::from_slice(plain).ok()?;
        (e > seconds(now)).then_some(fields)
    }
}

/// What is sealed: the fields and until when they hold.
fn plain(fields: &impl Serialize, until: i64) -> String {
    let plain = serde_json::to_string(&Until { fields, e: until }).expect("fields of an address are texts");
    let length = plain.len().div_ceil(BLOCK).max(BLOCKS_LEAST) * BLOCK;
    format!("{plain:length$}")
}

fn seconds(at: Time) -> i64 {
    at.0.div_euclid(1000)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug, PartialEq, Serialize, Deserialize)]
    struct Shared {
        o: String,
        w: String,
    }

    fn keys() -> Keys {
        Keys::of(&ServerSecret::of(&[7; 32]))
    }

    fn at(time: &str) -> Time {
        time.parse().unwrap()
    }

    fn todo() -> Shared {
        Shared { o: "100000000000001".into(), w: "todo".into() }
    }

    /// How both are made never changes, so that those from before an update hold on.
    const TICKET: &str = "1798146000.L62SP2IBtA7LJk6qDgNvDs0_St3y1N85y3RRFjDVo4g";
    const SEALED: &str = "ZUoEEgD330oKB2Dg2ABDR3GuAQ2OmJnS5oDvD9YGdZkMM2vKAT-On5l-GatmaUrJQZdFneq6WnaYhodEP2gN4C1YPYjGEiYEIW-6ZfWvNCytqbfove0zQQ6RB4wH-c-kO6x4R6WqXhDTBnThdc5SIztZgpGBM-WAFK2e999ysxD690xhYgsN50ee124-LcWBfS2GzgHybgvLr-wlvBcV-9DAAib-lFaiZGcrHRrKMwovo7lzcWtcdK7tZ6IPK807ea7-gUUqmk2dcOZgBq7_uW5wHIrfRHKDn8aF1w";

    #[test]
    fn a_ticket_is_the_same_within_an_hour_and_holds_for_twelve() {
        let (keys, what) = (keys(), "asset\n100000000000001\nbackground\nv1");
        for time in ["2026-12-24T09:00:00.000Z", "2026-12-24T09:59:59.999Z"] {
            assert_eq!(keys.ticket(what, at(time)), TICKET);
        }
        assert_ne!(keys.ticket(what, at("2026-12-24T10:00:00.000Z")), TICKET);
        let admits = |ticket: &str, what, time| keys.admits(ticket, what, at(time));
        assert!(admits(TICKET, what, "2026-12-24T20:59:59.999Z"));
        assert!(!admits(TICKET, what, "2026-12-24T21:00:00.000Z"));
        assert!(!admits(TICKET, "asset\n100000000000002\nbackground\nv1", "2026-12-24T08:00:00.000Z"));
        for other in ["", ".", &TICKET.replace("1798146000", "1898146000"), &TICKET[..TICKET.len() - 1], &TICKET.replace('.', "")] {
            assert!(!admits(other, what, "2026-12-24T08:00:00.000Z"), "{other}");
        }
    }

    #[test]
    fn what_is_sealed_is_read_for_its_purpose_while_it_holds() {
        let keys = keys();
        let now = at("2026-12-24T08:00:00.000Z");
        let sealed = keys.seal("shared", &todo(), now);
        for sealed in [SEALED, &sealed] {
            assert_eq!(keys.unseal("shared", sealed, at("2026-12-24T19:59:59.999Z")), Some(todo()));
            assert_eq!(keys.unseal::<Shared>("shared", sealed, at("2026-12-24T20:00:00.000Z")), None);
            assert_eq!(keys.unseal::<Shared>("page", sealed, now), None);
        }
        for other in ["", "a", "%", &SEALED[1..], &SEALED[..SEALED.len() - 4], &SEALED.replace("ZUoE", "ZUoF"), &"A".repeat(5000)] {
            assert_eq!(keys.unseal::<Shared>("shared", other, now), None, "{other}");
        }
        assert_eq!(Keys::of(&ServerSecret::of(&[8; 32])).unseal::<Shared>("shared", &sealed, now), None);
    }

    #[test]
    fn what_is_sealed_steadily_is_the_same_for_an_hour_and_holds_for_twelve() {
        let keys = keys();
        let seal = |fields: &Shared, time| keys.seal_steadily("given", fields, at(time));
        let sealed = seal(&todo(), "2026-12-24T08:00:00.000Z");
        assert_eq!(seal(&todo(), "2026-12-24T08:59:59.999Z"), sealed);
        let other = Shared { w: "tada".into(), ..todo() };
        for different in [seal(&todo(), "2026-12-24T09:00:00.000Z"), seal(&other, "2026-12-24T08:00:00.000Z"), keys.seal_steadily("gave", &todo(), at("2026-12-24T08:00:00.000Z"))]
        {
            assert_eq!(different.len(), sealed.len());
            // Neither the nonce nor what follows it.
            assert!(different[..16] != sealed[..16] && different[16..] != sealed[16..]);
        }
        assert_eq!(keys.unseal("given", &sealed, at("2026-12-24T20:59:59.999Z")), Some(todo()));
        assert_eq!(keys.unseal::<Shared>("given", &sealed, at("2026-12-24T21:00:00.000Z")), None);
    }

    #[test]
    fn what_is_sealed_tells_nothing_of_what_it_is() {
        let (keys, now) = (keys(), at("2026-12-24T08:00:00.000Z"));
        let long = Shared { o: "1".repeat(40), w: "w".repeat(40) };
        assert_eq!(keys.seal("shared", &long, now).len(), keys.seal("shared", &todo(), now).len());
        assert_ne!(keys.seal("shared", &todo(), now), keys.seal("shared", &todo(), now));
    }
}

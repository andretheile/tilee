//! The accounts of this server, and what other servers know them by.

use aws_lc_rs::{hmac, rand};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rusqlite::Connection;
use serde::Deserialize;

use crate::words::Person;

/// Somebody of this server, as the hub has them now.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Account {
    /// Their account's number in the hub. No other server is told it.
    pub id: String,
    pub handle: String,
    pub name: String,
}

/// What makes the ids that other servers know the accounts here by. A key of its own, because the one
/// that this server signs with can be replaced, and a share belongs to an id for as long as it stands.
pub(crate) struct Ids(hmac::Key);

impl Ids {
    pub fn open(db: &Connection) -> rusqlite::Result<Self> {
        let mut key = [0; 32];
        rand::fill(&mut key).expect("the system gives random bytes");
        db.execute("INSERT INTO about (one, key) VALUES (1, ?1) ON CONFLICT DO NOTHING", [key])?;
        let key: [u8; 32] = db.query_row("SELECT key FROM about", [], |row| row.get(0))?;
        Ok(Self(hmac::Key::new(hmac::HMAC_SHA256, &key)))
    }

    /// Somebody of this server as other ones are told of them: under an id that is always the same, and
    /// that leads to their number only here.
    pub fn told(&self, account: Account) -> Person {
        let id = URL_SAFE_NO_PAD.encode(&hmac::sign(&self.0, account.id.as_bytes()).as_ref()[..16]);
        Person { id, handle: account.handle, name: account.name }
    }
}

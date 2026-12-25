//! A server's card: what it says of itself to anyone who asks.

use serde::{Deserialize, Serialize};

use crate::keys::{Before, PublicKey, ServerKey};
use crate::name::ServerName;
use crate::standing::{Build, build_or_none};

/// Where a server's card is.
pub const CARD: &str = "/.well-known/tilee-server";
/// The version of docs/between-servers.md that this program speaks.
pub const VERSION: u32 = 1;
/// The most a card may have.
pub const CARD_MOST: usize = 64 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Card {
    pub server: ServerName,
    pub speaks: Vec<u32>,
    pub key: PublicKey,
    #[serde(default)]
    pub before: Vec<Before>,
    #[serde(default, deserialize_with = "build_or_none")]
    pub build: Option<Build>,
}

impl Card {
    pub fn of(server: &ServerName, key: &ServerKey, build: Option<Build>) -> Self {
        Self { server: server.clone(), speaks: vec![VERSION], key: key.public, before: key.before.clone(), build }
    }
}

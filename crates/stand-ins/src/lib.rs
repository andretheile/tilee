//! What the tests of the Rust parts reach in place of the servers outside. Each stand-in listens on this
//! machine alone and lives as long as its value. Nothing here is part of a program: crates name this one
//! under `[dev-dependencies]` only, so that no test reaches a real server and nobody real is written to.

mod certificate;
mod embedding;
mod github;
mod provider;
mod push;
mod relay;
mod speech;
mod telegram;
mod web;

pub use certificate::Certificate;
pub use embedding::{Embedding, EmbeddingStandIn};
pub use github::{APP, GitHubStandIn, Proposed};
pub use provider::{ProviderStandIn, SigningKey};
pub use push::{Device, PushStandIn, good_until};
pub use relay::{Fault, RELAY_PASSWORD, RELAY_USER, Received, RelayStandIn};
pub use speech::{Hearing, SpeechStandIn};
pub use telegram::{BOT_NAME, Given, Said, TelegramStandIn, Topic, Trouble};
pub use web::{Asked, Reply, Web};

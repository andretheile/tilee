//! How Tilee reaches others. Nothing else in it opens a connection to another machine.
//!
//! [`Net::ask`] is for an address that somebody else chose or could have changed: a gallery, an app, a push
//! service, another server. It speaks HTTPS alone and connects only where every address of the host is
//! public. [`Net::ask_configured`] is for an address that the operator set, wherever that is. [`Net::open`] gives only
//! the connection, as the first does, to a program that speaks on it itself.
//!
//! What holds for the first two:
//!
//! - A host is looked up once, and the connection goes to an address that this lookup gave, while the name
//!   stays the one that the certificate must carry. So nobody can answer a second lookup otherwise.
//! - No redirect is followed: it is an answer like any other, and what it means is the caller's to say.
//! - A request has one time for everything, from the lookup to the last byte, and the bytes of an answer
//!   are counted as they arrive, whatever its `Content-Length` says.
//! - Nothing is sent but what the caller names. A connection serves one request.
//! - Whoever no longer wants the answer drops the future, which ends the connection.
//!
//! On it stand the outside services that Tilee speaks to: mail through a relay ([`Relay`]), the server's
//! Telegram bot ([`Bot`]), notifications on a person's devices ([`Pushes`]) and a repository at GitHub ([`Repository`]).

mod connect;
mod file;
mod github;
mod guard;
mod push;
mod request;
mod smtp;
mod telegram;

pub use bytes::Bytes;
pub use connect::{Lookup, Net, NotAnAuthority, NotOpened, Parts};
pub use file::{File, file_problem};
pub use github::{AppSettings, AppStanding, Change, Folder, Main, NoKey, Pull, Repository, RepositoryFailure};
pub use guard::{Reach, is_public};
pub use hyper::header;
pub use hyper::{HeaderMap, Method, StatusCode};
pub use push::{NotSubscribed, Notice, PushKeyError, Pushed, Pushes, Subscription};
pub use request::{Answer, Ask, Failure};
pub use smtp::{Against, Mail, MailFailure, NoPassword, Relay, RelayAnswer, RelaySettings, RelayTls, Sender};
pub use telegram::{Bot, BotFailure, BotSettings, Button, Came, FromPerson, Heard, Listening, NoToken, OurFile, Place, Press, TheirFile, Undone, Update, Words};
pub use url::Url;

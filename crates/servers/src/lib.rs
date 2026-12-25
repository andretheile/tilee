//! What a Tilee server is to other ones. docs/between-servers.md is the protocol and the reasons.
//!
//! [`Servers`] holds all of it: this server's key, the servers it knows, the tiles shared with people on
//! them, and what is still to be said to whom. It never touches the network itself. The hub carries: it
//! hands over what came in ([`Servers::receive`]), fetches what there is to send ([`Servers::due`]), and
//! says how it went ([`Servers::sent`]). What only the hub knows, a person or a tile, it is asked for.
//!
//! [`keys`] and [`signed`] are what it is built on, and enough to write a server that behaves otherwise.
//!
//! People of this server are named by their account's id everywhere here.

mod accounts;
mod card;
mod confirm;
mod given;
mod inbox;
pub mod keys;
mod name;
mod outbox;
mod pace;
mod peers;
mod received;
pub mod signed;
mod standing;
mod store;
mod words;

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::Serialize;

pub use accounts::Account;
pub use card::{CARD, CARD_MOST};
pub use confirm::{Proposal, Wish};
pub use given::Given;
pub use inbox::{About, DataText, Fact, Step};
pub use name::ServerName;
pub use outbox::{Due, Sending, Signed};
pub use peers::{Known, Trouble};
pub use received::{Copy, Received};
pub use standing::{Build, Changed, Standing};
pub use words::{Data, MESSAGE_MOST, Page, Person, Refusal, Title, Titles};

use accounts::Ids;
use inbox::Asked;
use keys::{KeyId, Random, ServerKey};
use outbox::{Flying, Lane};
use pace::Pace;
use signed::Headers;
use standing::Releases;

/// Milliseconds since 1970, as every clock of Tilee counts.
pub type Millis = i64;

const MINUTE: Millis = 60_000;
const HOUR: Millis = 60 * MINUTE;
const DAY: Millis = 24 * HOUR;

/// An offer that nobody answered ends after this.
const OFFER_STANDS: Millis = 14 * DAY;
/// How long both sides keep what was shared with whom after it ended.
const RECORD_KEPT: Millis = 365 * DAY;
/// How long a server is told of an end before this one gives up on it.
const END_TOLD: Millis = 30 * DAY;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("servers.sqlite: {0}")]
    Store(#[from] tilee_sqlite::Error),
    #[error("the server's key: {0}")]
    Key(#[from] std::io::Error),
    #[error(transparent)]
    Name(#[from] name::NotAName),
    #[error("not the list of official releases: {0}")]
    Releases(serde_json::Error),
    /// What a person asked for cannot be done, and why.
    #[error("{0:?}")]
    No(No),
}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        Self::Store(error.into())
    }
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

/// Why something a person asked for is not done.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum No {
    /// This server runs a changed Tilee, with which no other one exchanges anything.
    OwnBuild,
    /// Nothing is exchanged with that server.
    Server(Trouble),
    /// The tile is shared with this person already, or offered to them.
    Already,
    /// The tile is shared with as many people on other servers as it can be.
    Full,
    /// The code is not one that this person can confirm with now.
    Code,
    /// What would be shared is no longer what was shown.
    Different,
    /// There is no such share, or it is over.
    Gone,
}

/// An answer of a server: what this one says to another, or what another one said.
#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, Serialize)]
pub struct Answer {
    pub status: u16,
    pub headers: Headers,
    pub body: String,
}

/// What the hub should know, because something happened that nobody of this server did.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "news", rename_all = "snake_case")]
pub enum News {
    /// The other person took a tile, declined or left it, or it ended by itself.
    Given { share: Given },
    /// The other person's server has heard of the offer or of its end.
    Heard { share: Given },
    /// Somebody on another server offers a tile.
    Offered { share: Received },
    /// The owner's server has something newer of a tile. It is fetched when somebody looks.
    Outdated { share: Received },
    /// A tile is another one now for the person who looks at it, in these parts.
    Changed { share: Received, parts: Vec<Part> },
    /// A tile or an offer is over.
    Ended { share: Received },
    /// A server is known from now on, or stands differently by what it says of its build now.
    Met { server: ServerName, standing: Standing },
    /// A server shows a key that the one it had does not vouch for.
    Doubted { server: ServerName },
    /// A message was refused. The server that it is from stands here only if it is proven to be from there.
    Refused { server: Option<ServerName>, why: Refusal },
}

store::words! {
    /// What of a tile changed.
    Part {
        Page = "page",
        Data = "data",
        /// Its manifest, or whether it can be shown at all.
        Tile = "tile",
    }
}

store::words! {
    /// Where a share stands.
    State {
        Offered = "offered",
        Accepted = "accepted",
        Ended = "ended",
    }
}

store::words! {
    /// Why a share ended, as this side keeps it.
    Reason {
        /// By the owner.
        Stopped = "stopped",
        /// The other person did not want the offer.
        Declined = "declined",
        /// The other person gave the tile back.
        Left = "left",
        /// The owner no longer has or publishes the tile.
        Tile = "tile",
        /// The account it hung on is gone.
        Account = "account",
        /// Nobody answered the offer.
        Expired = "expired",
        /// An administrator shut the other server out.
        Blocked = "blocked",
        /// The same tile was taken anew.
        Replaced = "replaced",
        /// The other server does not take it.
        Refused = "refused",
    }
}

pub struct Options<'a> {
    /// The hub's data folder: `server-key` and `servers.sqlite` are in it.
    pub folder: &'a Path,
    pub name: &'a str,
    pub build: Option<Build>,
    pub clock: Box<dyn Fn() -> Millis + Send>,
}

pub struct Servers {
    name: ServerName,
    key_file: PathBuf,
    key: ServerKey,
    ids: Ids,
    build: Option<Build>,
    db: Connection,
    clock: Box<dyn Fn() -> Millis + Send>,
    releases: Releases,
    /// Messages from before are not taken: whether they were seen is not known any more. In whole seconds, as they are dated.
    started: Millis,
    pace: Pace,
    /// Messages that wait for what only the hub knows.
    asked: HashMap<Random, Asked>,
    proposals: HashMap<Random, confirm::Proposed>,
    /// How it goes with the servers that did not answer lately.
    lanes: HashMap<ServerName, Lane>,
    flying: HashMap<Random, Flying>,
    /// Tiles that somebody looks at and whose copy is no longer sure to be the newest.
    wanted: BTreeSet<(ServerName, Random)>,
}

impl Servers {
    pub fn open(options: Options<'_>) -> Result<Self> {
        let key_file = options.folder.join("server-key");
        let db = tilee_sqlite::open(&options.folder.join("servers.sqlite"), store::STEPS)?;
        let list: Option<String> = rusqlite::OptionalExtension::optional(db.query_row("SELECT list FROM releases", [], |row| row.get(0)))?;
        Ok(Self {
            name: ServerName::parse(options.name)?,
            key: ServerKey::load_or_make(&key_file)?,
            key_file,
            ids: Ids::open(&db)?,
            build: options.build,
            db,
            releases: list.and_then(|list| Releases::read(&list).ok()).unwrap_or_default(),
            started: (options.clock)() / 1000 * 1000,
            clock: options.clock,
            pace: Pace::default(),
            asked: HashMap::new(),
            proposals: HashMap::new(),
            lanes: HashMap::new(),
            flying: HashMap::new(),
            wanted: BTreeSet::new(),
        })
    }

    fn now(&self) -> Millis {
        (self.clock)()
    }

    /// This server's card, for anyone who asks.
    pub fn card(&self) -> Answer {
        let card = card::Card::of(&self.name, &self.key, self.build.clone());
        self.signed(signed::To::Card, 200, &card)
    }

    fn signed(&self, to: signed::To<'_>, status: u16, body: &impl Serialize) -> Answer {
        let body = serde_json::to_string(body).expect("what servers say is always JSON");
        let created = (self.now() / 1000).max(0).cast_unsigned();
        Answer { status, headers: signed::sign_answer(&self.key, &self.name, to, created, status, body.as_bytes()), body }
    }

    /// Takes over the list of official releases, as it was fetched.
    pub fn set_releases(&mut self, list: &str) -> Result<()> {
        self.releases = Releases::read(list).map_err(Error::Releases)?;
        self.db.execute("INSERT INTO releases (one, list) VALUES (1, ?1) ON CONFLICT DO UPDATE SET list = excluded.list", [list])?;
        Ok(())
    }

    /// What this server's key is called, for an operator to compare.
    pub fn key_id(&self) -> KeyId {
        self.key.public.id()
    }

    /// Whether this server runs a changed Tilee itself.
    fn changed(&self) -> bool {
        matches!(self.build, Some(Build::Changed(_)))
    }

    /// Replaces this server's key. The servers that know the old one take the new one over by its signature.
    pub fn renew_key(&mut self) -> Result<KeyId> {
        self.key = ServerKey::renew(&self.key_file, &self.name)?;
        Ok(self.key_id())
    }

    /// Ends what has run out and forgets what is no longer of use. For once an hour.
    pub fn sweep(&mut self) -> Result<Vec<News>> {
        let now = self.now();
        self.pace.forget(now);
        self.asked.retain(|_, asked| asked.at > now - MINUTE);
        self.proposals.retain(|_, proposed| proposed.until > now);
        let mut news = self.expire_given(now)?;
        news.extend(self.expire_received(now)?);
        self.forget_peers(now)?;
        Ok(news)
    }

    /// Ends everything an account has part in, and keeps no record of it once the other servers know.
    pub fn forget_account(&mut self, id: &str) -> Result<()> {
        let now = self.now();
        self.proposals.retain(|_, proposed| proposed.wish.owner.id != id);
        for (table, whose) in [("given", "owner"), ("received", "person")] {
            self.db.execute(
                &format!("UPDATE {table} SET state = 'ended', why = 'account', ended_at = ?2, owes = 'end', owed_at = ?2 WHERE {whose} = ?1 AND state <> 'ended'"),
                (id, now),
            )?;
            self.db.execute(&format!("UPDATE {table} SET forgotten = 1 WHERE {whose} = ?1"), [id])?;
            self.db.execute(&format!("DELETE FROM {table} WHERE forgotten = 1 AND owes IS NULL"), [])?;
        }
        Ok(())
    }
}

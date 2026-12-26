//! `servers.sqlite` in the hub's data folder: the servers this one knows, and what is shared with people on them.
//!
//! Only this crate opens the file. People of this server stand in it by their account's number, and
//! people of other servers by the id that their server gave them (accounts.rs).

/// The steps that make the file (tilee-sqlite).
pub const STEPS: &[&str] = &[r"
CREATE TABLE about (
  one INTEGER PRIMARY KEY CHECK (one = 1),
  -- What makes the ids that other servers know the accounts here by.
  key BLOB NOT NULL
) STRICT;

CREATE TABLE peers (
  server TEXT PRIMARY KEY,
  -- The key that is believed to be its own, from its first card on.
  key TEXT NOT NULL,
  -- What its card says of its build, as JSON; nothing when it says nothing.
  build TEXT,
  met_at INTEGER NOT NULL,
  card_at INTEGER NOT NULL,
  -- Another key that its card shows and the believed one does not vouch for.
  doubted TEXT
) STRICT, WITHOUT ROWID;

CREATE TABLE blocked (
  server TEXT PRIMARY KEY,
  at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

-- What people here share with people on other servers. `owes` is the message that the other server has yet to get.
CREATE TABLE given (
  share TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  owner_handle TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  widget TEXT NOT NULL,
  titles TEXT NOT NULL,
  server TEXT NOT NULL,
  handle TEXT NOT NULL,
  -- Whom the other server named when the tile was taken: their account's id there, and what they call themselves.
  person TEXT,
  name TEXT,
  state TEXT NOT NULL CHECK (state IN ('offered', 'accepted', 'ended')),
  why TEXT,
  offered_at INTEGER NOT NULL,
  answered_at INTEGER,
  ended_at INTEGER,
  owes TEXT CHECK (owes IN ('offer', 'changed', 'end')),
  owed_at INTEGER,
  -- It was told that something changed and has not read since.
  told INTEGER NOT NULL DEFAULT 0,
  -- The account is gone: the row goes as soon as the other server knows.
  forgotten INTEGER NOT NULL DEFAULT 0,
  CHECK ((state = 'ended') = (why IS NOT NULL)),
  CHECK (state <> 'accepted' OR person IS NOT NULL)
) STRICT, WITHOUT ROWID;
CREATE INDEX given_by_owner ON given (owner, widget);
CREATE INDEX given_by_server ON given (server);
CREATE INDEX given_owes ON given (owed_at) WHERE owes IS NOT NULL;

-- What people on other servers share with people here.
CREATE TABLE received (
  server TEXT NOT NULL,
  share TEXT NOT NULL,
  person TEXT NOT NULL,
  person_handle TEXT NOT NULL,
  person_name TEXT,
  owner TEXT NOT NULL,
  owner_handle TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  widget TEXT NOT NULL,
  titles TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('offered', 'accepted', 'ended')),
  why TEXT,
  offered_at INTEGER NOT NULL,
  answered_at INTEGER,
  ended_at INTEGER,
  owes TEXT CHECK (owes IN ('accept', 'end')),
  owed_at INTEGER,
  -- The owner's server said that there is something newer than the copy.
  stale INTEGER NOT NULL DEFAULT 1,
  -- When the owner's server last said what the tile is, and whether it said that it cannot be read now.
  read_at INTEGER,
  paused INTEGER NOT NULL DEFAULT 0,
  forgotten INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (server, share),
  CHECK ((state = 'ended') = (why IS NOT NULL))
) STRICT, WITHOUT ROWID;
CREATE INDEX received_by_person ON received (person, server);
CREATE INDEX received_owes ON received (owed_at) WHERE owes IS NOT NULL;

-- The tiles themselves, as their owners' servers last gave them. A share that ends takes its copy along.
CREATE TABLE copies (
  server TEXT NOT NULL,
  share TEXT NOT NULL,
  manifest TEXT NOT NULL,
  page_version TEXT NOT NULL,
  page TEXT NOT NULL,
  data_version TEXT,
  data_at TEXT,
  data TEXT,
  PRIMARY KEY (server, share),
  FOREIGN KEY (server, share) REFERENCES received (server, share) ON DELETE CASCADE
) STRICT;
CREATE TRIGGER copy_ends AFTER UPDATE OF state ON received WHEN NEW.state = 'ended' BEGIN
  DELETE FROM copies WHERE server = NEW.server AND share = NEW.share;
END;

-- The list of official releases as it was last fetched.
CREATE TABLE releases (
  one INTEGER PRIMARY KEY CHECK (one = 1),
  list TEXT NOT NULL
) STRICT;
"];

/// A few words that are the same text in the file, in what the hub is told and in the code.
macro_rules! words {
    ($(#[$doc:meta])* $name:ident { $($(#[$about:meta])* $word:ident = $text:literal,)+ }) => {
        $(#[$doc])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, schemars::JsonSchema)]
        pub enum $name { $($(#[$about])* #[serde(rename = $text)] $word,)+ }

        impl rusqlite::types::ToSql for $name {
            fn to_sql(&self, to: rusqlite::types::Assign<'_>) -> rusqlite::Result<()> {
                rusqlite::types::ToSql::to_sql(match self { $(Self::$word => $text,)+ }, to)
            }
        }

        impl rusqlite::types::FromSql for $name {
            fn column_result(value: rusqlite::types::ValueRef<'_>) -> rusqlite::types::FromSqlResult<Self> {
                match value.as_str()? { $($text => Ok(Self::$word),)+ _ => Err(rusqlite::types::FromSqlError::InvalidType) }
            }
        }
    };
}
pub(crate) use words;

//! Who shares what with whom: the lists of people that a person keeps, and of each of their tiles whom it is
//! shared with, its audience.
//!
//! A tile is shared by name in two ways: with a list, whose members see it, and with one person, who needs no
//! list. A share with a person is a row of its own and not a list of one: what reads lists knows nothing of it.
//! What a list is called is its owner's alone: [`Way::List`] says that somebody sees a tile through a list, never
//! which.
//!
//! Whoever asks says whose tile or list it is about, as they found that out from a session or a token. An id of a list only
//! narrows what is looked for among that account's, so that somebody else's list is exactly like one that is not there.
//! Whether a visitor may see a tile is decided in [`access`] alone; the tile must also be on its owner's published board,
//! which the asker looks up.

mod access;
mod audience;
mod lists;
mod log;
mod titles;
mod writer;

use rusqlite::ToSql;
use rusqlite::types::{Assign, FromSql, FromSqlResult, ValueRef};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

pub use access::{Admission, SharedTile, Viewers, Visitor, Way};
pub use audience::{Audience, Link, ListShare, PersonShare, Shared};
pub use lists::{Changed, Deleted, Left, List, Lists, MemberOf, OwnedList};
pub use log::Line;
pub use titles::Ended;
pub use writer::{Told, Writer};

/// What somebody may do with the data of a tile that is shared with them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "ShareAccess")]
pub enum Access {
    View,
    Edit,
}

impl FromSql for Access {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        Ok(if value.as_str()? == "edit" { Self::Edit } else { Self::View })
    }
}

impl ToSql for Access {
    fn to_sql(&self, to: Assign<'_>) -> rusqlite::Result<()> {
        match self {
            Self::View => "view",
            Self::Edit => "edit",
        }
        .to_sql(to)
    }
}

/// Whom something is shared with, the id of a list or of a person, and what they may do.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Share {
    pub id: String,
    pub access: Access,
}

/// How many lists a person may have.
pub const LISTS: i64 = 20;
/// How many people may be on a list.
pub const MEMBERS: i64 = 50;
/// How many people a tile may be shared with one by one.
pub const PERSONS: usize = 50;

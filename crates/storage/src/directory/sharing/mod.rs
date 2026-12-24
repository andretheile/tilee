//! Who shares what with whom: the lists of people that a person keeps, and of each of their tiles whom it is
//! shared with, its audience.
//!
//! A tile is shared by name in two ways: with a list, whose members see it, and with one person, who needs no
//! list. A share with a person is a row of its own and not a list of one: what reads lists knows nothing of it.
//! What a list is called is its owner's alone: [`Way::List`] says that somebody sees a tile through a list, never
//! which.
//!
//! Every question names the account that asks or whose tile it is about, as the asker found it out from a session
//! or a token. An id of a list only narrows what is looked for among that account's, so that somebody else's list
//! is exactly like one that is not there. Whether a visitor may see a tile is decided in [`access`] alone; the
//! tile must also be on its owner's published board, which the asker looks up.

mod access;
mod audience;
mod lists;
mod log;
mod titles;
mod writer;

use rusqlite::ToSql;
use rusqlite::types::{Assign, FromSql, FromSqlResult, ValueRef};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;

use super::Everyone;
use crate::error::Result;
pub use access::{Admission, SharedTile, Viewers, Visitor, Way};
pub use audience::{Audience, Link, ListShare, PersonShare, Shared};
pub use lists::{Changed, Deleted, Left, List, Lists, MemberOf, OwnedList};
pub use log::Line;
pub use titles::Ended;
pub use writer::{Told, Writer};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub(super) enum Question {
    /// The lists an account has, and those it is on.
    Lists {
        account: String,
    },
    List {
        owner: String,
        list: String,
    },
    /// The ids of who is on a list of the owner's.
    Members {
        owner: String,
        list: String,
    },
    /// The tiles that are shared with a list of the owner's.
    ListTiles {
        owner: String,
        list: String,
    },
    /// A new list, with an id that no other has.
    CreateList {
        owner: String,
        id: String,
        name: String,
    },
    RenameList {
        owner: String,
        list: String,
        name: String,
    },
    /// Deletes a list, which ends what is shared with it.
    DeleteList {
        owner: String,
        list: String,
    },
    AddMember {
        owner: String,
        list: String,
        person: String,
    },
    /// Takes somebody off a list: anybody, when the list's owner asks, and otherwise only who asks.
    RemoveMember {
        asker: String,
        list: String,
        person: String,
    },
    /// Whether the owner shares something with this person by name, or has them on a list: naming them again
    /// tells the owner nothing.
    Knows {
        owner: String,
        person: String,
    },
    /// Everybody whom the owner knows in that way.
    Known {
        owner: String,
    },

    /// Whom a tile is shared with.
    Audience {
        owner: String,
        tile: String,
    },
    /// That of each of the owner's tiles that is shared.
    Audiences {
        owner: String,
    },
    /// Whom a tile is shared with besides single persons, in the place of what it was; the place on the owner's
    /// page stays where `page` is null.
    SetAudience {
        owner: String,
        tile: String,
        lists: Vec<Share>,
        everyone: Option<Access>,
        page: Option<bool>,
    },
    /// Shares each of these tiles with these as well, all at one moment, or none of them.
    ShareMany {
        owner: String,
        tiles: Vec<String>,
        lists: Vec<Share>,
        persons: Vec<Share>,
        everyone: Option<Access>,
    },
    SharePerson {
        owner: String,
        tile: String,
        person: String,
        access: Access,
    },
    StopPerson {
        owner: String,
        tile: String,
        person: String,
    },
    /// This person no longer wants what the owner shares with them alone.
    Leave {
        person: String,
        owner: String,
    },
    /// The tiles the owner shares with this person alone.
    PersonTiles {
        owner: String,
        person: String,
    },
    /// Who shares a tile with this person alone.
    PersonOwners {
        person: String,
    },
    /// Ends all sharing of a tile. The log says why: `reason` is the code of a sentence of the hub's.
    EndAudience {
        owner: String,
        tile: String,
        reason: String,
    },
    /// Takes the owner's tiles off their page except these.
    KeepOnPage {
        owner: String,
        tiles: Vec<String>,
        reason: String,
    },
    /// A public link for a tile, in the place of the one it had; kept with its token, for the owner to copy again.
    CreateLink {
        owner: String,
        tile: String,
        token: String,
        hash: String,
    },
    RevokeLink {
        owner: String,
        tile: String,
    },
    /// The link whose token has this SHA-256.
    Link {
        hash: String,
    },

    /// Whether and how a visitor may see a tile.
    Admission {
        visitor: Visitor,
        owner: String,
        tile: String,
    },
    /// The same of many accounts at once; without those who may not.
    Admitted {
        accounts: Vec<String>,
        owner: String,
        tile: String,
    },
    /// Who may be told of a change of a tile: whom it is shared with by name, and whether that is everyone.
    Viewers {
        owner: String,
        tile: String,
    },
    /// Whom a tile is shared with by name, one by one or on a list, without its owner.
    People {
        owner: String,
        tile: String,
    },
    /// The owner's tiles that somebody else may change.
    EditedByOthers {
        owner: String,
    },
    /// Every tile that is shared with an account in another way than on a page.
    SharedWith {
        account: String,
    },

    /// The newest lines about the owner's sharing, the last one first.
    Log {
        owner: String,
    },
    /// Adds one about something that is kept elsewhere.
    Note {
        owner: String,
        tile: String,
        change: String,
    },

    /// Keeps what a tile on somebody's board is called, for when its sharing ends.
    NoteTitle {
        viewer: String,
        owner: String,
        tile: String,
        title: Box<RawValue>,
    },
    Title {
        viewer: String,
        owner: String,
        tile: String,
    },
    /// Forgets the titles of tiles that are not among these of a board, each as `@anna/todo`.
    KeepTitles {
        viewer: String,
        tiles: Vec<String>,
    },
    ForgetTitles {
        viewer: String,
        owner: String,
    },
}

/// What somebody may do with the data of a tile that is shared with them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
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

impl Everyone<'_> {
    pub(super) fn answer_sharing(&self, question: Question) -> Result<String> {
        use Question::*;
        let json = match question {
            Lists { account } => serde_json::to_string(&self.lists(&account)?),
            List { owner, list } => serde_json::to_string(&self.list(&owner, &list)?),
            Members { owner, list } => serde_json::to_string(&self.members(&owner, &list)?),
            ListTiles { owner, list } => serde_json::to_string(&self.list_tiles(&owner, &list)?),
            CreateList { owner, id, name } => serde_json::to_string(&self.create_list(&owner, &id, &name)?),
            RenameList { owner, list, name } => serde_json::to_string(&self.rename_list(&owner, &list, &name)?),
            DeleteList { owner, list } => self.with_logged(self.delete_list(&owner, &list)?),
            AddMember { owner, list, person } => serde_json::to_string(&self.add_member(&owner, &list, &person)?),
            RemoveMember { asker, list, person } => serde_json::to_string(&self.remove_member(&asker, &list, &person)?),
            Knows { owner, person } => serde_json::to_string(&self.knows(&owner, &person)?),
            Known { owner } => serde_json::to_string(&self.known(&owner)?),
            Audience { owner, tile } => serde_json::to_string(&self.audience(&owner, &tile)?),
            Audiences { owner } => serde_json::to_string(&self.audiences(&owner)?),
            SetAudience { owner, tile, lists, everyone, page } => self.with_logged(self.set_audience(&owner, &tile, &lists, everyone, page)?),
            ShareMany { owner, tiles, lists, persons, everyone } => self.with_logged(self.share_many(&owner, &tiles, &lists, &persons, everyone)?),
            SharePerson { owner, tile, person, access } => self.with_logged(self.share_person(&owner, &tile, &person, access)?),
            StopPerson { owner, tile, person } => self.with_logged(self.stop_person(&owner, &tile, &person)?),
            Leave { person, owner } => self.with_logged(self.leave(&person, &owner)?),
            PersonTiles { owner, person } => serde_json::to_string(&self.person_tiles(&owner, &person)?),
            PersonOwners { person } => serde_json::to_string(&self.person_owners(&person)?),
            EndAudience { owner, tile, reason } => self.with_logged(self.end_audience(&owner, &tile, &reason)?),
            KeepOnPage { owner, tiles, reason } => self.with_logged(self.keep_on_page(&owner, &tiles, &reason)?),
            CreateLink { owner, tile, token, hash } => self.with_logged(self.create_link(&owner, &tile, &token, &hash)?),
            RevokeLink { owner, tile } => self.with_logged(self.revoke_link(&owner, &tile)?),
            Link { hash } => serde_json::to_string(&self.link(&hash)?),
            Admission { visitor, owner, tile } => serde_json::to_string(&self.admission(&visitor, &owner, &tile)?),
            Admitted { accounts, owner, tile } => serde_json::to_string(&self.admitted(&accounts, &owner, &tile)?),
            Viewers { owner, tile } => serde_json::to_string(&self.viewers(&owner, &tile)?),
            People { owner, tile } => serde_json::to_string(&self.people(&owner, &tile)?),
            EditedByOthers { owner } => serde_json::to_string(&self.edited_by_others(&owner)?),
            SharedWith { account } => serde_json::to_string(&self.shared_with(&account)?),
            Log { owner } => serde_json::to_string(&self.log(&owner)?),
            Note { owner, tile, change } => self.with_logged(self.log_share(&owner, &tile, &change)?),
            NoteTitle { viewer, owner, tile, title } => serde_json::to_string(&self.note_title(&viewer, &owner, &tile, title.get())?),
            Title { viewer, owner, tile } => serde_json::to_string(&self.title(&viewer, &owner, &tile)?),
            KeepTitles { viewer, tiles } => serde_json::to_string(&self.keep_titles(&viewer, &tiles)?),
            ForgetTitles { viewer, owner } => serde_json::to_string(&self.forget_titles(&viewer, &owner)?),
        };
        Ok(json?)
    }
}

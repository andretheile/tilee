//! Where Tilee's hub keeps what it stores: one SQLite file per account (`users/<account>/data.sqlite`), each on one of the
//! store's own threads ([`Store`]); and one for the accounts themselves and what is between them, such as who is signed in
//! ([`Directory`]).

mod account;
mod chat;
mod directory;
mod error;
mod file;
mod json;
mod pending;
mod records;
mod shards;
mod store;
/// What tiles hold: their contents now and before, and what is proposed for them ([`Account`], [`Own`]).
pub mod tiles;
mod time;
mod worker;

pub use account::{Account, Own};
pub use chat::{ArchivedChat, ArchivedSession, Placed, Posted, Session, Taken, Underway};
pub use directory::{
    Access, Acts, Address, Admission, Back, Choices, Count, Directory, Everyone, Identity, Kind, Known, LOCAL, Listed, ListedWorkspace, Moved, Moving, Named, NewAddress, Outcome,
    PasswordSet, Places, Profile, Refusal, Removal, RetiredKey, SESSION, Settings, SignedIn, SignedOut, State, Tables, Terms, TokenOf, Visitor, Way, WithoutPassword,
    WorkspaceMode, WorkspaceRequest, WorkspaceToken, deleting, is_account, joining, managers, open as open_directory, overview, pages, sharing,
};
pub use error::{Error, Result};
pub use file::Scrubbed;
pub use json::Json;
pub use pending::Pending;
pub use records::Record;
pub use store::{AccountRuns, Budgets, DueRecord, Forgotten, LargeFile, Options, Person, Store, Swept};
pub use tilee_clock::{Clock, Time};
pub use time::Text;
pub use worker::Watch;

//! Where Tilee's hub keeps what it stores: one SQLite file per account (`users/<account>/data.sqlite`), behind
//! questions that are answered on threads of the store's own ([`Store`]); and one for the accounts themselves and what
//! is between them, such as who is signed in ([`Directory`]).

mod chat;
mod directory;
mod error;
mod file;
mod json;
mod question;
mod records;
mod shards;
mod store;
mod tiles;
mod time;
mod worker;

pub use directory::{
    Access, Acts, Admission, Count, Directory, Everyone, Kind, Profile, RetiredKey, Settings, SignedIn, State, Tables, TokenOf, Visitor, Way, WorkspaceMode, open as open_directory,
};
pub use error::{Error, Result};
pub use question::Answer;
pub use store::{AccountRuns, Asked, Budgets, DueRecord, Forgotten, LargeFile, Options, Person, Store, Swept};
pub use time::Time;

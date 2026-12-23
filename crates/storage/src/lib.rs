//! Where Tilee's hub keeps what it stores. [`Tiles`] has what the tiles hold: a file per account, behind
//! questions that are answered on threads of its own.

mod error;
mod tiles;
mod time;

pub use error::{Error, Result};
pub use tiles::{Answer, Asked, Budgets, Forgotten, LargeFile, Options, Person, Swept, Tiles};
pub use time::Time;

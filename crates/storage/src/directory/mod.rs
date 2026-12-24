//! What is between the accounts: who there is, who is signed in, and who shares what with whom. It is one file,
//! `hub.sqlite`, as much of it changes for several accounts at once.

mod tables;

pub use tables::Tables;

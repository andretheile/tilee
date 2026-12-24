//! What Tilee decides by rule alone, for every program of it: no file, no clock, no network. Whoever needs
//! the time or an account's files hands in what the rule has to know.
//!
//! Some of these rules the page decides as well, in TypeScript. Such a rule has its cases in
//! `docs/test-vectors/`, and both are held to them.

pub mod addresses;
mod checked;
pub mod clock;
pub mod hash;
pub mod jobs;
pub mod json;
mod language;
pub mod mails;
pub mod markdown;
pub mod run_paths;
pub mod said;
pub mod secrets;
pub mod text;

pub use checked::Not;
pub use language::Language;

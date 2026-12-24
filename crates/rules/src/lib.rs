//! What Tilee decides by rule alone, for every program of it: no file, no clock, no network. Whoever needs
//! the time or an account's files hands in what the rule has to know.
//!
//! Some of these rules the page decides as well, in TypeScript. Such a rule has its cases in
//! `docs/test-vectors/`, and both are held to them.

pub mod data_changes;
pub mod item_change;
pub mod json;
pub mod private_text;
pub mod text;
pub mod tile_names;

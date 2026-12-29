//! What Tilee decides by rule alone, for every program of it: no file, no clock, no network. Whoever needs
//! the time or an account's files hands in what the rule has to know.
//!
//! Some of these rules the page decides as well, in TypeScript. Such a rule has its cases in
//! `docs/test-vectors/`, and both are held to them.

pub mod abilities;
pub mod addresses;
pub mod agents;
pub mod board;
mod checked;
pub mod clock;
pub mod computer;
pub mod data_changes;
pub mod db_answer;
pub mod email;
mod fields;
pub mod fits;
pub mod hash;
pub mod intake;
pub mod internet;
pub mod item_change;
pub mod jobs;
pub mod json;
mod language;
pub mod mails;
pub mod manifest;
pub mod markdown;
pub mod names;
pub mod notes;
pub mod own_script;
pub mod own_words;
pub mod passed_files;
pub mod playbook;
pub mod private_text;
pub mod problems;
pub mod projects;
pub mod provisioning;
pub mod run_paths;
pub mod said;
pub mod sealed;
pub mod secrets;
pub mod settings_pages;
mod sign_in;
pub mod site;
pub mod snapshot;
pub mod taken;
pub mod telegram;
pub mod text;
pub mod theme;
pub mod tile_files;
pub mod triggers;

pub use checked::Not;
pub use language::Language;

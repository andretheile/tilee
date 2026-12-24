//! How large a file may be that passes between a person and their workspace. Whoever sends one keeps to these
//! limits before it goes, and whoever takes it checks them again; what it may be called is in [`crate::names`].

/// A file that a person attaches to a message.
pub const ATTACHED_MAX_BYTES: u64 = 25 * 1024 * 1024;
pub const ATTACHED_PER_MESSAGE: usize = 5;
/// The preview of an attached picture, which the page makes, as a `data:` address.
pub const PREVIEW_MAX_CHARS: usize = 64 * 1024;
/// A file that a run or a script gives to the person.
pub const GIVEN_MAX_BYTES: u64 = 20 * 1024 * 1024;
/// A file of a tile that is published from outside.
pub const PUBLISHED_MAX_BYTES: usize = 1024 * 1024;

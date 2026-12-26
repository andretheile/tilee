//! The galleries that the hub follows: what each has, how the hub gets that, and what of it anybody is shown.
//!
//! A gallery is a folder of plain files that somebody serves ([`tilee_check::gallery`]). All of it is a stranger's: it is
//! kept as data and shown as text, and whoever takes an idea has it judged once more.

mod kept;
mod looks;
mod round;
mod settings;
#[cfg(test)]
mod tests;

pub use kept::{Kept, Kind, LeftOut, NotTaken, Shown, Stands, StoredIdea};
pub use looks::StoredLook;
pub use round::{IdeasChanged, LooksChanged, begin, judge_again};
pub use settings::Followed;

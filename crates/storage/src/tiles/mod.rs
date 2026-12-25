//! What the tiles hold: their contents and what those were before, the contents proposed for them, the last
//! answers of their queries, the texts of the account's Today, and copies of the notes it shows to others.

mod answers;
mod contents;
mod earlier;
mod proposed;
mod shown;
mod today;
mod whole;

pub use answers::{Asker, KeptAnswer, NewAnswer, Query};
pub use contents::{Contents, Kind, NewContents, Writer, Written};
pub use earlier::{Change, ChangeSince, ChangesSince, Earlier, History, PresentWriter, RunChange, RunChanges, Undo};
pub use proposed::{NewProposal, Proposal, ProposalAnswer, Proposed, Taken};
pub use shown::NoteCopy;
pub use today::{ArchivedEntries, Today, TodayText};
pub use whole::Archived;

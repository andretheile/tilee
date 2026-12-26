//! What signing in and having an account keeps in `hub.sqlite`: invitations and how accounts are made, what a person signs
//! in with, who manages a page account, and the steps of an account's deletion. Who an account is, whether it is served and
//! whom a session signs in is asked by every area, so [`Everyone`] says that.

pub(crate) mod deleting;
mod handles;
pub(crate) mod joining;
pub(crate) mod managers;
pub(crate) mod overview;
#[cfg(test)]
mod tests;
pub(crate) mod ways_in;

use tilee_storage::{Everyone, Profile, Result, Time};

pub(crate) use handles::handle_problem;

/// Why something that was asked for is not done, and nothing was changed.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Refusal {
    // The handle that an account is to have.
    /// It is none.
    Invalid,
    /// It belongs to the server, or passes for it.
    Reserved,
    Taken,

    // An account that is to be made.
    /// Another account has the id. The asker draws a new one.
    IdTaken,
    AddressTaken,
    IdentityTaken,
    /// The invitation is not there, or was used, withdrawn or has run out.
    InvalidInvite,
    /// The invitation is for another handle.
    HandleMismatch,
    /// The server has no place left for a workspace.
    NoPlacesLeft,
    /// The server has as many accounts as it takes.
    AccountsFull,
    /// The person manages as many page accounts as a person may.
    TooMany,
    /// They made as many in a day as a person may; the next one from this moment.
    TooManyToday {
        retry_at: Time,
    },

    // Something that is there.
    NotFound,
    /// It is a page account's.
    NotAPerson,
    /// An invitation that was used, withdrawn or has run out.
    Ended,
    /// Only the page account's owner may do that.
    NotOwner,
    /// Nobody else manages the page account.
    Last,
    /// The account is being deleted already.
    Deleting,
    /// Nobody else manages these page accounts of the person's, and the asker named other ones.
    LastManager {
        page_accounts: Vec<String>,
    },
    /// The person has another identity of the provider.
    ProviderTaken,
}

/// What came of something that may be refused.
pub(crate) type Outcome<T> = std::result::Result<T, Refusal>;

/// Deletes what is kept only for a time, once that is over: sessions, invitations, links for a new password, and the
/// handles of deleted accounts.
pub(crate) fn forget_ended(everyone: &Everyone<'_>) -> Result<()> {
    everyone.forget_sessions()?;
    joining::forget_invitations(everyone)?;
    ways_in::forget_resets(everyone)?;
    everyone.forget_retired()
}

fn find_person(everyone: &Everyone<'_>, id: &str) -> Result<Option<Profile>> {
    Ok(everyone.account(id)?.filter(Profile::is_person))
}

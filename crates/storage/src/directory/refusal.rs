use serde::Serialize;

use crate::time::Time;

/// Why something that was asked for is not done, and nothing was changed. In JSON it is the code that the hub's API
/// has for it: `{"reason":"no_places_left"}`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "reason", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum Refusal {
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
    /// The account has a workspace.
    NotHub,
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

/// What came of something that may be refused. In JSON `{"Ok":…}` or `{"Err":{"reason":…}}`.
pub type Outcome<T> = std::result::Result<T, Refusal>;

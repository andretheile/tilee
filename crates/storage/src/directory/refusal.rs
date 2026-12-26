/// Why something that was asked for is not done, and nothing was changed.
#[derive(Clone, Debug, PartialEq)]
pub enum Refusal {
    NotFound,
    /// It is a page account's.
    NotAPerson,
    /// The account has a workspace.
    NotHub,
    /// The server has no place left for a workspace.
    NoPlacesLeft,
}

/// What came of something that may be refused.
pub type Outcome<T> = std::result::Result<T, Refusal>;

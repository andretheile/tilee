use tilee_storage::{Everyone, Result};

/// What this crate has the server write to people. It is queued in the very step that makes the change it tells of, and
/// so it is sent exactly when that change is kept.
pub trait Mail: Send + Sync {
    /// Tells a person that something about how they get in is new, if the server has an address of theirs.
    fn notify(&self, everyone: &Everyone<'_>, person: &str, notice: Notice) -> Result<()>;

    /// Tells whoever runs the server.
    fn report(&self, everyone: &Everyone<'_>, report: Report) -> Result<()>;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Notice {
    PasskeyAdded,
    PasskeyRemoved,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Report {
    /// The server has another address than before, and so many passkeys, of so many accounts, were made for others than
    /// this one. They sign nobody in any more.
    PasskeysOfOtherAddress { old: String, new: String, passkeys: u32, accounts: u32 },
}

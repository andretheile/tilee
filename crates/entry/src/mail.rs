use tilee_kit::{Answer, Everyone};
use tilee_rules::mails::{Mail, Report};

/// What writes to people by mail. A mail is queued in the very step that makes the change it tells of, and so it is sent
/// exactly when that change is kept.
pub trait Post: Send + Sync {
    /// Writes to a person, if the server has an address of theirs.
    fn tell(&self, everyone: &Everyone<'_>, person: &str, mail: &Mail<'_>) -> Answer<()>;

    /// Writes to whoever runs the server.
    fn report(&self, everyone: &Everyone<'_>, report: &Report<'_>) -> Answer<()>;
}

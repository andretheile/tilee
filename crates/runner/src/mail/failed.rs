//! Why the mailbox gave no answer, for the agent that asked and for the person who tries it.
//!
//! What the server itself said is a stranger's text, and nobody hears it.

use tilee_rules::said::Sentence;
use tilee_workspace::mail::Fail;

use crate::said::say;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Failed {
    /// The server's name has no address.
    Lookup,
    /// It has one that is not public.
    NotPublic,
    /// What speaks with the server could not be started.
    Helper,
    There(Fail),
}

impl Failed {
    /// Its name for programs and for the log, and what an agent is told.
    pub const fn for_agents(self) -> (&'static str, &'static str) {
        match self {
            Self::Lookup => ("lookup", "The mail server's name could not be looked up."),
            Self::NotPublic => ("not_public", "The mail server's name leads to an address that is not public (this machine, a private or reserved network), so it is not reached."),
            Self::Helper => ("helper", "The mail helper could not be started."),
            Self::There(fail) => match fail {
                Fail::Input => ("input", "The runner could not put this question to the mail helper."),
                Fail::Connect => ("connect", "The mail server could not be reached."),
                Fail::Timeout => ("timeout", "The mail server did not answer in time."),
                Fail::Certificate => ("certificate", "The mail server's certificate is not valid for its name, so nothing was sent to it."),
                Fail::Tls => ("tls", "The mail server did not speak TLS as expected."),
                Fail::Auth => (
                    "mail_refused",
                    "The mail server refused the user name or password. Nothing is tried again until the person enters them anew (Settings, Mailbox). Tell the person.",
                ),
                Fail::Unavailable => ("unavailable", "The mail server is not available right now."),
                Fail::Protocol => ("protocol", "The mail server answered in a way this workspace does not read."),
                Fail::TooLarge => ("too_large", "The mail server sent more than this workspace reads at once."),
                Fail::NoFolder => ("no_folder", "There is no folder of that name; bin/board mail folders lists them."),
                Fail::NoMessage => ("no_message", "There is no mail with this id in that folder."),
                Fail::Changed => ("changed", "The folder changed since that list, and its ids are new: list it again."),
                Fail::NoAttachment => ("no_attachment", "This mail has no attachment of that number; bin/board mail read numbers them."),
                Fail::Damaged => ("damaged", "The attachment did not arrive whole: its encoding is broken. Nothing was saved. The person can ask the sender for it again."),
                Fail::FileTooLarge => {
                    ("file_too_large", "The attachment is larger than the 10 MB taken from a mail. Nothing was saved. The person can attach it in the chat (up to 25 MB).")
                }
                Fail::MailTooLarge => (
                    "mail_too_large",
                    "The mail is so large that this attachment is not whole in the part that is read. Nothing was saved. The person can attach the file in the chat (up to 25 MB).",
                ),
            },
        }
    }

    /// What the person is told who tries the mailbox.
    pub fn for_person(self) -> Sentence {
        match self {
            Self::Lookup => say!("mail.failed.lookup"),
            Self::NotPublic => say!("mail.failed.not_public"),
            Self::There(Fail::Auth) => say!("mail.failed.auth"),
            Self::There(Fail::Certificate) => say!("mail.failed.certificate"),
            Self::There(Fail::Timeout) => say!("mail.failed.timeout"),
            Self::There(Fail::Unavailable) => say!("mail.failed.unavailable"),
            Self::There(Fail::Connect | Fail::Tls) => say!("mail.failed.connect"),
            Self::Helper | Self::There(_) => say!("mail.failed.protocol"),
        }
    }
}

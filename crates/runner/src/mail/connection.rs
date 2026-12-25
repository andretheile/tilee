//! What the person connected: the server of their mailbox, and how they sign in there.

use serde::{Deserialize, Serialize};
use tilee_clock::Time;
use tilee_rules::addresses::MailServer;
use tilee_rules::said::Sentence;

use crate::own_file::VersionOne;
use crate::said::say;

const USER_MAX: usize = 320;
const PASSWORD_MAX_BYTES: usize = 1024;

/// It has no `Debug`, as the password is in it.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub server: MailServer,
    pub user: String,
    pub password: String,
    pub set_at: Time,
    /// Since when the server takes the name and the password no more. A provider locks an account that keeps trying.
    #[serde(default)]
    pub refused_at: Option<Time>,
}

/// The file that it is kept in, apart from the secrets, which tiles can name.
#[derive(Serialize, Deserialize)]
pub struct Kept {
    pub version: VersionOne,
    pub connection: Connection,
}

impl Connection {
    /// What the person entered, as the page sealed it.
    pub fn entered(server: MailServer, sign_in: &str, now: Time) -> Result<Self, Sentence> {
        #[derive(Deserialize)]
        struct SignIn {
            #[serde(default)]
            user: String,
            #[serde(default)]
            password: String,
        }
        let SignIn { user, password } = serde_json::from_str(sign_in).map_err(|_| say!("mail.not_a_connection"))?;
        let is_line = |text: &str| !text.contains(|c: char| c.is_ascii_control());
        let user = user.trim().to_owned();
        if user.is_empty() || user.chars().count() > USER_MAX || !is_line(&user) {
            return Err(say!("mail.user_name"));
        }
        if password.is_empty() || password.len() > PASSWORD_MAX_BYTES || !is_line(&password) {
            return Err(say!("mail.password"));
        }
        Ok(Self { server, user, password, set_at: now, refused_at: None })
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn what_is_no_sign_in_is_not_kept() {
        let entered = |user: &str, password: &str| {
            let sign_in = json!({ "user": user, "password": password }).to_string();
            Connection::entered("imap.example.org".to_owned().try_into().unwrap(), &sign_in, Time(0)).map(|connection| connection.user).map_err(|why| why.said.unwrap().code)
        };
        assert_eq!(entered(" bob@example.org ", "p w"), Ok("bob@example.org".to_owned()));
        for user in ["", "  ", "bob\r\nT2 DELETE INBOX", &"b".repeat(USER_MAX + 1)] {
            assert_eq!(entered(user, "x").unwrap_err(), "mail.user_name");
        }
        for password in ["", "a\nb", &"é".repeat(513)] {
            assert_eq!(entered("bob", password).unwrap_err(), "mail.password");
        }
    }

    #[test]
    fn it_is_read_as_the_runner_before_wrote_it() {
        let kept = r#"{"version":1,"connection":{"server":"imap.example.org","user":"bob","password":"p","setAt":"2026-12-21T15:00:00.000Z","refusedAt":null}}"#;
        let Kept { connection, .. } = serde_json::from_str(kept).unwrap();
        assert_eq!(serde_json::to_string(&Kept { version: VersionOne, connection }).unwrap(), kept);
    }
}

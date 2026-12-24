//! Whether an agent's CLI is signed in, for a CLI that has no command which says so, and its sign-out.
//!
//! It runs as the CLI's user, looks at the one file in which the CLI keeps its login, and never says anything
//! of what is in it. A link where a folder on the way or the file should be is a form it does not know; a
//! sign-out removes such a link itself, so that the CLI finds no login by that path any more. A sign-out
//! removes nothing else.

use std::path::Path;

use aws_lc_rs::digest::{SHA256, digest};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::folder::{Folder, Kind};
use crate::refusal::{Refusal, Result};

/// The login of one CLI.
pub struct Login {
    /// The folders below the home, and the file.
    folders: &'static [&'static str],
    file: &'static str,
    max: u64,
    decide: fn(&[u8]) -> Decided,
}

/// Whether a file's bytes are a login; else a fixed word that says why not.
type Decided = std::result::Result<(), State>;

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum State {
    /// `stamp` tells this login from a later one.
    SignedIn {
        stamp: String,
    },
    SignedOut {
        why: String,
    },
    /// A form nobody here knows.
    Unknown {
        why: String,
    },
}

fn signed_out(why: &str) -> State {
    State::SignedOut { why: why.to_owned() }
}

fn unknown(why: &str) -> State {
    State::Unknown { why: why.to_owned() }
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SignedOut {
    /// False: there was nothing to remove.
    pub removed: bool,
}

/// agy 1.5.17 writes `{"auth_method", "token": {"access_token", "refresh_token", ...}}`. A sign-out inside a
/// session writes the file anew and keeps some fields, so it is a refresh token that makes a login.
pub const ANTIGRAVITY: Login = Login { folders: &[".gemini", "antigravity-cli"], file: "antigravity-oauth-token", max: 64 * 1024, decide: antigravity };

/// Without a keychain GitHub Copilot CLI keeps its login in its state file, whose removal is the documented
/// way to sign out. The form is read from the names in the program (1.0.116), not from a file it wrote.
pub const COPILOT: Login = Login { folders: &[".copilot"], file: "config.json", max: 1024 * 1024, decide: copilot };

fn object(data: &[u8]) -> std::result::Result<Map<String, Value>, State> {
    match serde_json::from_slice(data) {
        Ok(Value::Object(object)) => Ok(object),
        Ok(_) => Err(unknown("not-an-object")),
        Err(_) => Err(unknown("not-json")),
    }
}

fn antigravity(data: &[u8]) -> Decided {
    match object(data)?.get("token") {
        None | Some(Value::Null) => Err(signed_out("no-refresh-token")),
        Some(Value::Object(token)) => match token.get("refresh_token") {
            None | Some(Value::Null) => Err(signed_out("no-refresh-token")),
            Some(Value::String(token)) if token.trim().is_empty() => Err(signed_out("no-refresh-token")),
            Some(Value::String(_)) => Ok(()),
            Some(_) => Err(unknown("refresh-token-not-text")),
        },
        Some(_) => Err(unknown("token-not-an-object")),
    }
}

fn copilot(data: &[u8]) -> Decided {
    // The program begins its file with comment lines. No text of JSON goes over a line, so what starts with
    // `//` is one.
    let is_comment = |line: &&[u8]| line.trim_ascii_start().starts_with(b"//");
    let data = data.split(|c| *c == b'\n').filter(|line| !is_comment(line)).collect::<Vec<_>>().join(&b'\n');
    let state = object(&data)?;
    let has_text = |value: &Value| value.as_str().is_some_and(|text| !text.trim().is_empty());

    let users = match state.get("loggedInUsers") {
        None | Some(Value::Null) => &[][..],
        Some(Value::Array(users)) => users,
        Some(_) => return Err(unknown("users-not-a-list")),
    };
    if !users.iter().all(|user| user.get("login").is_some_and(has_text)) {
        return Err(unknown("user-not-an-object"));
    }
    let mut token = false;
    for store in ["copilotTokens", "authTokens"].iter().filter_map(|name| state.get(*name)) {
        let Value::Object(store) = store else { return Err(unknown("tokens-not-an-object")) };
        token |= store.values().any(|value| has_text(value) || value.as_object().is_some_and(|value| value.values().any(has_text)));
    }
    match (users.is_empty(), token) {
        (false, true) => Ok(()),
        (true, false) => Err(signed_out("no-login")),
        // A keychain would hold it.
        (false, false) => Err(unknown("user-without-token")),
        (true, true) => Err(unknown("token-without-user")),
    }
}

/// The way to the folder with the file.
enum Way {
    There(Folder),
    Missing,
    /// A link of that name, in that folder.
    Link(Folder, &'static str),
    NoFolder(&'static str),
    Unreadable(&'static str),
}

impl Login {
    fn way(&self, home: &Path) -> Result<Way> {
        let mut folder =
            Folder::open(home).map_err(|error| Refusal::from(error).about(format_args!("the home {} cannot be opened as a folder without following a link", home.display())))?;
        for &name in self.folders {
            match folder.look(name)?.map(|entry| entry.kind()) {
                None => return Ok(Way::Missing),
                Some(Kind::Link) => return Ok(Way::Link(folder, name)),
                Some(Kind::Folder) => {}
                Some(_) => return Ok(Way::NoFolder(name)),
            }
            let Ok(next) = folder.enter(name) else { return Ok(Way::Unreadable(name)) };
            folder = next;
        }
        Ok(Way::There(folder))
    }

    pub fn status(&self, home: &Path) -> Result<State> {
        let folder = match self.way(home)? {
            Way::There(folder) => folder,
            Way::Missing => return Ok(signed_out("no-file")),
            Way::Link(..) => return Ok(unknown("link")),
            Way::NoFolder(_) => return Ok(unknown("not-a-folder")),
            Way::Unreadable(_) => return Ok(unknown("unreadable")),
        };
        match folder.look(self.file)?.map(|entry| entry.kind()) {
            None => return Ok(signed_out("no-file")),
            Some(Kind::Link) => return Ok(unknown("link")),
            Some(Kind::File) => {}
            Some(_) => return Ok(unknown("not-a-file")),
        }
        let Ok(mut open) = folder.open_file(self.file) else { return Ok(unknown("unreadable")) };
        let entry = open.entry;
        if !entry.is_file() {
            return Ok(unknown("not-a-file"));
        }
        if entry.uid() != rustix::process::getuid().as_raw() {
            return Ok(unknown("not-own"));
        }
        let Some(data) = open.read(self.max)? else { return Ok(unknown("too-big")) };
        Ok(match (self.decide)(&data) {
            Err(state) => state,
            Ok(()) => {
                let stamp = digest(&SHA256, format!("{}:{}:{}:{}", entry.device(), entry.inode(), entry.written().1, entry.size()).as_bytes());
                State::SignedIn { stamp: stamp.as_ref()[..8].iter().map(|byte| format!("{byte:02x}")).collect() }
            }
        })
    }

    pub fn sign_out(&self, home: &Path) -> Result<SignedOut> {
        let folder = match self.way(home)? {
            Way::There(folder) => folder,
            Way::Missing => return Ok(SignedOut { removed: false }),
            Way::Link(folder, name) => {
                folder.unlink(name)?;
                return Ok(SignedOut { removed: true });
            }
            Way::NoFolder(name) | Way::Unreadable(name) => {
                return Err(Refusal::new("ENOTDIR", format!("{name} on the way to the login is not a folder; an administrator has to look at it")));
            }
        };
        match folder.look(self.file)? {
            None => Ok(SignedOut { removed: false }),
            Some(entry) if entry.is_folder() => Err(Refusal::new("EISDIR", format!("{} is a folder, not a login; an administrator has to look at it", self.file))),
            Some(_) => {
                folder.unlink(self.file)?;
                Ok(SignedOut { removed: true })
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;

    use super::*;

    #[test]
    fn a_login_of_antigravity_has_a_refresh_token() {
        for (text, expected) in [
            (r#"{"token":{"refresh_token":"r"}}"#, Ok(())),
            (r#"{"token":{"refresh_token":" "}}"#, Err(signed_out("no-refresh-token"))),
            (r#"{"auth_method":"x"}"#, Err(signed_out("no-refresh-token"))),
            (r#"{"token":[]}"#, Err(unknown("token-not-an-object"))),
            (r#"{"token":{"refresh_token":1}}"#, Err(unknown("refresh-token-not-text"))),
            ("[]", Err(unknown("not-an-object"))),
            ("{", Err(unknown("not-json"))),
        ] {
            assert_eq!(antigravity(text.as_bytes()), expected, "{text}");
        }
    }

    #[test]
    fn a_login_of_copilot_has_a_user_and_a_token() {
        for (text, expected) in [
            ("// managed\n  // twice\n{\"firstLaunchAt\":\"x\"}", Err(signed_out("no-login"))),
            (r#"{"loggedInUsers":[{"login":"ada"}],"copilotTokens":{"github.com:ada":"t"}}"#, Ok(())),
            (r#"{"loggedInUsers":[{"login":"ada"}],"authTokens":{"x":{"token":"t"}}}"#, Ok(())),
            (r#"{"loggedInUsers":[{"login":"ada"}],"authTokens":{"x":""}}"#, Err(unknown("user-without-token"))),
            (r#"{"authTokens":{"x":"t"}}"#, Err(unknown("token-without-user"))),
            (r#"{"loggedInUsers":{}}"#, Err(unknown("users-not-a-list"))),
            (r#"{"loggedInUsers":["ada"]}"#, Err(unknown("user-not-an-object"))),
            (r#"{"authTokens":[]}"#, Err(unknown("tokens-not-an-object"))),
        ] {
            assert_eq!(copilot(text.as_bytes()), expected, "{text}");
        }
    }

    #[test]
    fn a_sign_out_removes_the_login_and_a_link_only_itself() {
        let home = tempfile::tempdir().unwrap();
        assert_eq!(COPILOT.status(home.path()).unwrap(), signed_out("no-file"));
        assert!(!COPILOT.sign_out(home.path()).unwrap().removed);
        let folder = home.path().join(".copilot");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("config.json"), r#"{"loggedInUsers":[{"login":"a"}],"authTokens":{"x":"t"}}"#).unwrap();
        fs::write(folder.join("settings.json"), "{}").unwrap();
        assert!(matches!(COPILOT.status(home.path()).unwrap(), State::SignedIn { stamp } if stamp.len() == 16));
        fs::rename(&folder, home.path().join("moved")).unwrap();
        symlink("moved", &folder).unwrap();
        assert_eq!(COPILOT.status(home.path()).unwrap(), unknown("link"));
        assert!(COPILOT.sign_out(home.path()).unwrap().removed);
        assert!(!folder.exists() && home.path().join("moved/config.json").exists());
        fs::rename(home.path().join("moved"), &folder).unwrap();
        assert!(COPILOT.sign_out(home.path()).unwrap().removed);
        assert!(!folder.join("config.json").exists() && folder.join("settings.json").exists());
    }
}

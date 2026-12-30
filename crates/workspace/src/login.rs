//! Whether an agent's CLI is signed in, for a CLI that has no command which says so, and its sign-out.
//!
//! It runs as the CLI's user, looks at the one file in which the CLI keeps its login, and never says anything
//! of what is in it. A link where a folder on the way or the file should be is a form it does not know; a
//! sign-out removes such a link itself, so that the CLI finds no login by that path any more. A sign-out
//! removes nothing else.

use std::path::Path;

use serde::{Deserialize, Serialize};
use tilee_rules::hash::sha256;

use crate::folder::{Folder, Kind};
use crate::refusal::{Refusal, Result};

/// The login of one CLI.
pub(crate) struct Login {
    /// The folders below the home, and the file.
    pub(crate) folders: &'static [&'static str],
    pub(crate) file: &'static str,
    pub(crate) max: u64,
    pub(crate) decide: fn(&[u8]) -> Decided,
}

/// Whether a file's bytes are a login; else a fixed word that says why not.
pub(crate) type Decided = std::result::Result<(), State>;

/// What `board-<user>-login status` answers.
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

pub(crate) fn signed_out(why: &str) -> State {
    State::SignedOut { why: why.to_owned() }
}

pub(crate) fn unknown(why: &str) -> State {
    State::Unknown { why: why.to_owned() }
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct SignedOut {
    /// False: there was nothing to remove.
    pub removed: bool,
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

    pub(crate) fn status(&self, home: &Path) -> Result<State> {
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
                let stamp = sha256(format!("{}:{}:{}:{}", entry.device(), entry.inode(), entry.written().1, entry.size()));
                State::SignedIn { stamp: stamp[..16].to_owned() }
            }
        })
    }

    pub(crate) fn sign_out(&self, home: &Path) -> Result<SignedOut> {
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

    const LOGIN: &Login = crate::agents::COPILOT.login.as_ref().unwrap();

    #[test]
    fn a_sign_out_removes_the_login_and_a_link_only_itself() {
        let home = tempfile::tempdir().unwrap();
        assert_eq!(LOGIN.status(home.path()).unwrap(), signed_out("no-file"));
        assert!(!LOGIN.sign_out(home.path()).unwrap().removed);
        let folder = home.path().join(".copilot");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("config.json"), r#"{"loggedInUsers":[{"login":"a"}],"authTokens":{"x":"t"}}"#).unwrap();
        fs::write(folder.join("settings.json"), "{}").unwrap();
        assert!(matches!(LOGIN.status(home.path()).unwrap(), State::SignedIn { stamp } if stamp.len() == 16));
        fs::rename(&folder, home.path().join("moved")).unwrap();
        symlink("moved", &folder).unwrap();
        assert_eq!(LOGIN.status(home.path()).unwrap(), unknown("link"));
        assert!(LOGIN.sign_out(home.path()).unwrap().removed);
        assert!(!folder.exists() && home.path().join("moved/config.json").exists());
        fs::rename(home.path().join("moved"), &folder).unwrap();
        assert!(LOGIN.sign_out(home.path()).unwrap().removed);
        assert!(!folder.join("config.json").exists() && folder.join("settings.json").exists());
    }
}

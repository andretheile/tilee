//! Who runs as whom: one service for each user of the workspace, which starts programs as that user.
//!
//! The runner cannot switch users, and nobody else may. So the start program, while it is root, sets up a
//! socket for every user (`/run/board/<user>/exec.sock`) and a [`service`] that listens on it with that user's
//! ids. Two checks decide who may ask: the rights of the socket's folder, and the user id of whoever is on
//! the other end, which the kernel says.
//!
//! A request is one line, a [`Program`], with the open files that the program gets. The answers are lines too:
//! that it runs, then how it ended, or why it did not start. A line `{"signal": "SIGTERM"}` from the asking
//! side goes to the program's processes. Whatever a program starts, detached or not, ends with it, and it ends
//! when the asking side goes away.

mod client;
mod end;
mod environment;
mod fresh;
mod hold;
mod service;
mod shell;

use std::collections::BTreeMap;
use std::path::Path;

use nix::unistd::getuid;
use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::value::RawValue;

pub use client::{ask, control};
pub(crate) use client::{connect, pipe};
pub(crate) use end::EndUser;
pub(crate) use fresh::remove_own;
pub(crate) use hold::{Become, Hold};
pub(crate) use service::{Rules, Serve};
pub(crate) use shell::{bridge, shell};

use crate::ids::Ids;
use crate::refusal::Result;
pub use crate::wire::Bytes;

/// Every service has its folder here.
pub(crate) const DIR: &str = "/run/board";

/// At most this many files in one request: the kernel's own limit, less those that go along inside.
const MAX_FILES: usize = 250;
/// The highest number that a file may have in the program.
const MAX_NUMBER: i32 = 1023;

/// A program to start, with everything it gets.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Program {
    pub argv: Vec<Bytes>,
    #[serde(default)]
    pub env: BTreeMap<String, Bytes>,
    pub cwd: Bytes,
    /// The number that each file of the request has in the program, in the order they were sent.
    #[serde(default = "standard")]
    pub fds: Vec<i32>,
}

fn standard() -> Vec<i32> {
    vec![0, 1, 2]
}

/// What the runner alone may ask for beside programs.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "control", rename_all = "kebab-case")]
pub enum Control {
    /// The end of every process of the user.
    EndAll,
    /// The processes of an agent's run that is going. Only what descends from them may hand over commands.
    Roots { pids: Vec<i32> },
    /// How many of Codex's environments were started for that run.
    Bridged,
}

#[derive(Debug)]
enum Request {
    Control(Control),
    Program(Program),
}

impl<'de> Deserialize<'de> for Request {
    /// From its text, as serde's own way to tell them apart takes no [`Bytes`] that are no UTF-8.
    fn deserialize<D: Deserializer<'de>>(request: D) -> Result<Self, D::Error> {
        let text = <&RawValue>::deserialize(request)?.get();
        serde_json::from_str(text).map(Self::Control).or_else(|_| serde_json::from_str(text).map(Self::Program)).map_err(D::Error::custom)
    }
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Answer {
    Started {
        pid: i32,
    },
    /// The program's exit code, or the signal that ended it as a negative number.
    Ended {
        exit: i32,
    },
    /// The program could not be started.
    Failed {
        error: String,
        message: String,
    },
    Refused {
        refused: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<Reason>,
    },
    AllEnded {
        ended: usize,
        left: usize,
    },
    Roots {
        roots: usize,
    },
    Bridged {
        bridged: usize,
    },
}

/// A refusal that whoever asked can do something about.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Reason {
    /// The runner has not named the run's processes yet, or the asking one is not of them.
    NotInRun,
}

/// What whoever asked for a program may say on the connection while it runs: a signal for it and all that it started, by
/// its name.
#[derive(Debug, Serialize, Deserialize)]
pub struct Pass {
    pub signal: String,
}

/// Empties the home of a user who keeps nothing from one program to the next, and the folders for everybody of what
/// is theirs. None of their processes may be left.
pub(crate) fn clear_user(home: &Path, uid: u32) -> Result<()> {
    fresh::all_gone(fresh::clear(home, uid).home)
}

/// Ends every other process of this process's user. Answers how many are still there.
pub(crate) fn end_user() -> usize {
    end::every_process(Ids { user: getuid().as_raw(), keeper: None }).map_or(usize::MAX, |ended| ended.left)
}

#[cfg(test)]
mod tests {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt as _;

    use super::*;

    #[test]
    fn a_request_is_a_control_or_a_program_with_any_bytes() {
        let read = |text: &str| serde_json::from_str::<Request>(text);
        assert!(matches!(read(r#"{"control": "roots", "pids": [5]}"#), Ok(Request::Control(Control::Roots { pids })) if pids == [5]));
        assert!(matches!(read(r#"{"control": "end-all"}"#), Ok(Request::Control(Control::EndAll))));
        let program = Program { argv: vec!["/bin/echo".into(), OsStr::from_bytes(b"a\xffb").into()], env: BTreeMap::new(), cwd: "/".into(), fds: standard() };
        let Ok(Request::Program(read_back)) = read(&serde_json::to_string(&program).unwrap()) else { panic!("no program") };
        assert_eq!((read_back.argv, read_back.fds), (program.argv, vec![0, 1, 2]));
        for text in ["1", "{}", r#"{"control": "roots"}"#, r#"{"argv": ["x"]}"#, r#"{"argv": ["x"], "cwd": "/", "env": {"A": 1}}"#] {
            assert!(read(text).is_err(), "{text}");
        }
    }
}

//! Why something was not done.

use std::fmt;
use std::io;

use nix::errno::Errno as Name;
use rustix::io::Errno;
use serde::{Deserialize, Serialize};

/// What a program did not do, with a text for a person and a code its caller can read: the name of an
/// error of the kernel (`ELOOP`: there was a link on the way).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Refusal {
    pub code: String,
    pub message: String,
}

pub type Result<T, E = Refusal> = std::result::Result<T, E>;

impl Refusal {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self { code: code.to_owned(), message: message.into() }
    }

    /// The same, saying what it was about.
    pub fn about(self, what: impl fmt::Display) -> Self {
        Self { message: format!("{what}: {}", self.message), code: self.code }
    }

    pub fn is(&self, code: &str) -> bool {
        self.code == code
    }
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Refusal {}

impl From<Errno> for Refusal {
    fn from(error: Errno) -> Self {
        let name = Name::from_raw(error.raw_os_error());
        Self { code: format!("{name:?}"), message: name.desc().to_owned() }
    }
}

impl From<nix::errno::Errno> for Refusal {
    fn from(name: Name) -> Self {
        Self { code: format!("{name:?}"), message: name.desc().to_owned() }
    }
}

impl From<io::Error> for Refusal {
    fn from(error: io::Error) -> Self {
        match error.raw_os_error() {
            Some(code) => Name::from_raw(code).into(),
            None => Self::new("EIO", error.to_string()),
        }
    }
}

/// Adds to an error what it was about.
pub trait About<T> {
    fn about(self, what: impl fmt::Display) -> Result<T>;
}

impl<T, E: Into<Refusal>> About<T> for std::result::Result<T, E> {
    fn about(self, what: impl fmt::Display) -> Result<T> {
        self.map_err(|error| error.into().about(what))
    }
}

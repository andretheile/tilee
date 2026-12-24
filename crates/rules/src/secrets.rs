//! The name a secret may have, and how many and how large a workspace's secrets may be. A name becomes a
//! variable in the environment of a script, so what it may be is a rule of safety: the hub refuses a name
//! before anything is stored, the runner refuses it again before a value is kept or given to a script, and
//! the page says it while the name is typed (`rules/secret-names.ts`).
//!
//! `workspace-template/bin/board` has the same names once more. A project's settings are variables too, and
//! refuse these names and more.

use std::fmt;

use serde::{Deserialize, Serialize};

/// Names a secret may not start with, so that it can never replace a login or change how a tool runs.
pub(crate) const RESERVED_PREFIXES: [&str; 16] =
    ["BOARD_", "CLAUDE_", "ANTHROPIC_", "OPENAI_", "CODEX_", "CURSOR_", "GROK_", "XAI_", "GEMINI_", "GOOGLE_", "AGY_", "NODE_", "NPM_", "GIT_", "LD_", "DYLD_"];
/// Names a secret may not have.
pub(crate) const RESERVED_NAMES: [&str; 6] = ["PATH", "HOME", "USER", "SHELL", "TMPDIR", "LANG"];
/// At most this many secrets per workspace.
pub const MAX: usize = 50;
/// A value has at most so many bytes of UTF-8; encrypted, with its 16-byte tag, at most 16 more.
pub const VALUE_MAX_BYTES: usize = 8 * 1024;

/// The name of a secret: 2 to 64 capital letters, digits and underscores, starting with a letter, and none of
/// the reserved ones. There is no other `SecretName`, so whoever has one need not check it.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct SecretName(String);

/// Why a name is no secret's, in the hub's words; the runner has its own for its readers.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum NoSecretName {
    #[error("A secret name is 2 to 64 capital letters, digits and underscores, starting with a letter, such as WEATHER_API_KEY.")]
    Form,
    #[error("A secret name may not start with {0}: such a name could change how the workspace's tools run.")]
    Prefix(&'static str),
    #[error("{0} cannot be the name of a secret: it would change how the workspace's tools run.")]
    Reserved(&'static str),
}

impl SecretName {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for SecretName {
    type Error = NoSecretName;

    fn try_from(name: String) -> Result<Self, NoSecretName> {
        if !is_variable(&name) {
            return Err(NoSecretName::Form);
        }
        if let Some(prefix) = RESERVED_PREFIXES.iter().find(|prefix| name.starts_with(*prefix)) {
            return Err(NoSecretName::Prefix(prefix));
        }
        match RESERVED_NAMES.iter().find(|reserved| **reserved == name) {
            Some(reserved) => Err(NoSecretName::Reserved(reserved)),
            None => Ok(Self(name)),
        }
    }
}

impl TryFrom<&str> for SecretName {
    type Error = NoSecretName;

    fn try_from(name: &str) -> Result<Self, NoSecretName> {
        name.to_owned().try_into()
    }
}

impl From<SecretName> for String {
    fn from(name: SecretName) -> Self {
        name.0
    }
}

impl AsRef<str> for SecretName {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for SecretName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// Whether a text has the form of a variable's name, as a secret's and a project's setting have it.
pub(crate) fn is_variable(name: &str) -> bool {
    (2..=64).contains(&name.len()) && name.starts_with(|c: char| c.is_ascii_uppercase()) && name.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_a_variable_that_changes_no_tool() {
        let named = |name: &str| SecretName::try_from(name).map(String::from);
        for good in ["WEATHER_API_KEY", "A1", "X_", "HOMES", "BOARDS", "TZ", &"A".repeat(64)] {
            assert_eq!(named(good).as_deref(), Ok(good));
        }
        for bad in ["", "A", "1A", "_A", "weather", "A-B", "A B", "Ä1", "AB\n", &"A".repeat(65)] {
            assert_eq!(named(bad), Err(NoSecretName::Form), "{bad:?}");
        }
        assert_eq!(named("LD_PRELOAD"), Err(NoSecretName::Prefix("LD_")));
        assert_eq!(named("BOARD_TOKEN").unwrap_err().to_string(), "A secret name may not start with BOARD_: such a name could change how the workspace's tools run.");
        assert_eq!(named("PATH").unwrap_err().to_string(), "PATH cannot be the name of a secret: it would change how the workspace's tools run.");
        assert!(serde_json::from_str::<SecretName>(r#""PATH""#).is_err());
    }
}

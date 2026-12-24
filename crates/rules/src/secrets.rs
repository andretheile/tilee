//! The name a secret may have, and how many and how large a workspace's secrets may be. A name becomes a
//! variable in the environment of a script, so what it may be is a rule of safety: the hub refuses a name
//! before anything is stored, the runner refuses it again before a value is kept or given to a script, and
//! the page says it while the name is typed (`rules/secret-names.ts`).
//!
//! `workspace-template/bin/board` has the same names once more. A project's settings are variables too, and
//! refuse these names and more.

/// Names a secret may not start with, so that it can never replace a login or change how a tool runs.
pub const RESERVED_PREFIXES: [&str; 16] =
    ["BOARD_", "CLAUDE_", "ANTHROPIC_", "OPENAI_", "CODEX_", "CURSOR_", "GROK_", "XAI_", "GEMINI_", "GOOGLE_", "AGY_", "NODE_", "NPM_", "GIT_", "LD_", "DYLD_"];
/// Names a secret may not have.
pub const RESERVED_NAMES: [&str; 6] = ["PATH", "HOME", "USER", "SHELL", "TMPDIR", "LANG"];
/// At most this many secrets per workspace.
pub const MAX: usize = 50;
/// A value has at most so many bytes of UTF-8; encrypted, with its 16-byte tag, at most 16 more.
pub const VALUE_MAX_BYTES: usize = 8 * 1024;

/// Why a name is no secret's, in the hub's words; the runner has its own for its readers.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum NameFault {
    #[error("A secret name is 2 to 64 capital letters, digits and underscores, starting with a letter, such as WEATHER_API_KEY.")]
    Form,
    #[error("A secret name may not start with {0}: such a name could change how the workspace's tools run.")]
    Prefix(&'static str),
    #[error("{0} cannot be the name of a secret: it would change how the workspace's tools run.")]
    Reserved(&'static str),
}

/// Whether a text has the form of a variable's name: 2 to 64 capital letters, digits and underscores, starting with a letter.
pub fn is_variable(name: &str) -> bool {
    (2..=64).contains(&name.len()) && name.starts_with(|c: char| c.is_ascii_uppercase()) && name.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
}

/// Whether `name` can be a secret's, or what keeps it from being one.
pub fn check_name(name: &str) -> Result<(), NameFault> {
    if !is_variable(name) {
        return Err(NameFault::Form);
    }
    if let Some(prefix) = RESERVED_PREFIXES.iter().find(|prefix| name.starts_with(*prefix)) {
        return Err(NameFault::Prefix(prefix));
    }
    match RESERVED_NAMES.iter().find(|reserved| **reserved == name) {
        Some(reserved) => Err(NameFault::Reserved(reserved)),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_a_variable_that_changes_no_tool() {
        for good in ["WEATHER_API_KEY", "A1", "X_", "HOMES", "BOARDS", "TZ", &"A".repeat(64)] {
            assert_eq!(check_name(good), Ok(()), "{good}");
        }
        for bad in ["", "A", "1A", "_A", "weather", "A-B", "A B", "Ä1", "AB\n", &"A".repeat(65)] {
            assert_eq!(check_name(bad), Err(NameFault::Form), "{bad:?}");
        }
        assert_eq!(check_name("LD_PRELOAD"), Err(NameFault::Prefix("LD_")));
        assert_eq!(check_name("BOARD_TOKEN").unwrap_err().to_string(), "A secret name may not start with BOARD_: such a name could change how the workspace's tools run.");
        assert_eq!(check_name("PATH").unwrap_err().to_string(), "PATH cannot be the name of a secret: it would change how the workspace's tools run.");
    }
}

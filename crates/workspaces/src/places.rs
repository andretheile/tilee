//! For whom the server makes workspaces, and how many: `WORKSPACE_MODE` and `MAX_WORKSPACES`. On a server that is the plain
//! chat alone (`BOARDS=off`) nobody has a board, and so nobody a workspace.

use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, Everyone};
use tilee_storage::Places;

/// Who gets a workspace that the server makes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "ServerWorkspaceMode")]
pub enum Mode {
    /// Whoever is invited.
    Provisioned,
    /// Nobody: every board is on the hub, and its person may connect a workspace of their own.
    Byo,
    /// Whoever is invited, and whoever asks for one while there are places.
    Hybrid,
    /// Nobody, nor is one of their own connected: there are no boards.
    None,
}

/// What the operator said of the workspaces that the server makes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Making {
    pub mode: Mode,
    /// So many at once.
    pub most: i64,
}

impl Making {
    pub fn read(env: &Env) -> Result<Self, Wrong> {
        let mode = env.one_of("WORKSPACE_MODE", &[("provisioned", Mode::Provisioned), ("byo", Mode::Byo), ("hybrid", Mode::Hybrid)])?;
        let mode = if env.switch("BOARDS", true)? { mode } else { Mode::None };
        let most = env.count("MAX_WORKSPACES", 0, 1000, 8)?;
        Ok(Self { mode, most: most.cast_signed() })
    }

    /// Whether everybody who is invited gets one.
    #[must_use]
    pub const fn for_the_invited(&self) -> bool {
        matches!(self.mode, Mode::Provisioned | Mode::Hybrid)
    }

    /// How many there are, and how many more there can be.
    pub fn places(&self, everyone: &Everyone<'_>) -> Answer<Places> {
        Ok(everyone.places(self.most)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_is_read_from_the_settings() {
        let read = |settings: &[(&str, &str)]| Making::read(&settings.iter().copied().collect()).map_err(|wrong| wrong.0);
        assert_eq!(read(&[]), Ok(Making { mode: Mode::Provisioned, most: 8 }));
        assert_eq!(read(&[("WORKSPACE_MODE", "Hybrid"), ("MAX_WORKSPACES", "0")]), Ok(Making { mode: Mode::Hybrid, most: 0 }));
        assert_eq!(read(&[("WORKSPACE_MODE", "hybrid"), ("BOARDS", "off")]), Ok(Making { mode: Mode::None, most: 8 }));
        assert_eq!(read(&[("WORKSPACE_MODE", "some")]), Err("WORKSPACE_MODE must be \"provisioned\", \"byo\" or \"hybrid\", got \"some\"".into()));
        assert_eq!(read(&[("MAX_WORKSPACES", "1001")]), Err("MAX_WORKSPACES must be a whole number from 0 to 1000, got \"1001\"".into()));
    }
}
